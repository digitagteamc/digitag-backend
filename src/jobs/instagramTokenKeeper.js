const logger = require('../utils/logger');
const tokenService = require('../services/instagram/instagramToken.service');

// Every 6 hours: check the Instagram verification token, alert if it's broken,
// and renew it weekly so the ~60-day expiry never arrives. Every PM2 cluster
// worker schedules this; a DB lease makes only one of them do the work.
async function keepInstagramToken() {
  try {
    await tokenService.runKeeper();
  } catch (err) {
    logger.error('Instagram token keeper failed', { err: err.message });
  }
}

const SIX_HOURS = 6 * 60 * 60 * 1000;

function scheduleInstagramTokenKeeper() {
  // Small random delay so cluster workers booting together don't all hit the lease at once.
  setTimeout(keepInstagramToken, 30_000 + Math.floor(Math.random() * 30_000)).unref();
  return setInterval(keepInstagramToken, SIX_HOURS).unref();
}

module.exports = { keepInstagramToken, scheduleInstagramTokenKeeper };
