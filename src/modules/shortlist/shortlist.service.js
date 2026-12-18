// Brand / Agency shortlist: saved creators & freelancers to come back to.
const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, isCompanyRole } = require('../../constants/roles');
const categoryService = require('../categories/category.service');
const { userInclude, shapeUser } = require('../follows/follow.service');
const { buildPaginationMeta } = require('../../utils/pagination');

const TARGET_ROLES = [ROLES.CREATOR, ROLES.FREELANCER];

function assertCompany(viewer) {
  if (!isCompanyRole(viewer.role)) throw ApiError.forbidden('Only brands and agencies can shortlist');
}

async function add(viewer, targetUserId) {
  assertCompany(viewer);
  const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true, status: true } });
  if (!target || target.status !== 'ACTIVE' || !TARGET_ROLES.includes(target.role)) {
    throw ApiError.notFound('Creator not found');
  }
  await prisma.shortlist.upsert({
    where: { ownerId_targetUserId: { ownerId: viewer.id, targetUserId } },
    create: { ownerId: viewer.id, targetUserId },
    update: {},
  });
  return { shortlisted: true };
}

async function remove(viewer, targetUserId) {
  assertCompany(viewer);
  await prisma.shortlist.deleteMany({ where: { ownerId: viewer.id, targetUserId } });
  return { shortlisted: false };
}

async function ids(viewer) {
  if (!isCompanyRole(viewer.role)) return [];
  const rows = await prisma.shortlist.findMany({ where: { ownerId: viewer.id }, select: { targetUserId: true } });
  return rows.map((r) => r.targetUserId);
}

async function list(viewer, paging = null) {
  assertCompany(viewer);
  const where = { ownerId: viewer.id, target: { status: 'ACTIVE' } };
  const total = paging ? await prisma.shortlist.count({ where }) : null;
  const rows = await prisma.shortlist.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    ...(paging ? { skip: paging.skip, take: paging.take } : {}),
    select: {
      createdAt: true,
      target: {
        select: {
          ...userInclude.select,
          instagramVerifications: { where: { status: 'VERIFIED' }, select: { id: true }, take: 1 },
          _count: { select: { followers: true, posts: true } },
        },
      },
    },
  });
  const categoryMap = await categoryService.resolveCategoryMap(
    rows.flatMap((r) => (r.target.creatorProfile || r.target.freelancerProfile)?.categories || []),
  );
  const items = rows.map(({ createdAt, target: { instagramVerifications, _count, ...u } }) => ({
    ...shapeUser(u, categoryMap),
    isVerified: Boolean(instagramVerifications?.length),
    followerCount: _count.followers,
    postCount: _count.posts,
    shortlistedAt: createdAt,
  }));
  return paging ? { items, meta: buildPaginationMeta({ total, page: paging.page, limit: paging.limit }) } : items;
}

module.exports = { add, remove, ids, list };
