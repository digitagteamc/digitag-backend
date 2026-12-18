const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { displayName } = require('../../utils/userHelpers');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');
const push = require('../../services/push/push.service');

/*
 * Collab reviews: once a collaboration is COMPLETED, both sides can rate the other
 * 1–5 stars with an optional short comment. One review per person per collab; it
 * can be edited for 14 days. Admins can hide abusive reviews (they stop counting).
 */

const EDIT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const reviewerSelect = {
  id: true,
  role: true,
  creatorProfile: { select: { name: true, profilePicture: true } },
  freelancerProfile: { select: { name: true, profilePicture: true } },
  brandProfile: { select: { name: true, profilePicture: true } },
};

function shapeReview(r, reviewer) {
  const p = reviewer?.creatorProfile || reviewer?.freelancerProfile || reviewer?.brandProfile || {};
  return {
    id: r.id,
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    reviewer: reviewer ? { id: reviewer.id, role: reviewer.role, name: displayName(reviewer), picture: p.profilePicture || null } : null,
  };
}

async function reviewCollab(user, collaborationId, { rating, comment }) {
  const collab = await prisma.collaboration.findUnique({
    where: { id: collaborationId },
    select: { id: true, status: true, senderId: true, receiverId: true },
  });
  if (!collab) throw ApiError.notFound('Collaboration not found');
  if (collab.senderId !== user.id && collab.receiverId !== user.id) throw ApiError.forbidden('Only the two people in this collab can rate it');
  if (collab.status !== 'COMPLETED') throw ApiError.badRequest('You can rate a collab once it is marked complete');
  const revieweeId = collab.senderId === user.id ? collab.receiverId : collab.senderId;

  const existing = await prisma.collabReview.findUnique({
    where: { collaborationId_reviewerId: { collaborationId, reviewerId: user.id } },
  });
  if (existing && Date.now() - existing.createdAt.getTime() > EDIT_WINDOW_MS) {
    throw ApiError.badRequest('Reviews can only be edited for 14 days');
  }
  const data = { rating, comment: comment?.trim() || null };
  const review = existing
    ? await prisma.collabReview.update({ where: { id: existing.id }, data })
    : await prisma.collabReview.create({ data: { ...data, collaborationId, reviewerId: user.id, revieweeId } });

  if (!existing) {
    const me = await prisma.user.findUnique({ where: { id: user.id }, select: reviewerSelect });
    await push.sendToUser(revieweeId, (t) =>
      push.notificationMessage(
        t,
        { type: 'NEW_REVIEW', collabId: collaborationId },
        { title: `${displayName(me) || 'Someone'} rated your collab ${'★'.repeat(rating)}`, body: data.comment || 'Rate them back from My Collabs.' },
      ),
    ).catch(() => {});
  }
  return shapeReview(review);
}

/** userId → { average, count } over visible reviews. */
async function ratingSummaries(userIds) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await prisma.collabReview.groupBy({
    by: ['revieweeId'],
    where: { revieweeId: { in: ids }, isHidden: false },
    _avg: { rating: true },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.revieweeId, { average: Math.round((r._avg.rating || 0) * 10) / 10, count: r._count._all }]));
}

/**
 * Adds `rating: { average, count }` (or null when unrated) to each item, for
 * the star pill on profile cards. `idOf` picks the user id from an item.
 */
async function withRatings(items, idOf = (it) => it?.id) {
  if (!Array.isArray(items) || !items.length) return items;
  const map = await ratingSummaries(items.map(idOf));
  return items.map((it) => (it ? { ...it, rating: map.get(idOf(it)) || null } : it));
}

async function ratingSummary(userId) {
  return (await ratingSummaries([userId])).get(userId) || { average: null, count: 0 };
}

async function listUserReviews(userId, query = {}) {
  const { skip, take, page, limit } = parsePagination(query);
  const where = { revieweeId: userId, isHidden: false };
  const [rows, total, summary] = await Promise.all([
    prisma.collabReview.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.collabReview.count({ where }),
    ratingSummary(userId),
  ]);
  const reviewers = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.reviewerId) } }, select: reviewerSelect });
  const byId = new Map(reviewers.map((u) => [u.id, u]));
  return { items: rows.map((r) => shapeReview(r, byId.get(r.reviewerId))), meta: { ...buildPaginationMeta({ total, page, limit }), summary } };
}

/** collabId → my rating, for "Rate" / "You rated ★4" on My Collabs. */
async function myReviewsFor(userId, collabIds) {
  if (!collabIds.length) return new Map();
  const rows = await prisma.collabReview.findMany({
    where: { reviewerId: userId, collaborationId: { in: collabIds } },
    select: { collaborationId: true, rating: true, comment: true },
  });
  return new Map(rows.map((r) => [r.collaborationId, { rating: r.rating, comment: r.comment }]));
}

// ---------- admin ----------

async function adminListReviews(query = {}) {
  const { skip, take, page, limit } = parsePagination(query);
  const where = {};
  if (query.hidden === 'true' || query.hidden === true) where.isHidden = true;
  if (query.maxRating) where.rating = { lte: Number(query.maxRating) };
  const [rows, total] = await Promise.all([
    prisma.collabReview.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.collabReview.count({ where }),
  ]);
  const users = await prisma.user.findMany({
    where: { id: { in: rows.flatMap((r) => [r.reviewerId, r.revieweeId]) } },
    select: reviewerSelect,
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const person = (u) => (u ? { id: u.id, role: u.role, name: displayName(u) } : null);
  return {
    items: rows.map((r) => ({ ...shapeReview(r, byId.get(r.reviewerId)), reviewee: person(byId.get(r.revieweeId)), reviewer: person(byId.get(r.reviewerId)), isHidden: r.isHidden, collaborationId: r.collaborationId })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

async function adminSetHidden(admin, id, isHidden) {
  const r = await prisma.collabReview.update({ where: { id }, data: { isHidden } }).catch(() => null);
  if (!r) throw ApiError.notFound('Review not found');
  await prisma.adminActivityLog
    .create({ data: { adminId: admin.id, adminName: admin.name, action: isHidden ? 'Hid review' : 'Unhid review', target: id } })
    .catch(() => {});
  return { id: r.id, isHidden: r.isHidden };
}

module.exports = { reviewCollab, ratingSummaries, ratingSummary, withRatings, listUserReviews, myReviewsFor, adminListReviews, adminSetHidden };
