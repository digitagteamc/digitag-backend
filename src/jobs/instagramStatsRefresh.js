const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const { runExclusive, JOB_LOCKS } = require('./jobLock');
const { isConfigured } = require('../modules/instagram/instagramStats');
const { refreshAccountStats } = require('../modules/instagram/instagram.service');

// Keeps each verified Instagram account's public stats (followers, engagement
// rate, average reel views) fresh: every hour, refresh up to BATCH accounts
// whose stats are missing or older than a week, oldest first. Accounts that
// were verified before stats existed get filled in by the same pass.
// Meta allows ~200 Business Discovery calls an hour per token; BATCH stays
// well under that.

const HOUR = 60 * 60 * 1000;
const STALE_AFTER = 7 * 24 * HOUR;
const BATCH = 40;

async function runOnce(now = new Date()) {
  const due = await prisma.instagramVerification.findMany({
    where: {
      status: 'VERIFIED',
      user: { status: 'ACTIVE' },
      // mediaUpdatedAt null: verified before the portfolio existed — fill it in.
      OR: [
        { statsUpdatedAt: null },
        { mediaUpdatedAt: null },
        { statsUpdatedAt: { lt: new Date(now.getTime() - STALE_AFTER) } },
      ],
    },
    // Never-refreshed first (nulls first), then the stalest; among equals the
    // most-followed people first, since they're the ones the home lists show.
    orderBy: [{ statsUpdatedAt: { sort: 'asc', nulls: 'first' } }, { user: { followers: { _count: 'desc' } } }],
    take: BATCH,
    select: { id: true, userId: true, instagramUsername: true },
  });

  const counts = { checked: 0, ok: 0, not_business: 0, other: 0 };
  for (const record of due) {
    const reason = await refreshAccountStats(record);
    if (reason === 'rate_limited' || reason === 'not_configured') {
      counts.stoppedBecause = reason;
      break;
    }
    counts.checked += 1;
    if (reason === 'ok') counts.ok += 1;
    else if (reason === 'not_business') counts.not_business += 1;
    else counts.other += 1;
  }
  return counts;
}

async function runInstagramStatsRefresh() {
  if (!isConfigured()) return;
  try {
    await runExclusive(
      JOB_LOCKS.INSTAGRAM_STATS_REFRESH,
      async () => {
        const res = await runOnce();
        if (res.checked || res.stoppedBecause) logger.info('[Instagram] stats refreshed', res);
      },
      { timeoutMs: 15 * 60 * 1000 },
    );
  } catch (err) {
    logger.error('[Instagram] stats refresh job failed', { err: err.message });
  }
}

function scheduleInstagramStatsRefresh() {
  setTimeout(runInstagramStatsRefresh, 3 * 60 * 1000).unref();
  return setInterval(runInstagramStatsRefresh, HOUR).unref();
}

module.exports = { scheduleInstagramStatsRefresh, runInstagramStatsRefresh, runOnce };
