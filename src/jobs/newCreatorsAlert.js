const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { runExclusive, JOB_LOCKS } = require('./jobLock');

// Weekly alert for approved Brands / Agencies, Mondays from 11 AM IST:
// "12 new Instagram-verified creators joined this week, 4 in Food."
// Tapping it opens the creators list. Nothing is sent in a week with no new
// verified creators. User.newCreatorsAlertAt keeps it to one a week each.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const IST_OFFSET_MS = 5.5 * HOUR;
const BATCH = 300;

/** Monday 11:00-19:00 IST. */
function inSendWindow(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const h = ist.getUTCHours();
  return ist.getUTCDay() === 1 && h >= 11 && h < 19;
}

/** The push text for this week's numbers (pure). */
function alertText({ total, topCategory }) {
  const people = total === 1 ? 'creator' : 'creators';
  const verb = total === 1 ? 'has' : 'have';
  const cat = topCategory && topCategory.count >= 2 && topCategory.count < total
    ? `, ${topCategory.count} in ${topCategory.name}`
    : '';
  return {
    title: `${total} new verified ${people} this week`,
    body: `${total} Instagram-verified ${people} ${verb} joined Digitag${cat}. See who's new.`,
  };
}

/** Creators whose Instagram got verified in the last 7 days, and their most common category. */
async function weeklyNewCreators(now) {
  const rows = await prisma.instagramVerification.findMany({
    where: {
      status: 'VERIFIED',
      verifiedAt: { gte: new Date(now.getTime() - WEEK) },
      user: { role: 'CREATOR', status: 'ACTIVE' },
    },
    distinct: ['userId'],
    select: { user: { select: { creatorProfile: { select: { category: { select: { name: true } } } } } } },
  });
  const byCat = new Map();
  for (const r of rows) {
    const name = r.user?.creatorProfile?.category?.name;
    if (name) byCat.set(name, (byCat.get(name) || 0) + 1);
  }
  let topCategory = null;
  for (const [name, count] of byCat) if (!topCategory || count > topCategory.count) topCategory = { name, count };
  return { total: rows.length, topCategory };
}

async function runOnce(now = new Date()) {
  const stats = await weeklyNewCreators(now);
  if (stats.total === 0) return { total: 0, sent: 0 };
  const recipients = await prisma.user.findMany({
    where: {
      role: { in: ['BRAND', 'AGENCY'] },
      status: 'ACTIVE',
      brandProfile: { approvalStatus: 'APPROVED' },
      OR: [{ newCreatorsAlertAt: null }, { newCreatorsAlertAt: { lt: new Date(now.getTime() - 6 * DAY) } }],
    },
    take: BATCH,
    select: { id: true },
  });
  if (recipients.length === 0) return { total: stats.total, sent: 0 };
  await prisma.user.updateMany({ where: { id: { in: recipients.map((r) => r.id) } }, data: { newCreatorsAlertAt: now } });
  const text = alertText(stats);
  for (const r of recipients) {
    await push.sendToUser(r.id, (t) => push.notificationMessage(t, { type: 'NEW_CREATORS_DIGEST' }, text))
      .catch((err) => logger.warn('[NewCreatorsAlert] push failed', { err: err.message }));
  }
  return { total: stats.total, sent: recipients.length };
}

async function runNewCreatorsAlert() {
  if (!inSendWindow()) return;
  try {
    await runExclusive(JOB_LOCKS.NEW_CREATORS_ALERT, async () => {
      const res = await runOnce();
      if (res.sent) logger.info('[NewCreatorsAlert] sent', res);
    }, { timeoutMs: 10 * 60 * 1000 });
  } catch (err) {
    logger.error('[NewCreatorsAlert] job failed', { err: err.message });
  }
}

function scheduleNewCreatorsAlert() {
  setTimeout(runNewCreatorsAlert, 7 * 60 * 1000).unref();
  return setInterval(runNewCreatorsAlert, HOUR).unref();
}

module.exports = { scheduleNewCreatorsAlert, runNewCreatorsAlert, runOnce, alertText, inSendWindow };
