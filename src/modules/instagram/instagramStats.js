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

const TOP_MEDIA = 6;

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
 * The account's best recent work for the profile portfolio (pure, for tests):
 * reels by views first, then other posts by likes, up to 6. Each needs a
 * permalink and a picture (a reel's thumbnail, a photo's own image).
 */
function pickTopMedia(bd, limit = TOP_MEDIA) {
  const media = Array.isArray(bd?.media?.data) ? bd.media.data : [];
  const picture = (m) => m.thumbnail_url || (m.media_type !== 'VIDEO' ? m.media_url : null) || null;
  const usable = media.filter((m) => m && m.id && m.permalink && picture(m));
  const reels = usable
    .filter((m) => m.media_product_type === 'REELS' && typeof m.view_count === 'number')
    .sort((a, b) => b.view_count - a.view_count);
  const reelIds = new Set(reels.map((m) => m.id));
  const others = usable
    .filter((m) => !reelIds.has(m.id))
    .sort((a, b) => (b.like_count || 0) - (a.like_count || 0));
  return [...reels, ...others].slice(0, limit).map((m) => ({
    id: String(m.id),
    permalink: m.permalink,
    pictureUrl: picture(m),
    type: m.media_product_type === 'REELS' ? 'REEL' : 'POST',
    views: typeof m.view_count === 'number' ? m.view_count : null,
    likes: typeof m.like_count === 'number' ? m.like_count : null,
    comments: typeof m.comments_count === 'number' ? m.comments_count : null,
    postedAt: m.timestamp || null,
  }));
}

/** The shortcode in an Instagram post/reel link ("instagram.com/reel/ABC123/" → "ABC123"), or null. */
function instagramShortcode(link) {
  const m = String(link || '').match(/instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,40})/i);
  return m ? m[1] : null;
}

/**
 * Fetches and computes stats for one handle.
 * Resolves to { ok: true, stats, topMedia, media } on success (media: the raw recent posts),
 *             { ok: false, reason: 'not_business' | 'rate_limited' | 'error' | 'not_configured' | 'bad_handle' }.
 */
async function fetchInstagramStats(username, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!isConfigured()) return { ok: false, reason: 'not_configured' };
  const handle = String(username || '').replace(/^@/, '').trim();
  if (!HANDLE_RE.test(handle)) return { ok: false, reason: 'bad_handle' };

  const fields =
    `business_discovery.username(${handle}){followers_count,` +
    `media.limit(${MEDIA_TO_FETCH}){id,media_product_type,media_type,permalink,thumbnail_url,media_url,like_count,comments_count,view_count,timestamp}}`;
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
    const bd = data.business_discovery;
    return {
      ok: true,
      stats: computeStats(bd, now),
      topMedia: pickTopMedia(bd),
      media: Array.isArray(bd?.media?.data) ? bd.media.data : [],
    };
  } catch (err) {
    console.error('[Instagram] stats fetch error:', err.message);
    return { ok: false, reason: 'error' };
  }
}

module.exports = { computeStats, pickTopMedia, instagramShortcode, fetchInstagramStats, isConfigured };
