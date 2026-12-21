const { prisma } = require('../config/db');
const env = require('../config/env');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { COMPANY_ROLES } = require('../constants/roles');
const { runExclusive, JOB_LOCKS } = require('./jobLock');

/*
 * Brand / Agency daily digest, 10:00 AM IST.
 *
 * The first response on each campaign is pushed instantly (collaboration.service).
 * Every later one waits for this: one push (+ email, when the company has one)
 * per owner — "5 new responses across 2 campaigns". Responses are stamped with
 * ownerDigestedAt so they're only counted once.
 *
 * Idempotent across restarts: it only picks up responses created before today's
 * 10:00 IST cutoff, and runs any time after that cutoff — so a run at 10:15
 * and another at 10:30 can't both notify for the same responses, and a server
 * that was down at 10:00 still sends the digest when it comes back.
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DIGEST_HOUR_IST = 10;

/** Today's 10:00 IST as a UTC Date. */
function todaysCutoff(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const day = ist.toISOString().slice(0, 10);
  return new Date(`${day}T${String(DIGEST_HOUR_IST).padStart(2, '0')}:00:00.000+05:30`);
}

const titleOf = (p) => p?.title || (p?.category ? `${p.category} campaign` : 'your campaign');

async function emailDigest(to, lines) {
  if ((env.EMAIL_PROVIDER || '').toLowerCase() !== 'resend' || !env.RESEND_API_KEY || !to) return;
  const { Resend } = require('resend');
  const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
    from: env.EMAIL_FROM,
    to: [to],
    subject: lines[0],
    text: [...lines, '', 'Open the DigiTag app → Campaign to review them.'].join('\n'),
  });
  if (error) throw new Error(error.message || 'Resend send failed');
}

async function sendDigests(now = new Date()) {
  const cutoff = todaysCutoff(now);
  if (now < cutoff) return 0;

  const fresh = await prisma.collaboration.findMany({
    where: {
      status: 'PENDING',
      ownerDigestedAt: null,
      // Last 2 days only: never a backlog blast (e.g. right after this ships).
      createdAt: { lt: cutoff, gte: new Date(cutoff.getTime() - 48 * 60 * 60 * 1000) },
      receiver: { role: { in: COMPANY_ROLES }, status: 'ACTIVE' },
      post: { role: { in: COMPANY_ROLES }, isActive: true },
    },
    select: { id: true, receiverId: true, postId: true, post: { select: { title: true, category: true } } },
    take: 5000,
  });
  if (!fresh.length) return 0;

  const byOwner = new Map();
  for (const c of fresh) {
    const o = byOwner.get(c.receiverId) || { ids: [], perPost: new Map() };
    o.ids.push(c.id);
    const p = o.perPost.get(c.postId) || { n: 0, post: c.post };
    p.n += 1;
    o.perPost.set(c.postId, p);
    byOwner.set(c.receiverId, o);
  }

  const owners = await prisma.user.findMany({
    where: { id: { in: [...byOwner.keys()] } },
    select: { id: true, brandProfile: { select: { email: true } } },
  });
  const emailOf = new Map(owners.map((u) => [u.id, u.brandProfile?.email || null]));

  for (const [ownerId, o] of byOwner) {
    // Mark first, so a crash mid-send can't produce a second digest for the same rows.
    await prisma.collaboration.updateMany({ where: { id: { in: o.ids } }, data: { ownerDigestedAt: now } });
    const n = o.ids.length;
    const campaigns = [...o.perPost.entries()].sort((a, b) => b[1].n - a[1].n);
    const title = `${n} new response${n === 1 ? '' : 's'}${campaigns.length > 1 ? ` across ${campaigns.length} campaigns` : ''}`;
    const body = campaigns.length === 1
      ? `On "${titleOf(campaigns[0][1].post)}". Tap to review.`
      : `Most on "${titleOf(campaigns[0][1].post)}" (${campaigns[0][1].n}). Tap to review.`;
    // One campaign → open its responses; several → the Campaign tab.
    const data = campaigns.length === 1
      ? { type: 'CAMPAIGN_DIGEST', postId: campaigns[0][0] }
      : { type: 'CAMPAIGN_DIGEST' };
    await push.sendToUser(ownerId, (t) => push.notificationMessage(t, data, { title, body })).catch(() => {});
    await emailDigest(emailOf.get(ownerId), [
      `${title} on DigiTag`,
      '',
      ...campaigns.map(([, p]) => `• ${titleOf(p.post)}: ${p.n} new`),
    ]).catch((err) => logger.warn('[Campaigns] digest email failed', { ownerId, err: err.message }));
  }
  return byOwner.size;
}

async function runCampaignDigest() {
  try {
    await runExclusive(
      JOB_LOCKS.CAMPAIGN_DIGEST,
      async () => {
        const owners = await sendDigests();
        if (owners) logger.info('[Campaigns] daily digest sent', { owners });
      },
      { timeoutMs: 10 * 60 * 1000 },
    );
  } catch (err) {
    logger.error('[Campaigns] daily digest failed', { err: err.message });
  }
}

const POLL_MS = 15 * 60 * 1000;

function scheduleCampaignDigest() {
  setTimeout(runCampaignDigest, 60 * 1000).unref();
  return setInterval(runCampaignDigest, POLL_MS).unref();
}

module.exports = { scheduleCampaignDigest, runCampaignDigest, sendDigests, todaysCutoff };
