// Keeps the @digitagapp Instagram access token alive and tells the team the
// moment it stops working.
//
// Why: instagram.service reads who sent a verification DM with this token.
// It expires after ~60 days, and Meta kills it at once if the account's
// password changes. When it dies, every Instagram verification fails with a
// misleading "sender @unknown" — users see "failed" and nobody is told.
//
// - The live token is stored in IntegrationToken (key "instagram") so a renewed
//   token survives restarts. A different token pasted into INSTAGRAM_ACCESS_TOKEN
//   in .env always wins (envFingerprint), so the manual fix keeps working.
// - jobs/instagramTokenKeeper checks it every 6 hours and renews it weekly.
// - Any Instagram call that fails with an auth error reports it here, which
//   marks it unhealthy and alerts (Sentry + email to ALERT_EMAILS, at most
//   every 12 hours) and shows a warning in the admin panel.
const crypto = require('crypto');
const Sentry = require('@sentry/node');
const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { sendAlertEmail } = require('../email/alertEmail');

const KEY = 'instagram';
const GRAPH = 'https://graph.instagram.com';
const HOUR = 60 * 60 * 1000;
const CACHE_MS = 5 * 60 * 1000;
const REFRESH_EVERY_MS = 7 * 24 * HOUR;
const ALERT_EVERY_MS = 12 * HOUR;

let cache = { token: null, at: 0 };

const fingerprint = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);

/** Meta auth failures: expired, invalidated (password change), revoked. */
function isAuthError(error) {
  return Boolean(error) && (error.code === 190 || error.code === 102 || error.type === 'OAuthException');
}

/** The stored row, re-seeded from .env when the .env token has changed. */
async function loadRow() {
  const envToken = (env.INSTAGRAM_ACCESS_TOKEN || '').trim();
  let row = await prisma.integrationToken.findUnique({ where: { key: KEY } });
  if (envToken && (!row || row.envFingerprint !== fingerprint(envToken))) {
    const fresh = {
      token: envToken,
      envFingerprint: fingerprint(envToken),
      healthy: true,
      lastError: null,
      refreshedAt: null,
      expiresAt: null,
      alertedAt: null,
    };
    row = await prisma.integrationToken.upsert({ where: { key: KEY }, create: { key: KEY, ...fresh }, update: fresh });
    logger.info('[instagram-token] adopted the token from .env');
  }
  return row;
}

async function getAccessToken() {
  if (cache.token && Date.now() - cache.at < CACHE_MS) return cache.token;
  try {
    const row = await loadRow();
    cache = { token: row?.token || null, at: Date.now() };
  } catch (err) {
    // DB hiccup: fall back to .env rather than failing verifications.
    logger.error('[instagram-token] load failed, using .env token', { err: err.message });
    cache = { token: env.INSTAGRAM_ACCESS_TOKEN || null, at: Date.now() };
  }
  return cache.token;
}

async function alert(message) {
  const text = [
    'Instagram verification is DOWN: the @digitagapp access token stopped working, so users cannot link Instagram.',
    '',
    `Error from Meta: ${message}`,
    '',
    'Fix (about 5 minutes):',
    '1. developers.facebook.com > My Apps > Digitag > Use cases > Manage messaging and content on Instagram > API setup with Instagram login.',
    '2. Section "2. Generate access tokens" > digitagapp row > Generate token (log in as @digitagapp).',
    '3. On the server, set INSTAGRAM_ACCESS_TOKEN=<new token> in .env, then: pm2 restart digitag-api',
    '',
    'After this, the token renews itself automatically; it only needs replacing again if the @digitagapp password changes.',
  ].join('\n');
  logger.error('[instagram-token] ALERT: token not working', { message });
  Sentry.captureMessage(`Instagram access token not working: ${message}`, 'error');
  await sendAlertEmail({ subject: 'Instagram verification is down: token needs replacing', text });
}

/** Marks the token broken and alerts (throttled). Safe to call often. */
async function reportFailure(message) {
  cache.at = 0; // re-read on next use, in case .env was just fixed
  try {
    const row = await prisma.integrationToken.findUnique({ where: { key: KEY } });
    if (!row) return;
    const now = new Date();
    const shouldAlert = !row.alertedAt || now - row.alertedAt > ALERT_EVERY_MS;
    await prisma.integrationToken.update({
      where: { key: KEY },
      data: { healthy: false, lastError: String(message).slice(0, 500), checkedAt: now, ...(shouldAlert ? { alertedAt: now } : {}) },
    });
    if (shouldAlert) await alert(message);
  } catch (err) {
    logger.error('[instagram-token] reportFailure failed', { err: err.message });
  }
}

async function graphGet(path) {
  const res = await fetch(`${GRAPH}${path}`);
  return res.json();
}

/** Calls /me with the current token; records healthy/unhealthy. */
async function checkHealth() {
  const token = await getAccessToken();
  if (!token) {
    await reportFailure('INSTAGRAM_ACCESS_TOKEN is not set');
    return { healthy: false };
  }
  let data;
  try {
    data = await graphGet(`/me?fields=id,username&access_token=${encodeURIComponent(token)}`);
  } catch (err) {
    // Network trouble is not a token problem: don't alert on it.
    logger.warn('[instagram-token] health check could not reach Instagram', { err: err.message });
    return { healthy: null };
  }
  if (data.error) {
    if (isAuthError(data.error)) {
      await reportFailure(data.error.message);
      return { healthy: false, error: data.error.message };
    }
    logger.warn('[instagram-token] health check error (not auth)', { error: data.error });
    return { healthy: null };
  }
  const row = await prisma.integrationToken.update({
    where: { key: KEY },
    data: { healthy: true, lastError: null, checkedAt: new Date(), accountUsername: data.username || null },
  });
  if (row.alertedAt) logger.info('[instagram-token] token working again');
  return { healthy: true, username: data.username };
}

/** Renews the long-lived token (must be at least 24h old; extends it ~60 days). */
async function refreshIfDue() {
  const row = await prisma.integrationToken.findUnique({ where: { key: KEY } });
  if (!row || !row.healthy) return { refreshed: false };
  const due = !row.refreshedAt || Date.now() - row.refreshedAt.getTime() > REFRESH_EVERY_MS;
  if (!due) return { refreshed: false };

  let data;
  try {
    data = await graphGet(`/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(row.token)}`);
  } catch (err) {
    logger.warn('[instagram-token] refresh could not reach Instagram', { err: err.message });
    return { refreshed: false };
  }
  if (data.error || !data.access_token) {
    // A token younger than 24h can't be refreshed yet: try again next run.
    if (data.error && isAuthError(data.error) && /expired|invalidated|session/i.test(data.error.message || '')) {
      await reportFailure(data.error.message);
    } else {
      logger.info('[instagram-token] refresh not done yet', { error: data.error && data.error.message });
    }
    return { refreshed: false };
  }
  const expiresAt = data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null;
  await prisma.integrationToken.update({
    where: { key: KEY },
    data: { token: data.access_token, refreshedAt: new Date(), expiresAt, healthy: true, lastError: null },
  });
  cache = { token: data.access_token, at: Date.now() };
  logger.info('[instagram-token] renewed', { expiresAt });
  return { refreshed: true, expiresAt };
}

/** One keeper run. Returns false when another cluster worker holds the lease. */
async function runKeeper() {
  await getAccessToken(); // seeds the row from .env if needed
  const now = new Date();
  const { count } = await prisma.integrationToken.updateMany({
    where: { key: KEY, OR: [{ jobLeaseUntil: null }, { jobLeaseUntil: { lt: now } }] },
    data: { jobLeaseUntil: new Date(now.getTime() + 10 * 60 * 1000) },
  });
  if (count === 0) return false;
  try {
    const health = await checkHealth();
    if (health.healthy) await refreshIfDue();
  } finally {
    await prisma.integrationToken.update({ where: { key: KEY }, data: { jobLeaseUntil: null } }).catch(() => {});
  }
  return true;
}

/** For the admin panel: state without the token itself. */
async function getStatus() {
  const row = await prisma.integrationToken.findUnique({ where: { key: KEY } });
  if (!row) return { configured: Boolean(env.INSTAGRAM_ACCESS_TOKEN), healthy: null };
  return {
    configured: true,
    healthy: row.healthy,
    accountUsername: row.accountUsername,
    lastError: row.lastError,
    checkedAt: row.checkedAt,
    refreshedAt: row.refreshedAt,
    expiresAt: row.expiresAt,
  };
}

module.exports = { getAccessToken, reportFailure, isAuthError, checkHealth, refreshIfDue, runKeeper, getStatus };
