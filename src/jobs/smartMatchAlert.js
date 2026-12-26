const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { runExclusive, JOB_LOCKS } = require('./jobLock');
const { getMatches, createContext } = require('../modules/matches/match.service');

// Daily Smart Match push, 11 AM-7 PM IST, at most once a day per user:
// "3 new matches for you" when campaigns or people that fit them appeared
// since we last checked. Everyone looked at gets User.matchesNotifiedAt, so
// "new" always means "since the last check", and a quiet day sends nothing.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const IST_OFFSET_MS = 5.5 * HOUR;
const BATCH = 400;

function inSendWindow(now = new Date()) {
  const h = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return h >= 11 && h < 19;
}

/** Midnight IST today, as a UTC Date. */
function startOfIstDay(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
}

/** Push text for a user's new matches (pure). */
function alertText(fresh) {
  const n = fresh.length;
  const top = fresh[0];
  const why = top.reasons.slice(0, 2).join(' · ');
  let body;
  if (top.kind === 'CAMPAIGN') {
    const title = top.campaign.title || top.campaign.category || 'A campaign';
    const by = top.campaign.owner?.name ? ` by ${top.campaign.owner.name}` : '';
    body = `"${title}"${by} fits you${why ? `: ${why}` : ''}.`;
  } else if (top.forCampaign) {
    body = `${top.person.name || 'Someone'} fits "${top.forCampaign.title}"${why ? `: ${why}` : ''}.`;
  } else {
    body = `${top.person.name || 'Someone new'} could be a great fit${why ? `: ${why}` : ''}.`;
  }
  return { title: n === 1 ? 'New match for you' : `${n} new matches for you`, body };
}

async function runOnce(now = new Date()) {
  const users = await prisma.user.findMany({
    where: {
      role: { in: ['CREATOR', 'FREELANCER', 'BRAND', 'AGENCY'] },
      status: 'ACTIVE',
      pushNotificationsEnabled: true,
      OR: [{ matchesNotifiedAt: null }, { matchesNotifiedAt: { lt: startOfIstDay(now) } }],
      AND: [{
        OR: [
          { creatorProfile: { isNot: null } },
          { freelancerProfile: { isNot: null } },
          { brandProfile: { approvalStatus: 'APPROVED' } },
        ],
      }],
    },
    take: BATCH,
    select: { id: true, matchesNotifiedAt: true },
  });

  const ctx = createContext(now);
  let sent = 0;
  for (const u of users) {
    const since = u.matchesNotifiedAt || new Date(now.getTime() - DAY);
    let fresh = [];
    try {
      const { items } = await getMatches(u.id, { limit: 10, ctx });
      fresh = items.filter((i) => i.freshAt && new Date(i.freshAt) > since);
    } catch (err) {
      logger.warn('[SmartMatch] matching failed', { userId: u.id, err: err.message });
    }
    await prisma.user.update({ where: { id: u.id }, data: { matchesNotifiedAt: now } });
    if (!fresh.length) continue;
    const text = alertText(fresh);
    await push.sendToUser(u.id, (t) => push.notificationMessage(t, { type: 'SMART_MATCH' }, text))
      .catch((err) => logger.warn('[SmartMatch] push failed', { err: err.message }));
    sent += 1;
  }
  return { checked: users.length, sent };
}

async function runSmartMatchAlert() {
  if (!inSendWindow()) return;
  try {
    await runExclusive(JOB_LOCKS.SMART_MATCH_ALERT, async () => {
      const res = await runOnce();
      if (res.checked) logger.info('[SmartMatch] daily alert', res);
    }, { timeoutMs: 15 * 60 * 1000 });
  } catch (err) {
    logger.error('[SmartMatch] alert job failed', { err: err.message });
  }
}

function scheduleSmartMatchAlert() {
  setTimeout(runSmartMatchAlert, 9 * 60 * 1000).unref();
  return setInterval(runSmartMatchAlert, HOUR).unref();
}

module.exports = { scheduleSmartMatchAlert, runSmartMatchAlert, runOnce, alertText, startOfIstDay, inSendWindow };
