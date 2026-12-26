const env = require('../../config/env');

// Public Instagram stats for a Business/Creator account, read through Meta's
// Business Discovery API with our own Page token (INSTAGRAM_PAGE_TOKEN) and
// our IG account id (INSTAGRAM_BUSINESS_ACCOUNT_ID). Only public numbers are
// available this way: reach/impressions are private to the account owner.

const GRAPH = 'https://graph.facebook.com/v25.0';
const POSTS_FOR_ENGAGEMENT = 12;
const REELS_FOR_VIEWS = 12;
const MEDIA_TO_FETCH = 30;
// A post still collects likes in its first day; counting it would drag the
// average down for anyone who just posted.
const MIN_POST_AGE_MS = 24 * 60 * 60 * 1000;

const HANDLE_RE = /^[A-Za-z0-9._]{1,30}$/;
// Meta's throttling codes: stop the run and try again later.
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80002]);

function isConfigured() {
  return Boolean(env.INSTAGRAM_PAGE_TOKEN && env.INSTAGRAM_BUSINESS_ACCOUNT_ID);
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function round(n, places) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/**
 * Turns a Business Discovery payload into our stats (pure, for tests).
 *  engagementRate: the MEDIAN post's (likes + comments) ÷ followers, in percent,
 *                  over the last 12 posts older than a day (median, so one viral
 *                  post doesn't inflate it). Posts with hidden like counts are skipped.
 *  avgReelViews:   average views over the last 12 reels older than a day.
 */
function computeStats(bd, now = new Date()) {
  const followers = typeof bd?.followers_count === 'number' ? bd.followers_count : null;
  const media = Array.isArray(bd?.media?.data) ? bd.media.data : [];
  const cutoff = now.getTime() - MIN_POST_AGE_MS;
  const settled = media.filter((m) => {
    const t = Date.parse(m.timestamp);
    return Number.isFinite(t) ? t <= cutoff : true;
  });

  const engaged = settled
    .filter((m) => typeof m.like_count === 'number')
    .slice(0, POSTS_FOR_ENGAGEMENT);
  let engagementRate = null;
  if (followers && engaged.length) {
    engagementRate = round((median(engaged.map((m) => m.like_count + (m.comments_count || 0))) / followers) * 100, 2);
  }

  const reels = settled
    .filter((m) => m.media_product_type === 'REELS' && typeof m.view_count === 'number')
    .slice(0, REELS_FOR_VIEWS);
  const avgReelViews = reels.length
    ? Math.round(reels.reduce((sum, m) => sum + m.view_count, 0) / reels.length)
    : null;

  return {
    followers,
    engagementRate,
    avgReelViews,
    postsAnalyzed: engaged.length,
    reelsAnalyzed: reels.length,
  };
}

/**
 * Fetches and computes stats for one handle.
 * Resolves to { ok: true, stats } on success,
 *             { ok: false, reason: 'not_business' | 'rate_limited' | 'error' | 'not_configured' | 'bad_handle' }.
 */
async function fetchInstagramStats(username, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!isConfigured()) return { ok: false, reason: 'not_configured' };
  const handle = String(username || '').replace(/^@/, '').trim();
  if (!HANDLE_RE.test(handle)) return { ok: false, reason: 'bad_handle' };

  const fields =
    `business_discovery.username(${handle}){followers_count,` +
    `media.limit(${MEDIA_TO_FETCH}){media_product_type,like_count,comments_count,view_count,timestamp}}`;
  const url =
    `${GRAPH}/${env.INSTAGRAM_BUSINESS_ACCOUNT_ID}?fields=${encodeURIComponent(fields)}` +
    `&access_token=${encodeURIComponent(env.INSTAGRAM_PAGE_TOKEN)}`;
  try {
    const res = await fetchImpl(url);
    const data = await res.json();
    if (data?.error) {
      const { code, error_subcode: sub, message } = data.error;
      if (RATE_LIMIT_CODES.has(code)) return { ok: false, reason: 'rate_limited' };
      // 110/2207013: the handle is a personal account (or doesn't exist).
      if (code === 110 || sub === 2207013) return { ok: false, reason: 'not_business' };
      console.warn(`[Instagram] stats for @${handle} failed:`, message);
      return { ok: false, reason: 'error' };
    }
    if (!data?.business_discovery) return { ok: false, reason: 'error' };
    return { ok: true, stats: computeStats(data.business_discovery, now) };
  } catch (err) {
    console.error('[Instagram] stats fetch error:', err.message);
    return { ok: false, reason: 'error' };
  }
}

module.exports = { computeStats, fetchInstagramStats, isConfigured };
