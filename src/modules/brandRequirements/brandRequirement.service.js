const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, COMPANY_ROLES, isCompanyRole } = require('../../constants/roles');
const { invitedPostIds } = require('./campaignInvite.service');
const { ratingSummaries } = require('../reviews/review.service');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');
const postService = require('../posts/post.service');
const { parseBudget } = require('../../utils/budget');
const categoryService = require('../categories/category.service');

// The app's "Who are you looking for?" requirements, stored as brand posts so
// they share the creator feed, Collab requests (postId) and applicant flow.
// CREATORS requirements go to Creators (and Freelancers when the brand ticks
// freelancersCanSee); AGENCIES ones to Freelancers too.

const brandUserSelect = {
  select: {
    id: true,
    // BRAND or AGENCY — the app hides chat for agency campaigns (TeamC makes the intro).
    role: true,
    brandProfile: { select: { name: true, profilePicture: true, industry: true, city: true } },
  },
};

// A spot is filled once the brand accepts an applicant (or completes the work).
const FILLED_STATUSES = ['ACCEPTED', 'COMPLETED'];

// Older brand posts have no requirementTarget — they count as CREATORS.
// (A bare NOT would drop them: NULL never satisfies NOT (col = 'AGENCIES').)
const creatorTargetWhere = { OR: [{ requirementTarget: null }, { requirementTarget: { not: 'AGENCIES' } }] };

function shapeRequirement(post, { pitchCount, filledCount } = {}) {
  const filled = filledCount ?? 0;
  return {
    id: post.id,
    brandUserId: post.userId,
    title: post.title,
    budget: post.budget,
    budgetMin: post.budgetMin ?? null,
    budgetMax: post.budgetMax ?? null,
    targetType: post.requirementTarget || 'CREATORS',
    freelancersCanSee: post.targetRoles.includes(ROLES.FREELANCER),
    category: post.category,
    creatorCountMin: post.creatorCountMin,
    creatorCountMax: post.creatorCountMax,
    filledCount: filled,
    spotsLeft: post.creatorCountMax != null ? Math.max(post.creatorCountMax - filled, 0) : null,
    genderPreference: post.genderPreference,
    deliverables: post.deliverables,
    visibility: post.visibility,
    message: post.description || null,
    imageUrls: post.imageUrls?.length ? post.imageUrls : post.imageUrl ? [post.imageUrl] : [],
    status: post.status === 'OPEN' ? 'ACTIVE' : post.status,
    // Campaign deadline ("Applications close on"); null = open until closed / filled.
    applyBy: post.expiresAt ?? null,
    viewCount: post.viewCount,
    ...(pitchCount !== undefined && { pitchCount }),
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    brandUser: post.user,
  };
}

/** postId → accepted/completed applicant count, one grouped query per page. */
async function filledCounts(postIds) {
  if (!postIds.length) return new Map();
  const rows = await prisma.collaboration.groupBy({
    by: ['postId'],
    where: { postId: { in: postIds }, status: { in: FILLED_STATUSES } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.postId, r._count._all]));
}

// ---------------------------------------------------------------------------
// Viewer fit — the Apply to Collab checklist and the list's match score.
// ---------------------------------------------------------------------------

const norm = (v) => String(v || '').trim().toLowerCase();

/** The viewing creator/freelancer's profile, with category UUIDs resolved to names. */
async function loadViewerProfile(user) {
  if (user.role !== ROLES.CREATOR && user.role !== ROLES.FREELANCER) return null;
  const select = { categories: true, categoryId: true, bio: true, profilePicture: true, instagramHandle: true };
  const profile = user.role === ROLES.CREATOR
    ? await prisma.creatorProfile.findUnique({
        where: { userId: user.id },
        select: { ...select, isAvailableForCollab: true },
      })
    : await prisma.freelancerProfile.findUnique({ where: { userId: user.id }, select });
  if (!profile) return { categoryNames: new Set(), profile: null };
  const ids = [...(profile.categories || []), profile.categoryId].filter(Boolean);
  const map = await categoryService.resolveCategoryMap(ids);
  const categoryNames = new Set();
  for (const c of map.values()) {
    if (c.name) categoryNames.add(norm(c.name));
    if (c.slug) categoryNames.add(norm(c.slug));
  }
  return { categoryNames, profile };
}

function categoryMatches(viewer, post) {
  if (!post.category || !viewer) return null;
  const want = norm(post.category);
  for (const have of viewer.categoryNames) {
    if (have === want || have.includes(want) || want.includes(have)) return true;
  }
  return false;
}

/** Checklist rows: met is true/false when the profile tells us, null when it can't. */
function requirementChecks(post, viewer) {
  const rows = [];
  if (post.category) rows.push({ label: `${post.category} profile`, met: categoryMatches(viewer, post) });
  if (post.genderPreference && !/^(any|all|no preference)$/i.test(post.genderPreference.trim())) {
    // Gender isn't stored on profiles — listed as a requirement, never scored.
    rows.push({ label: `${post.genderPreference} creators`, met: null });
  }
  const p = viewer?.profile;
  rows.push({ label: 'Profile photo and bio', met: viewer ? Boolean(p?.profilePicture && p?.bio) : null });
  rows.push({ label: 'Instagram linked', met: viewer ? Boolean(p?.instagramHandle) : null });
  if (p && 'isAvailableForCollab' in p) {
    rows.push({ label: 'Open to collaborations', met: Boolean(p.isAvailableForCollab) });
  }
  return rows;
}

function matchScore(checks) {
  const known = checks.filter((c) => c.met !== null);
  if (!known.length) return null;
  return Math.round((known.filter((c) => c.met).length / known.length) * 100);
}

// ---------------------------------------------------------------------------

async function createRequirement(user, data) {
  if (!isCompanyRole(user.role)) throw ApiError.forbidden('Only brand and agency accounts can post a requirement');
  const post = await postService.createPost(user, {
    description: data.message || '',
    title: data.title || null,
    category: data.category || null,
    budget: data.budget || null,
    freelancerRequired: data.targetType === 'AGENCIES' || data.freelancersCanSee === true,
    requirementTarget: data.targetType || 'CREATORS',
    creatorCountMin: data.creatorCountMin,
    creatorCountMax: data.creatorCountMax,
    genderPreference: data.genderPreference,
    deliverables: data.deliverables,
    visibility: data.visibility,
    autoInvite: data.autoInvite !== false,
    applyBy: data.applyBy || null,
    imageUrl: data.imageUrls?.[0] || null,
    imageKey: data.imageKeys?.[0] || null,
    imageUrls: data.imageUrls || [],
    imageKeys: data.imageKeys || [],
  });
  const row = await prisma.post.findUnique({ where: { id: post.id }, include: { user: brandUserSelect } });
  return shapeRequirement(row, { pitchCount: 0, filledCount: 0 });
}

async function updateRequirement(user, id, data) {
  const post = await prisma.post.findUnique({ where: { id } });
  if (!post || !post.isActive || !isCompanyRole(post.role)) throw ApiError.notFound('Campaign not found');
  if (post.userId !== user.id) throw ApiError.forbidden('Only the owner can edit this campaign');
  if (post.status === 'COMPLETED') throw ApiError.badRequest('This campaign is finished. Post a new one instead.');

  const filled = (await filledCounts([id])).get(id) || 0;
  const min = data.creatorCountMin !== undefined ? data.creatorCountMin : post.creatorCountMin;
  const max = data.creatorCountMax !== undefined ? data.creatorCountMax : post.creatorCountMax;
  if (min != null && max != null && min > max) throw ApiError.badRequest('Minimum creators cannot be more than maximum');
  if (max != null && max > 0 && max < filled) {
    throw ApiError.badRequest(`You've already hired ${filled}. Spots can't go below that.`);
  }

  const patch = {};
  for (const k of ['title', 'category', 'deliverables']) if (data[k] !== undefined) patch[k] = data[k] || null;
  if (data.message !== undefined) patch.description = data.message || '';
  if (data.creatorCountMin !== undefined) patch.creatorCountMin = data.creatorCountMin;
  if (data.creatorCountMax !== undefined) patch.creatorCountMax = data.creatorCountMax;
  if (data.budget !== undefined) Object.assign(patch, { budget: data.budget || null }, parseBudget(data.budget));
  if (data.freelancersCanSee !== undefined) {
    patch.targetRoles = data.freelancersCanSee ? [ROLES.CREATOR, ROLES.FREELANCER] : [ROLES.CREATOR];
    patch.visibility = data.freelancersCanSee ? 'CREATORS_AND_FREELANCERS' : 'CREATORS';
  }
  if (data.applyBy !== undefined) patch.expiresAt = postService.campaignDeadline(data.applyBy);

  if (data.reopen && post.status === 'CLOSED') {
    const deadline = patch.expiresAt !== undefined ? patch.expiresAt : post.expiresAt;
    if (deadline && deadline <= new Date()) throw ApiError.badRequest('Pick a new deadline to reopen this campaign');
    if (max != null && max > 0 && filled >= max) throw ApiError.badRequest('All spots are filled. Add more spots to reopen.');
    Object.assign(patch, { status: 'OPEN', closedAt: null });
  }

  const row = await prisma.post.update({ where: { id }, data: patch, include: { user: brandUserSelect } });
  return shapeRequirement(row, { filledCount: filled });
}

async function listMyRequirements(user, query = {}) {
  const { page, limit, skip, take } = parsePagination(query);
  const baseWhere = { userId: user.id, role: user.role, isActive: true };
  if (query.targetType === 'AGENCIES') baseWhere.requirementTarget = 'AGENCIES';
  else if (query.targetType === 'CREATORS') baseWhere.AND = [creatorTargetWhere];
  // Dashboard filter: active / closed / done.
  const STATUS_FILTER = { active: 'OPEN', closed: 'CLOSED', done: 'COMPLETED' };
  const where = STATUS_FILTER[query.status] ? { ...baseWhere, status: STATUS_FILTER[query.status] } : baseWhere;

  const [posts, total] = await Promise.all([
    prisma.post.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: 'desc' },
      include: { user: brandUserSelect, _count: { select: { collaborations: true } } },
    }),
    prisma.post.count({ where }),
  ]);
  const ids = posts.map((p) => p.id);
  const [filled, stats, summary] = await Promise.all([
    filledCounts(ids),
    campaignStats(ids),
    page === 1 ? ownerSummary(baseWhere) : Promise.resolve(undefined),
  ]);
  return {
    items: posts.map((p) => ({
      ...shapeRequirement(p, { pitchCount: p._count.collaborations, filledCount: filled.get(p.id) }),
      ...(stats.get(p.id) || EMPTY_STATS),
    })),
    meta: { ...buildPaginationMeta({ total, page, limit }), ...(summary ? { summary } : {}) },
  };
}

const EMPTY_STATS = { newCount: 0, savedCount: 0, hiredCount: 0, declinedCount: 0, avgQuote: null };

/** Per campaign: responses by state + average quote (for the card and stats strip). */
async function campaignStats(postIds) {
  const out = new Map();
  if (!postIds.length) return out;
  const [byStatus, saved, quotes] = await Promise.all([
    prisma.collaboration.groupBy({ by: ['postId', 'status'], where: { postId: { in: postIds } }, _count: { _all: true } }),
    prisma.collaboration.groupBy({
      by: ['postId'],
      where: { postId: { in: postIds }, status: 'PENDING', ownerSavedAt: { not: null } },
      _count: { _all: true },
    }),
    prisma.collaboration.groupBy({
      by: ['postId'],
      where: { postId: { in: postIds }, quoteAmount: { not: null }, status: { not: 'CANCELLED' } },
      _avg: { quoteAmount: true },
    }),
  ]);
  const get = (id) => {
    if (!out.has(id)) out.set(id, { ...EMPTY_STATS });
    return out.get(id);
  };
  for (const r of byStatus) {
    const s = get(r.postId);
    if (r.status === 'PENDING') s.newCount += r._count._all;
    else if (r.status === 'ACCEPTED' || r.status === 'COMPLETED') s.hiredCount += r._count._all;
    else if (r.status === 'DECLINED') s.declinedCount += r._count._all;
  }
  for (const r of saved) {
    const s = get(r.postId);
    s.savedCount = r._count._all;
    s.newCount = Math.max(s.newCount - r._count._all, 0); // "new" = pending and not set aside
  }
  for (const r of quotes) get(r.postId).avgQuote = r._avg.quoteAmount != null ? Math.round(r._avg.quoteAmount) : null;
  return out;
}

/** Dashboard header across all my campaigns. */
async function ownerSummary(baseWhere) {
  const now = new Date();
  const soon = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  const mine = { post: baseWhere };
  const [live, closingSoon, waiting, hired, byStatus] = await Promise.all([
    prisma.post.count({ where: { ...baseWhere, status: 'OPEN' } }),
    prisma.post.count({ where: { ...baseWhere, status: 'OPEN', expiresAt: { gt: now, lte: soon } } }),
    prisma.collaboration.count({ where: { ...mine, status: 'PENDING', ownerSavedAt: null } }),
    prisma.collaboration.count({ where: { ...mine, status: { in: ['ACCEPTED', 'COMPLETED'] } } }),
    prisma.post.groupBy({ by: ['status'], where: baseWhere, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]));
  return {
    live,
    closingSoon,
    newResponses: waiting,
    hired,
    byStatus: { active: counts.OPEN || 0, closed: counts.CLOSED || 0, done: counts.COMPLETED || 0 },
  };
}

/** Open, visible brand requirements for this viewer — before niche / sort. */
async function openRequirementsWhere(user, query) {
  const and = [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }];
  const where = {
    role: { in: COMPANY_ROLES },
    status: 'OPEN',
    isActive: true,
    isHidden: false,
    targetRoles: { has: user.role },
    user: { status: 'ACTIVE' },
    AND: and,
  };
  if (query.category) where.category = { contains: query.category, mode: 'insensitive' };
  if (query.targetType === 'AGENCIES') where.requirementTarget = 'AGENCIES';
  else if (query.targetType === 'CREATORS') and.push(creatorTargetWhere);

  const [blocks, me] = await Promise.all([
    prisma.block.findMany({
      where: { OR: [{ blockerId: user.id }, { blockedId: user.id }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: { accountId: true } }),
  ]);
  if (blocks.length) {
    where.userId = { notIn: blocks.map((b) => (b.blockerId === user.id ? b.blockedId : b.blockerId)) };
  }
  // Campaigns from the viewer's own Brand / Agency profile (same phone number) are left out:
  // applying to them is refused ("This is your own profile"), only after filling the form.
  if (me?.accountId) and.push({ user: { OR: [{ accountId: null }, { accountId: { not: me.accountId } }] } });
  return where;
}

const withAnd = (where, clause) => ({ ...where, AND: [...where.AND, clause] });

function nicheWhere(niche) {
  const q = { contains: niche, mode: 'insensitive' };
  return {
    OR: [{ title: q }, { description: q }, { category: q }, { user: { brandProfile: { industry: q } } }],
  };
}

/** Header card on Paid Collabs: live count and this week's open budget. */
async function openSummary(where) {
  const week = { ...where, createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } };
  // Open-ended ("₹5,00,000+") budgets count at their floor.
  const budgetOf = async (w) => {
    const [withMax, floorOnly] = await Promise.all([
      prisma.post.aggregate({ where: { ...w, budgetMax: { not: null } }, _sum: { budgetMax: true } }),
      prisma.post.aggregate({ where: { ...w, budgetMax: null, budgetMin: { not: null } }, _sum: { budgetMin: true } }),
    ]);
    return (withMax._sum.budgetMax || 0) + (floorOnly._sum.budgetMin || 0);
  };
  const [liveCount, weekBudget, openBudget] = await Promise.all([prisma.post.count({ where }), budgetOf(week), budgetOf(where)]);
  // openBudget: every live campaign (the banner). weekBudget kept for older app builds.
  return { liveCount, weekBudget, openBudget };
}

/** Best match: posts in the viewer's categories first, then the rest — both newest first, paged as one list. */
async function findBestMatchPage(where, viewer, skip, take) {
  const findPage = (w, s, t) => prisma.post.findMany({
    where: w, skip: s, take: t, orderBy: { createdAt: 'desc' }, include: { user: brandUserSelect },
  });
  const cats = viewer ? [...viewer.categoryNames] : [];
  if (!cats.length) return findPage(where, skip, take);

  const matchOr = cats.map((c) => ({ category: { equals: c, mode: 'insensitive' } }));
  const matched = withAnd(where, { OR: matchOr });
  const rest = withAnd(where, { OR: [{ category: null }, { NOT: { OR: matchOr } }] });
  const matchedTotal = await prisma.post.count({ where: matched });
  const head = skip < matchedTotal ? await findPage(matched, skip, take) : [];
  const remaining = take - head.length;
  const tail = remaining > 0 ? await findPage(rest, Math.max(skip - matchedTotal, 0), remaining) : [];
  return [...head, ...tail];
}

const PAY_ORDER = [
  { budgetMin: { sort: 'desc', nulls: 'last' } },
  { budgetMax: { sort: 'desc', nulls: 'first' } },
  { createdAt: 'desc' },
];

/** "Opportunities For You" / Paid Collabs — open brand requirements visible to my role. */
async function listOpenRequirements(user, query = {}) {
  const { page, limit, skip, take } = parsePagination(query);
  const baseWhere = await openRequirementsWhere(user, query);
  const where = query.niche ? withAnd(baseWhere, nicheWhere(query.niche)) : baseWhere;
  const sort = query.sort || 'newest';
  const viewer = await loadViewerProfile(user);

  const postsPromise = sort === 'best'
    ? findBestMatchPage(where, viewer, skip, take)
    : prisma.post.findMany({
        where,
        skip,
        take,
        orderBy: sort === 'pay' ? PAY_ORDER : [{ createdAt: 'desc' }],
        include: { user: brandUserSelect },
      });
  const [posts, total, summary] = await Promise.all([
    postsPromise,
    prisma.post.count({ where }),
    // Only the first page renders the header card.
    page === 1 ? openSummary(baseWhere) : Promise.resolve(undefined),
  ]);

  const ids = posts.map((p) => p.id);
  const [mine, filled, invited, ratings] = await Promise.all([
    // My own interest in each — so the app shows "Applied" instead of
    // offering a second request the backend would reject as a duplicate.
    ids.length
      ? prisma.collaboration.findMany({
          where: { senderId: user.id, postId: { in: ids } },
          select: { postId: true, status: true },
        })
      : [],
    filledCounts(ids),
    invitedPostIds(user.id, ids),
    ratingSummaries(posts.map((p) => p.userId)),
  ]);
  const myStatusByPost = new Map(mine.map((c) => [c.postId, c.status]));
  return {
    items: posts.map((p) => ({
      ...shapeRequirement(p, { filledCount: filled.get(p.id) }),
      myInterestStatus: myStatusByPost.get(p.id) || null,
      invited: invited.has(p.id),
      brandRating: ratings.get(p.userId) || null,
      matchScore: matchScore(requirementChecks(p, viewer)),
    })),
    meta: { ...buildPaginationMeta({ total, page, limit }), ...(summary && { summary }) },
  };
}

/** Detail — counts a view unless the posting brand is looking at its own. */
async function getRequirementById(user, id) {
  const post = await prisma.post.findUnique({ where: { id }, include: { user: brandUserSelect } });
  if (!post || !isCompanyRole(post.role)) throw ApiError.notFound('Requirement not found');

  const isOwner = post.userId === user.id;
  // People hired on it keep access to the brief + images, even once it's closed or deleted.
  const isHired = !isOwner && (await prisma.collaboration.count({
    where: { postId: id, senderId: user.id, status: { in: ['ACCEPTED', 'COMPLETED'] } },
  })) > 0;
  if (!post.isActive && !isOwner && !isHired) throw ApiError.notFound('Requirement not found');
  if (!isOwner && !isHired) {
    if (post.isHidden || post.status === 'CLOSED' || !post.targetRoles.includes(user.role)) {
      throw ApiError.notFound('Requirement not found');
    }
    await prisma.post.update({ where: { id }, data: { viewCount: { increment: 1 } } });
    post.viewCount += 1;
  }

  const [filled, mine, viewer, invited, ratings] = await Promise.all([
    filledCounts([id]),
    isOwner
      ? null
      : prisma.collaboration.findFirst({
          where: { senderId: user.id, postId: id },
          select: { id: true, status: true, message: true, quoteAmount: true, sampleLinks: true, createdAt: true, updatedAt: true },
        }),
    isOwner ? null : loadViewerProfile(user),
    isOwner ? new Set() : invitedPostIds(user.id, [id]),
    ratingSummaries([post.userId]),
  ]);
  const checks = requirementChecks(post, viewer);
  return {
    ...shapeRequirement(post, { filledCount: filled.get(id) }),
    myInterestStatus: mine?.status || null,
    myApplication: mine || null,
    invited: invited.has(id),
    brandRating: ratings.get(post.userId) || null,
    requirements: checks,
    matchScore: isOwner ? null : matchScore(checks),
    // The brand deleted it; only the owner and people hired on it still get here.
    removed: !post.isActive,
  };
}

module.exports = { updateRequirement, createRequirement, listMyRequirements, listOpenRequirements, getRequirementById };
