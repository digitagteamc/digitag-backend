const logger = require('../utils/logger');
const { runExclusive, JOB_LOCKS } = require('./jobLock');
const { isConfigured, refreshDueChannels } = require('../modules/social-verifications/youtubeStats');

// Keeps verified YouTube channels' subscriber counts fresh: every 6 hours, re-read up to
// 200 channels whose numbers are missing or older than a week (4 API calls, 4 quota units).
// Off until YOUTUBE_API_KEY is set.
const HOUR = 60 * 60 * 1000;

async function runYoutubeStatsRefresh() {
  if (!isConfigured()) return;
  try {
    await runExclusive(
      JOB_LOCKS.YOUTUBE_STATS_REFRESH,
      async () => {
        const res = await refreshDueChannels();
        if (res.checked) logger.info('[YouTube] stats refreshed', res);
      },
      { timeoutMs: 10 * 60 * 1000 },
    );
  } catch (err) {
    logger.error('[YouTube] stats refresh job failed', { err: err.message, code: err.code });
  }
}

function scheduleYoutubeStatsRefresh() {
  setTimeout(runYoutubeStatsRefresh, 4 * 60 * 1000).unref();
  return setInterval(runYoutubeStatsRefresh, 6 * HOUR).unref();
}

module.exports = { scheduleYoutubeStatsRefresh, runYoutubeStatsRefresh };
