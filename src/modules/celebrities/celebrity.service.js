const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, isCompanyRole } = require('../../constants/roles');
const { assertApprovedBrand } = require('../brands/brandApproval');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');
const push = require('../../services/push/push.service');

// Celebrities are admin-managed listings, not app accounts. App users can follow
// them, and send a message / collaboration request that the Digitag team handles
// from the admin panel (see adminList / adminUpdate below).

const OPEN_STATUSES = ['PENDING', 'CONTACTED'];

const requestSelect = {
  id: true, kind: true, status: true, message: true, campaignName: true, budget: true,
  adminNote: true, respondedAt: true, createdAt: true, updatedAt: true,
  celebrity: { select: { id: true, name: true, photoUrl: true, role: true, isVerified: true } },
};

function shapeRequest(r) {
  return r && { ...r, budget: r.budget == null ? null : Number(r.budget) };
}

async function getActiveCelebrity(celebrityId) {
  const celebrity = await prisma.celebrity.findUnique({
    where: { id: celebrityId },
    select: { id: true, name: true, isActive: true },
  });
  if (!celebrity || !celebrity.isActive) throw ApiError.notFound('Celebrity not found');
  return celebrity;
}

/** Following / requesting needs a finished profile for the active role (same
 *  rule as the app's Complete Profile gate). Requests from brands also need
 *  KYC approval, like ad requests. */
async function assertCanAct(user, { forRequest = false } = {}) {
  const profileOf = {
    [ROLES.CREATOR]: () => prisma.creatorProfile.findUnique({ where: { userId: user.id }, select: { name: true } }),
    [ROLES.FREELANCER]: () => prisma.freelancerProfile.findUnique({ where: { userId: user.id }, select: { name: true } }),
    [ROLES.BRAND]: () => prisma.brandProfile.findUnique({ where: { userId: user.id }, select: { name: true } }),
    [ROLES.AGENCY]: () => prisma.brandProfile.findUnique({ where: { userId: user.id }, select: { name: true } }),
  }[user.role];
  const profile = profileOf ? await profileOf() : null;
  if (!profile || !profile.name) {
    throw ApiError.forbidden('Complete your profile first', { code: 'PROFILE_INCOMPLETE' });
  }
  if (forRequest && isCompanyRole(user.role)) await assertApprovedBrand(user.id);
}

// ── Follow ────────────────────────────────────────────────────────────────

async function followStatus(userId, celebrityId) {
  await getActiveCelebrity(celebrityId);
  const [follow, followers] = await Promise.all([
    prisma.celebrityFollow.findUnique({ where: { userId_celebrityId: { userId, celebrityId } }, select: { id: true } }),
    prisma.celebrityFollow.count({ where: { celebrityId } }),
  ]);
  return { isFollowing: Boolean(follow), followers };
}

async function follow(user, celebrityId) {
  await getActiveCelebrity(celebrityId);
  await assertCanAct(user);
  // Upsert: a double tap / retry is a no-op instead of a unique-constraint error.
  await prisma.celebrityFollow.upsert({
    where: { userId_celebrityId: { userId: user.id, celebrityId } },
    create: { userId: user.id, celebrityId },
    update: {},
  });
  return followStatus(user.id, celebrityId);
}

async function unfollow(userId, celebrityId) {
  await prisma.celebrityFollow.deleteMany({ where: { userId, celebrityId } });
  return followStatus(userId, celebrityId);
}

// ── Requests ──────────────────────────────────────────────────────────────

async function createRequest(user, celebrityId, body) {
  const celebrity = await getActiveCelebrity(celebrityId);
  await assertCanAct(user, { forRequest: true });

  // One open request per user per celebrity: the team is already on it.
  const open = await prisma.celebrityRequest.findFirst({
    where: { userId: user.id, celebrityId, status: { in: OPEN_STATUSES } },
    select: { id: true },
  });
  if (open) {
    throw ApiError.conflict(`You already have an open request with ${celebrity.name}. The Digitag team will get back to you.`);
  }

  const created = await prisma.celebrityRequest.create({
    data: {
      userId: user.id,
      celebrityId,
      kind: body.kind || 'COLLAB',
      message: body.message,
      campaignName: body.campaignName || null,
      budget: body.budget ?? null,
    },
    select: requestSelect,
  });
  return shapeRequest(created);
}

async function listMyRequests(userId, query = {}) {
  const { skip, take, page, limit } = parsePagination(query);
  const where = { userId };
  if (query.celebrityId) where.celebrityId = query.celebrityId;
  const [items, total] = await Promise.all([
    prisma.celebrityRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, select: requestSelect }),
    prisma.celebrityRequest.count({ where }),
  ]);
  return { items: items.map(shapeRequest), meta: buildPaginationMeta({ total, page, limit }) };
}

async function cancelRequest(userId, requestId) {
  const r = await prisma.celebrityRequest.findUnique({ where: { id: requestId }, select: { userId: true, status: true } });
  if (!r || r.userId !== userId) throw ApiError.notFound('Request not found');
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.badRequest('This request is already closed');
  const updated = await prisma.celebrityRequest.update({
    where: { id: requestId },
    data: { status: 'CANCELLED' },
    select: requestSelect,
  });
  return shapeRequest(updated);
}

// ── Admin ─────────────────────────────────────────────────────────────────

const adminRequestSelect = {
  ...requestSelect,
  user: {
    select: {
      id: true, role: true, mobileNumber: true, countryCode: true,
      creatorProfile: { select: { name: true, email: true } },
      freelancerProfile: { select: { name: true, email: true } },
      brandProfile: { select: { name: true, email: true, approvalStatus: true } },
    },
  },
};

function shapeAdminRequest(r) {
  const { user, ...rest } = r;
  const p = user.brandProfile || user.creatorProfile || user.freelancerProfile || {};
  return {
    ...shapeRequest(rest),
    requester: {
      id: user.id,
      role: user.role,
      name: p.name || null,
      email: p.email || null,
      phone: `${user.countryCode || ''}${user.mobileNumber}`,
      brandApprovalStatus: user.brandProfile?.approvalStatus || null,
    },
  };
}

async function adminList(query = {}) {
  const { skip, take, page, limit } = parsePagination(query);
  const where = {};
  if (query.status) where.status = query.status;
  if (query.celebrityId) where.celebrityId = query.celebrityId;
  if (query.search) where.celebrity = { name: { contains: query.search, mode: 'insensitive' } };
  const [items, total] = await Promise.all([
    prisma.celebrityRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, select: adminRequestSelect }),
    prisma.celebrityRequest.count({ where }),
  ]);
  return { items: items.map(shapeAdminRequest), meta: buildPaginationMeta({ total, page, limit }) };
}

const STATUS_COPY = {
  CONTACTED: 'The Digitag team is reaching out to',
  ACCEPTED: 'Good news! Your request was accepted by',
  DECLINED: 'Your request was declined by',
};

async function adminUpdate(requestId, { status, adminNote }) {
  const existing = await prisma.celebrityRequest.findUnique({ where: { id: requestId }, select: { id: true, status: true } });
  if (!existing) throw ApiError.notFound('Request not found');

  const data = {};
  if (status) data.status = status;
  if (adminNote !== undefined) data.adminNote = adminNote || null;
  if (status && status !== existing.status && status !== 'PENDING') data.respondedAt = new Date();

  const updated = await prisma.celebrityRequest.update({ where: { id: requestId }, data, select: adminRequestSelect });

  if (status && status !== existing.status && STATUS_COPY[status]) {
    await push.sendToUser(updated.user.id, (t) =>
      push.notificationMessage(
        t,
        { type: 'CELEBRITY_REQUEST_UPDATE', requestId, celebrityId: updated.celebrity.id },
        { title: 'Celebrity request update', body: `${STATUS_COPY[status]} ${updated.celebrity.name}.` },
      ),
    ).catch(() => {});
  }
  return shapeAdminRequest(updated);
}

module.exports = {
  followStatus,
  follow,
  unfollow,
  createRequest,
  listMyRequests,
  cancelRequest,
  adminList,
  adminUpdate,
};
