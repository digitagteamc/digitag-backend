// Verified YouTube channels: keep the channel's @handle and subscriber count on the
// profile, and refresh them from the public YouTube Data API by channel id.
//
// The verify itself (OAuth, socialVerification.service) reads the numbers once. Two gaps
// this closes:
//  - a verify done during signup, before the profile row exists, used to lose them
//    (the profile update hit 0 rows): createProfile now copies them over;
//  - counts never changed after the verify: refreshDueChannels() re-reads them with the
//    server key (YOUTUBE_API_KEY) — 1 quota unit per 50 channels.
const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const IDS_PER_CALL = 50; // channels.list limit

const isConfigured = () => Boolean(env.YOUTUBE_API_KEY);

/** channelId → { handle, followers, name } for the channels YouTube returned. */
async function fetchChannels(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
    const chunk = ids.slice(i, i + IDS_PER_CALL);
    const url = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&id=${chunk.map(encodeURIComponent).join(',')}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.error) {
      const err = new Error(data.error.message || 'YouTube API error');
      err.code = data.error.code;
      throw err;
    }
    for (const ch of data.items || []) {
      const st = ch.statistics || {};
      out.set(ch.id, {
        handle: (ch.snippet?.customUrl || '').replace(/^@/, '') || null,
        name: ch.snippet?.title || null,
        followers: st.hiddenSubscriberCount || st.subscriberCount == null ? null : Number(st.subscriberCount),
      });
    }
  }
  return out;
}

/**
 * Copies the newest verified YouTube channel's handle and subscriber count onto the user's
 * creator / freelancer profile. The verified count always wins (it's the real number);
 * the handle only fills an empty field, so a handle the person typed is kept.
 */
async function syncProfileYoutube(userId) {
  const v = await prisma.socialVerification.findFirst({
    where: { userId, platform: 'YOUTUBE', status: 'VERIFIED' },
    orderBy: { verifiedAt: 'desc' },
    select: { handle: true, followers: true },
  });
  if (!v) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, creatorProfile: { select: { youtubeHandle: true } }, freelancerProfile: { select: { youtubeHandle: true } } },
  });
  const model = user?.role === 'CREATOR' ? 'creatorProfile' : user?.role === 'FREELANCER' ? 'freelancerProfile' : null;
  if (!model || !user[model]) return false;
  const data = {};
  if (v.followers !== null && v.followers !== undefined) data.youtubeFollowers = v.followers;
  if (v.handle && !user[model].youtubeHandle) data.youtubeHandle = v.handle;
  if (!Object.keys(data).length) return false;
  await prisma[model].update({ where: { userId }, data });
  return true;
}

/** Refreshes up to `limit` verified channels whose numbers are missing or older than a week. */
async function refreshDueChannels({ limit = 200, now = new Date() } = {}) {
  if (!isConfigured()) return { skipped: 'not_configured' };
  const due = await prisma.socialVerification.findMany({
    where: {
      platform: 'YOUTUBE',
      status: 'VERIFIED',
      socialAccountId: { not: null },
      user: { status: 'ACTIVE' },
      OR: [{ statsUpdatedAt: null }, { statsUpdatedAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) } }],
    },
    orderBy: { statsUpdatedAt: { sort: 'asc', nulls: 'first' } },
    take: limit,
    select: { id: true, userId: true, socialAccountId: true },
  });
  if (!due.length) return { checked: 0 };
  const channels = await fetchChannels([...new Set(due.map((d) => d.socialAccountId))]);
  const counts = { checked: due.length, updated: 0, missing: 0, profilesSynced: 0 };
  for (const d of due) {
    const ch = channels.get(d.socialAccountId);
    // A channel YouTube no longer returns (deleted / terminated): stamp it so it isn't retried every run.
    await prisma.socialVerification.update({
      where: { id: d.id },
      data: ch ? { handle: ch.handle, followers: ch.followers, statsUpdatedAt: now } : { statsUpdatedAt: now },
    });
    if (!ch) { counts.missing += 1; continue; }
    counts.updated += 1;
    if (await syncProfileYoutube(d.userId).catch((err) => { logger.warn('[YouTube] profile sync failed', { userId: d.userId, err: err.message }); return false; })) {
      counts.profilesSynced += 1;
    }
  }
  return counts;
}

module.exports = { isConfigured, fetchChannels, syncProfileYoutube, refreshDueChannels };
