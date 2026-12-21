const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const alerts = require('../modules/ad-requests/adRequestAlerts');
const { runExclusive, JOB_LOCKS } = require('./jobLock');

// Keeps brand → channel ad requests from going quiet:
//  • PENDING 24h+  → reminder email to the channel team, at most once a day,
//                    for up to a week (then the brand can see it's stale).
//  • PENDING 48h+  → one alert to TeamC (all such requests in one email) and a
//                    push to the brand that TeamC is following up.
// Only during Indian working hours, so nobody gets a 3 a.m. email.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const REMIND_AFTER = DAY;
const ESCALATE_AFTER = 2 * DAY;
const STOP_REMINDING_AFTER = 7 * DAY;
const IST_OFFSET_MS = 5.5 * HOUR;

function inWorkingHours(now = new Date()) {
  const h = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return h >= 10 && h < 19;
}

/** Which PENDING requests need a reminder / escalation right now (pure). */
function pickDue(requests, now = new Date()) {
  const t = now.getTime();
  const remind = [];
  const escalate = [];
  for (const r of requests) {
    const age = t - new Date(r.createdAt).getTime();
    const sinceReminder = r.channelRemindedAt ? t - new Date(r.channelRemindedAt).getTime() : Infinity;
    if (age >= REMIND_AFTER && age < STOP_REMINDING_AFTER && sinceReminder >= DAY - HOUR) remind.push(r.id);
    if (age >= ESCALATE_AFTER && !r.escalatedAt) escalate.push(r.id);
  }
  return { remind, escalate };
}

async function runOnce(now = new Date()) {
  if (!inWorkingHours(now)) return { reminded: 0, escalated: 0 };
  const pending = await prisma.adRequest.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lte: new Date(now.getTime() - REMIND_AFTER) },
      channel: { isActive: true },
    },
    select: { id: true, createdAt: true, channelRemindedAt: true, escalatedAt: true },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  const { remind, escalate } = pickDue(pending, now);

  for (const id of remind) {
    // Mark first so a crash mid-send can't turn into a reminder storm.
    await prisma.adRequest.update({ where: { id }, data: { channelRemindedAt: now } });
    await alerts.notifyChannelReminder(id);
  }

  if (escalate.length) {
    await prisma.adRequest.updateMany({ where: { id: { in: escalate } }, data: { escalatedAt: now } });
    const rows = (await Promise.all(escalate.map((id) => alerts.loadRequest(id)))).filter(Boolean);
    await alerts.alertTeamCStale(rows).catch((err) => logger.warn('[AdRequests] TeamC alert failed', { err: err.message }));
    const brandIds = await prisma.adRequest.findMany({
      where: { id: { in: escalate } },
      select: { id: true, brandUserId: true, channel: { select: { name: true } } },
    });
    for (const r of brandIds) {
      await push
        .sendToUser(r.brandUserId, (t) => push.notificationMessage(
          t,
          { type: 'AD_REQUEST_UPDATE', adRequestId: r.id, status: 'PENDING' },
          { title: 'We\'re following up for you', body: `${r.channel.name} hasn't replied yet — the DigiTag team is chasing it up.` },
        ))
        .catch(() => {});
    }
  }
  return { reminded: remind.length, escalated: escalate.length };
}

async function runAdRequestReminders() {
  try {
    await runExclusive(
      JOB_LOCKS.AD_REQUEST_REMINDERS,
      async () => {
        const res = await runOnce();
        if (res.reminded || res.escalated) logger.info('[AdRequests] reminders sent', res);
      },
      { timeoutMs: 10 * 60 * 1000 },
    );
  } catch (err) {
    logger.error('[AdRequests] reminder job failed', { err: err.message });
  }
}

function scheduleAdRequestReminders() {
  setTimeout(runAdRequestReminders, 2 * 60 * 1000).unref();
  return setInterval(runAdRequestReminders, HOUR).unref();
}

module.exports = { scheduleAdRequestReminders, runAdRequestReminders, pickDue, inWorkingHours };
