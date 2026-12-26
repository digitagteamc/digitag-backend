const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { runExclusive, JOB_LOCKS } = require('./jobLock');
const { trackerSides } = require('../modules/collaborations/collaboration.service');
const { fetchInstagramStats, instagramShortcode, isConfigured } = require('../modules/instagram/instagramStats');

// Campaign results: when the delivering side marks content sent with an
// Instagram post/reel link, read that post's public numbers (views, likes,
// comments) from the delivering side's verified Instagram account on day 0
// (soon after it is sent), 1, 3 and 7. After day 7 the hiring side gets one
// push: "Your collab results are ready". A post that can't be found on the
// account within 2 days is marked NOT_FOUND.
//
// Shares Meta's Business Discovery budget (~200 calls an hour) with the
// stats refresh job, so each run checks at most BATCH collabs.

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const CHECKPOINT_DAYS = [0, 1, 3, 7];
const GIVE_UP_AFTER = 2 * DAY;
// Past day 9 the tracking ends with whatever snapshots it has.
const FINISH_AFTER = 9 * DAY;
// A post not found yet is looked for again after this long, not every run.
const RETRY_AFTER = 3 * 60 * MINUTE;
const BATCH = 20;
const RUN_EVERY = 30 * MINUTE;

/**
 * The checkpoint day due now, or null (pure). A checkpoint is due once its
 * time has come and no snapshot was taken for it or a later day; only the
 * latest due checkpoint is taken, so a late run doesn't take several at once.
 */
function dueCheckpoint(submittedAt, history, now = new Date()) {
  if (!submittedAt) return null;
  const elapsed = now.getTime() - new Date(submittedAt).getTime();
  const taken = new Set((Array.isArray(history) ? history : []).map((h) => h.day));
  const lastTaken = taken.size ? Math.max(...taken) : -1;
  const reached = CHECKPOINT_DAYS.filter((d) => elapsed >= d * DAY);
  const day = reached.length ? reached[reached.length - 1] : null;
  return day !== null && day > lastTaken ? day : null;
}

/** Finds the post with this shortcode among the account's recent media (pure). */
function findMedia(media, shortcode) {
  return (media || []).find((m) => instagramShortcode(m.permalink) === shortcode) || null;
}

function resultsText(views, likes) {
  const fmt = (n) => (n >= 100000 ? `${(n / 100000).toFixed(1).replace(/\.0$/, '')}L`
    : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n));
  if (typeof views === 'number') return `${fmt(views)} views${typeof likes === 'number' ? ` and ${fmt(likes)} likes` : ''} in 7 days. See the full report in My Collabs.`;
  if (typeof likes === 'number') return `${fmt(likes)} likes in 7 days. See the full report in My Collabs.`;
  return 'See the full report in My Collabs.';
}

const partySelect = { id: true, role: true };

async function handlesOf(userId) {
  const rows = await prisma.instagramVerification.findMany({
    where: { userId, status: 'VERIFIED' },
    orderBy: { verifiedAt: 'asc' },
    select: { instagramUsername: true },
  });
  return [...new Set(rows.map((r) => r.instagramUsername))];
}

/** Checks one collab. Returns 'rate_limited' to stop the run, otherwise what happened. */
async function checkOne(c, now) {
  const shortcode = instagramShortcode(c.contentLink);
  const history = Array.isArray(c.resultHistory) ? c.resultHistory : [];
  const day = dueCheckpoint(c.contentSubmittedAt, history, now);
  if (!shortcode) {
    await prisma.collaboration.update({ where: { id: c.id }, data: { resultStatus: null } });
    return 'skipped';
  }
  const elapsed = now.getTime() - new Date(c.contentSubmittedAt).getTime();
  if (elapsed >= FINISH_AFTER) return finish(c, history, now);
  if (day === null) return 'not_due';

  const sides = trackerSides([c.sender, c.receiver]);
  const doerId = sides?.doerId || c.senderId;
  let found = null;
  for (const handle of await handlesOf(doerId)) {
    const res = await fetchInstagramStats(handle, { now });
    if (!res.ok && (res.reason === 'rate_limited' || res.reason === 'not_configured')) return 'rate_limited';
    if (res.ok) found = findMedia(res.media, shortcode);
    if (found) break;
  }

  if (!found) {
    const giveUp = !history.length && now.getTime() - new Date(c.contentSubmittedAt).getTime() >= GIVE_UP_AFTER;
    await prisma.collaboration.update({
      where: { id: c.id },
      data: { resultCheckedAt: now, ...(giveUp ? { resultStatus: 'NOT_FOUND' } : {}) },
    });
    return giveUp ? 'not_found' : 'missing';
  }

  const snap = {
    day,
    at: now.toISOString(),
    views: typeof found.view_count === 'number' ? found.view_count : null,
    likes: typeof found.like_count === 'number' ? found.like_count : null,
    comments: typeof found.comments_count === 'number' ? found.comments_count : null,
  };
  const done = day === CHECKPOINT_DAYS[CHECKPOINT_DAYS.length - 1];
  await prisma.collaboration.update({
    where: { id: c.id },
    data: {
      contentMediaId: String(found.id),
      resultViews: snap.views,
      resultLikes: snap.likes,
      resultComments: snap.comments,
      resultHistory: [...history, snap],
      resultCheckedAt: now,
      resultStatus: done ? 'DONE' : 'TRACKING',
      ...(done && !c.resultNotifiedAt ? { resultNotifiedAt: now } : {}),
    },
  });

  if (done && !c.resultNotifiedAt && sides) {
    await push.sendToUser(sides.completerId, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_RESULTS', collabId: c.id },
        { title: 'Your collab results are ready', body: resultsText(snap.views, snap.likes) },
      ),
    ).catch((err) => logger.warn('[CollabResults] push failed', { err: err.message }));
  }
  return 'snapshot';
}

/** Ends tracking past day 9: DONE with the snapshots taken (and the push), or NOT_FOUND with none. */
async function finish(c, history, now) {
  const last = history[history.length - 1];
  await prisma.collaboration.update({
    where: { id: c.id },
    data: { resultStatus: last ? 'DONE' : 'NOT_FOUND', resultCheckedAt: now, ...(last && !c.resultNotifiedAt ? { resultNotifiedAt: now } : {}) },
  });
  const sides = trackerSides([c.sender, c.receiver]);
  if (last && !c.resultNotifiedAt && sides) {
    await push.sendToUser(sides.completerId, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_RESULTS', collabId: c.id },
        { title: 'Your collab results are ready', body: resultsText(last.views, last.likes).replace('in 7 days', `in ${last.day} day${last.day === 1 ? '' : 's'}`) },
      ),
    ).catch((err) => logger.warn('[CollabResults] push failed', { err: err.message }));
  }
  return last ? 'snapshot' : 'not_found';
}

/** Whether a collab should be looked at in this run (pure). */
function isDue(c, now = new Date()) {
  if (c.resultCheckedAt && now.getTime() - new Date(c.resultCheckedAt).getTime() < RETRY_AFTER) return false;
  const elapsed = now.getTime() - new Date(c.contentSubmittedAt).getTime();
  return elapsed >= FINISH_AFTER || dueCheckpoint(c.contentSubmittedAt, c.resultHistory, now) !== null;
}

async function runOnce(now = new Date()) {
  const candidates = await prisma.collaboration.findMany({
    where: { resultStatus: 'TRACKING', contentSubmittedAt: { not: null } },
    // Least recently checked first; never-checked (just sent) before all.
    orderBy: [{ resultCheckedAt: { sort: 'asc', nulls: 'first' } }],
    take: 200,
    select: {
      id: true, senderId: true, contentLink: true, contentSubmittedAt: true,
      resultHistory: true, resultNotifiedAt: true, resultCheckedAt: true,
      sender: { select: partySelect }, receiver: { select: partySelect },
    },
  });
  const counts = { due: 0, snapshot: 0, missing: 0, not_found: 0 };
  for (const c of candidates) {
    if (counts.due >= BATCH) break;
    if (!isDue(c, now)) continue;
    counts.due += 1;
    const r = await checkOne(c, now);
    if (r === 'rate_limited') {
      counts.stoppedBecause = r;
      break;
    }
    if (counts[r] !== undefined) counts[r] += 1;
  }
  return counts;
}

async function runCollabResults() {
  if (!isConfigured()) return;
  try {
    await runExclusive(JOB_LOCKS.COLLAB_RESULTS, async () => {
      const res = await runOnce();
      if (res.due) logger.info('[CollabResults] checked', res);
    }, { timeoutMs: 10 * 60 * 1000 });
  } catch (err) {
    logger.error('[CollabResults] job failed', { err: err.message });
  }
}

function scheduleCollabResults() {
  setTimeout(runCollabResults, 4 * MINUTE).unref();
  return setInterval(runCollabResults, RUN_EVERY).unref();
}

module.exports = { scheduleCollabResults, runCollabResults, runOnce, dueCheckpoint, isDue, findMedia, resultsText };
