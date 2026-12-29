const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, OPPOSITE_FEED_ROLE } = require('../../constants/roles');
const { assertNotBlocked, isBlockedBetween } = require('../blocks/block.service');
const push = require('../../services/push/push.service');
const categoryService = require('../categories/category.service');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');
const { withRatings: withRatingsOnly } = require('../reviews/review.service');
const { RELATED_CATEGORY_SLUGS } = require('../../constants/categoryAliases');

/** userId → number of collaborations they finished (COMPLETED), either side. */
async function completedCollabCounts(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const counts = new Map(unique.map((id) => [id, 0]));
  if (!unique.length) return counts;
  const where = { status: 'COMPLETED' };
  const [asSender, asReceiver] = await Promise.all([
    prisma.collaboration.groupBy({ by: ['senderId'], where: { ...where, senderId: { in: unique } }, _count: { _all: true } }),
    prisma.collaboration.groupBy({ by: ['receiverId'], where: { ...where, receiverId: { in: unique } }, _count: { _all: true } }),
  ]);
  for (const r of asSender) counts.set(r.senderId, (counts.get(r.senderId) || 0) + r._count._all);
  for (const r of asReceiver) counts.set(r.receiverId, (counts.get(r.receiverId) || 0) + r._count._all);
  return counts;
}

/**
 * People cards' work record: collab rating ({ average, count }) and
 * completedCollabs. Freelancer cards lead with these; creators carry them too.
 */
async function withRatings(items, idOf = (it) => it?.id) {
  if (!Array.isArray(items) || !items.length) return items;
  const [rated, done] = await Promise.all([withRatingsOnly(items, idOf), completedCollabCounts(items.map(idOf))]);
  return rated.map((it) => (it ? { ...it, completedCollabs: done.get(idOf(it)) ?? 0 } : it));
}

// The person's biggest verified Instagram account, with its public stats.
const igVerifiedSelect = {
  instagramVerifications: {
    where: { status: 'VERIFIED' },
    select: { instagramUsername: true, followers: true, engagementRate: true, avgReelViews: true },
    orderBy: [{ followers: { sort: 'desc', nulls: 'last' } }],
    take: 1,
  },
  // Verified YouTube / Facebook accounts, so cards only mark those platforms as verified.
  socialVerifications: {
    where: { status: 'VERIFIED' },
    select: { platform: true, handle: true, followers: true, socialAccountId: true },
  },
};
const isIgVerified = (u) => Boolean(u.instagramVerifications?.length);
/** Public Instagram numbers for a card, or null when Instagram gave us none. */
function instagramCardStats(u) {
  const a = u.instagramVerifications?.[0];
  if (!a || (a.followers == null && a.engagementRate == null && a.avgReelViews == null)) return null;
  return {
    username: a.instagramUsername,
    followers: a.followers,
    engagementRate: a.engagementRate,
    avgReelViews: a.avgReelViews,
  };
}

const userInclude = {
  select: {
    ...igVerifiedSelect,
    id: true,
    role: true,
    isPremium: true,
    createdAt: true,
    creatorProfile: { select: { name: true, profilePicture: true, location: true, bio: true, categories: true, languages: true, instagramHandle: true, instagramFollowers: true, youtubeHandle: true, youtubeFollowers: true, twitterHandle: true, facebookHandle: true, experienceLevel: true, rateReel: true, rateStory: true, ratePost: true, rateYoutubeVideo: true } },
    freelancerProfile: { select: { name: true, profilePicture: true, location: true, bio: true, categories: true, languages: true, skills: true, instagramHandle: true, instagramFollowers: true, twitterHandle: true, facebookHandle: true, experienceLevel: true, hourlyRate: true, availability: true } },
  },
};

function creatorStartingRate(cp) {
  if (!cp) return null;
  const rates = [cp.rateReel, cp.rateStory, cp.ratePost, cp.rateYoutubeVideo].filter((r) => r != null && r > 0);
  return rates.length ? Math.min(...rates) : null;
}

function shapeUser(u, categoryMap) {
  if (!u) return null;
  const profile = u.creatorProfile || u.freelancerProfile;
  const categoryNames = categoryMap
    ? (profile?.categories || []).map((cid) => categoryMap.get(cid)?.name).filter(Boolean)
    : [];
  return {
    id: u.id,
    role: u.role,
    name: profile ? profile.name : null,
    profilePicture: profile ? profile.profilePicture : null,
    location: profile ? profile.location : null,
    bio: profile ? profile.bio : null,
    isPremium: Boolean(u.isPremium),
    categoryNames,
    // Included so screens listing suggestions don't have to fetch each
    // user's full profile separately just to show skills/socials.
    skills: Array.isArray(profile?.skills) ? profile.skills : [],
    instagramHandle: profile?.instagramHandle || null,
    twitterHandle: profile?.twitterHandle || null,
    facebookHandle: profile?.facebookHandle || null,
    youtubeHandle: profile?.youtubeHandle || null,
    instagramFollowers: profile?.instagramFollowers ?? null,
    youtubeFollowers: profile?.youtubeFollowers ?? null,
    languages: Array.isArray(profile?.languages) ? profile.languages : [],
    // For the app's category list filters (Experience, Price, Availability) and "Newest" sort,
    // which otherwise only had these for people who had made a post.
    experienceLevel: profile?.experienceLevel ? String(profile.experienceLevel).toUpperCase() : null,
    hourlyRate: profile?.hourlyRate != null ? Number(profile.hourlyRate) : null,
    // Creators only: their lowest rate-card price ("From ₹X" on cards).
    startingRate: creatorStartingRate(u.creatorProfile),
    // Freelancers only (AVAILABLE / BUSY / NOT_AVAILABLE); Creators have no availability.
    availability: u.freelancerProfile?.availability || null,
    createdAt: u.createdAt || null,
    // Followers / engagement rate / average reel views from their biggest
    // verified Instagram account (null when Instagram gave us nothing).
    instagram: instagramCardStats(u),
    ...socialCardFields(u),
  };
}

/** Which platforms are verified, with the verified YouTube channel's subscribers. */
function socialCardFields(u) {
  const sv = u.socialVerifications || [];
  const yt = sv.filter((v) => v.platform === 'YOUTUBE').sort((a, b) => (b.followers ?? -1) - (a.followers ?? -1))[0];
  return {
    instagramVerified: isIgVerified(u),
    youtubeVerified: Boolean(yt),
    facebookVerified: sv.some((v) => v.platform === 'FACEBOOK'),
    youtubeChannelId: yt?.socialAccountId || null,
    ...(yt && yt.followers != null ? { youtubeFollowers: yt.followers } : {}),
    ...(yt && yt.handle && !u.creatorProfile?.youtubeHandle ? { youtubeHandle: yt.handle } : {}),
  };
}

async function follow(followerId, followingId, followerRole) {
  if (followerId === followingId) throw ApiError.badRequest('Cannot follow yourself');
  await assertNotBlocked(followerId, followingId);
  const other = await prisma.user.findUnique({ where: { id: followingId } });
  if (!other || other.status !== 'ACTIVE') throw ApiError.notFound('User not found');

  const allowedRoles = OPPOSITE_FEED_ROLE[followerRole] || [];
  if (!allowedRoles.includes(other.role)) {
    throw ApiError.forbidden('You can only follow users of a different role');
  }

  const existing = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId, followingId } },
  });
  if (existing) return existing;

  const created = await prisma.follow.create({ data: { followerId, followingId } });

  const followerUser = await prisma.user.findUnique({
    where: { id: followerId },
    select: { creatorProfile: { select: { name: true } }, freelancerProfile: { select: { name: true } } },
  });
  const followerName = followerUser?.creatorProfile?.name || followerUser?.freelancerProfile?.name || 'Someone';
  // notificationMessage (not the data-only builders) — this is exactly what
  // makes it persist to the Notifications tab and show a foreground banner,
  // same as every other notification type.
  await push.sendToUser(followingId, (t) =>
    push.notificationMessage(
      t,
      { type: 'NEW_FOLLOWER', followerId },
      { title: 'New Follower', body: `${followerName} started following you` },
    ),
  );

  return created;
}

async function unfollow(followerId, followingId) {
  const result = await prisma.follow.deleteMany({ where: { followerId, followingId } });
  return { unfollowed: result.count > 0 };
}

// viewerId is the person asking to see the list — omitted (or equal to userId)
// when viewing your own. While either side has blocked the other, that
// person's followers/following stay hidden from the blocked party; the
// blocker themselves can still browse the blocked user's profile freely.
async function listFollowing(userId, viewerId, paging = null) {
  const empty = paging ? { items: [], meta: buildPaginationMeta({ total: 0, page: paging.page, limit: paging.limit }) } : [];
  if (viewerId && viewerId !== userId && (await isBlockedBetween(userId, viewerId))) return empty;
  // A deleted/suspended account shouldn't keep appearing in someone else's
  // following/followers list — same status check as everywhere else.
  const where = { followerId: userId, following: { status: 'ACTIVE' } };
  const [rows, total] = await Promise.all([
    prisma.follow.findMany({
      where,
      include: { following: userInclude },
      orderBy: { createdAt: 'desc' },
      ...(paging ? { skip: paging.skip, take: paging.take } : {}),
    }),
    paging ? prisma.follow.count({ where }) : null,
  ]);
  const users = rows.map((r) => shapeUser(r.following));
  return paging ? { items: users, meta: buildPaginationMeta({ total, page: paging.page, limit: paging.limit }) } : users;
}

async function listFollowers(userId, viewerId, paging = null) {
  const empty = paging ? { items: [], meta: buildPaginationMeta({ total: 0, page: paging.page, limit: paging.limit }) } : [];
  if (viewerId && viewerId !== userId && (await isBlockedBetween(userId, viewerId))) return empty;
  const where = { followingId: userId, follower: { status: 'ACTIVE' } };
  const [rows, total] = await Promise.all([
    prisma.follow.findMany({
      where,
      include: { follower: userInclude },
      orderBy: { createdAt: 'desc' },
      ...(paging ? { skip: paging.skip, take: paging.take } : {}),
    }),
    paging ? prisma.follow.count({ where }) : null,
  ]);
  const users = rows.map((r) => shapeUser(r.follower));
  return paging ? { items: users, meta: buildPaginationMeta({ total, page: paging.page, limit: paging.limit }) } : users;
}

async function listSuggestions(userId, { page, limit, role, location, locations, categorySlug, includeFollowed } = {}) {
  // Was a flat take-only fetch with no page concept at all — every call
  // returned the exact same top-N recent signups, so a caller wanting more
  // had no way to actually get more, only a bigger single batch. Real
  // page/skip now, same 50-per-page cap as before, kept backward compatible:
  // no page passed still behaves exactly like the old default (page 1).
  const { skip, take, page: p, limit: l } = parsePagination({ page, limit }, { limit: 20, maxLimit: 50 });

  const me = await prisma.user.findUnique({ where: { id: userId } });
  if (!me) throw ApiError.notFound('User not found');

  const targetRoles = OPPOSITE_FEED_ROLE[me.role] || [];

  // Users I already follow — exclude from suggestions. Browsing a place
  // (people-results) passes includeFollowed, so its list matches the place's
  // creator count, which counts everyone.
  const browseAll = includeFollowed === true || includeFollowed === 'true';
  const following = browseAll ? [] : await prisma.follow.findMany({
    where: { followerId: userId },
    select: { followingId: true },
  });
  const excludeIds = new Set([userId, ...following.map((f) => f.followingId)]);

  const where = {
    // Optional filters the app's "browse people" screen sends (people-results):
    // narrow to one of the viewer's target roles, a city, and/or a category.
    role: { in: role && targetRoles.includes(role) ? [role] : targetRoles },
    status: 'ACTIVE',
    isProfileCompleted: true,
    id: { notIn: Array.from(excludeIds) },
  };
  const profileFilters = [];
  const city = typeof location === 'string' ? location.trim() : '';
  if (city) profileFilters.push({ OR: citySpellings(city).map((x) => ({ location: { contains: x, mode: 'insensitive' } })) });
  // `locations`: several place names separated by "|" (a state's name and its
  // cities); a profile matching any one of them is included.
  const places = typeof locations === 'string'
    ? [...new Set(locations.split('|').map((x) => x.trim()).filter(Boolean))].slice(0, 40)
    : [];
  if (places.length) profileFilters.push({ OR: places.map((x) => ({ location: { contains: x, mode: 'insensitive' } })) });
  if (categorySlug) {
    const category = await categoryService.getCategoryBySlug(categorySlug);
    profileFilters.push({ OR: [{ categoryId: category.id }, { categories: { has: category.id } }] });
  }
  if (profileFilters.length) {
    const match = { AND: profileFilters };
    where.OR = [{ creatorProfile: match }, { freelancerProfile: match }];
  }

  const [total, candidates] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      ...userInclude,
    }),
  ]);

  // Profiles store `categories` as raw Category-table UUIDs — resolve them to
  // names so the suggestion cards can show what the person does instead of a
  // generic "Suggested for you" caption.
  const categoryMap = await categoryService.resolveCategoryMap(
    candidates.flatMap((c) => (c.creatorProfile || c.freelancerProfile)?.categories || []),
  );

  return {
    data: await withRatings(candidates.map((c) => shapeUser(c, categoryMap))),
    meta: buildPaginationMeta({ total, page: p, limit: l }),
  };
}

// listSuggestions above is deliberately capped at 50 recent signups across
// every category combined — fine for "people you might know", useless for
// "show me everyone in category X" (a category with more matches than fit
// in that 50-user recency sample just never surfaces most of its members,
// no matter how high a caller raises its own limit). This queries the
// category assignment directly instead, so a category with genuinely 60
// members returns something close to all 60, paginated properly.
async function listByCategory(user, { categorySlug, page, limit } = {}) {
  const category = await categoryService.getCategoryBySlug(categorySlug);
  const { skip, take, page: p, limit: l } = parsePagination({ page, limit }, { limit: 30, maxLimit: 100 });

  // A category belongs to one role (applicableRoles): "Lifestyle & Living" lists
  // Creators, "Photography" lists Freelancers — whoever is browsing. (It used to
  // follow the feed's "opposite role" rule, so a Creator opening a Creator
  // category always got an empty list.) Categories without roles fall back to
  // that old rule.
  const categoryRoles = (category.applicableRoles || []).filter((r) => LISTABLE_ROLES.includes(r));
  const targetRoles = categoryRoles.length
    ? categoryRoles
    : user ? (OPPOSITE_FEED_ROLE[user.role] || []) : OPPOSITE_FEED_ROLE[ROLES.CREATOR];

  const excludeIds = user ? [user.id] : [];
  // Checks both the single primary categoryId and the multi-select
  // categories[] array — a profile with several categories (freelancers
  // especially) still matches on any one of them, not just whichever
  // happens to be "primary".
  // Plus older categories that mean the same thing (constants/categoryAliases.js).
  const related = RELATED_CATEGORY_SLUGS[category.slug] || [];
  const relatedIds = related.length
    ? (await prisma.category.findMany({ where: { slug: { in: related } }, select: { id: true } })).map((c) => c.id)
    : [];
  const categoryIds = [category.id, ...relatedIds];
  const categoryMatch = { OR: [{ categoryId: { in: categoryIds } }, { categories: { hasSome: categoryIds } }] };

  const where = {
    role: { in: targetRoles },
    status: 'ACTIVE',
    isProfileCompleted: true,
    id: { notIn: excludeIds },
    OR: [{ creatorProfile: categoryMatch }, { freelancerProfile: categoryMatch }],
  };

  const [total, candidates] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      ...userInclude,
    }),
  ]);

  const categoryMap = await categoryService.resolveCategoryMap(
    candidates.flatMap((c) => (c.creatorProfile || c.freelancerProfile)?.categories || []),
  );

  return {
    data: await withRatings(candidates.map((c) => shapeUser(c, categoryMap))),
    meta: buildPaginationMeta({ total, page: p, limit: l }),
  };
}

// ── Home sections (Top Creators, Star Creators, Creators by location) ──────

const LISTABLE_ROLES = [ROLES.CREATOR, ROLES.FREELANCER];

function listableWhere(role, viewer) {
  return {
    role,
    status: 'ACTIVE',
    isProfileCompleted: true,
    ...(viewer ? { id: { not: viewer.id } } : {}),
  };
}

// "Verified" on people lists = finished Instagram DM verification (User.isVerified only
// means the phone number passed OTP, which is true for nearly everyone).
const IG_VERIFIED = { instagramVerifications: { some: { status: 'VERIFIED' } } };
/** Ids of users (matching `where`) with the most verified Instagram followers. */
async function idsByInstagramFollowers(where, take) {
  const rows = await prisma.instagramVerification.findMany({
    where: { status: 'VERIFIED', followers: { not: null }, user: where },
    orderBy: [{ followers: 'desc' }, { verifiedAt: 'asc' }],
    // A person can have several accounts: over-fetch, keep each person once.
    take: take * 3,
    select: { userId: true },
  });
  return [...new Set(rows.map((r) => r.userId))].slice(0, take);
}

/**
 * Most-followed users of one role. `featured` puts Instagram-verified users first
 * (Star Creators) and still fills the list with the most-followed rest, so the
 * section is never empty just because few accounts are verified yet.
 */
/*
 * `sort: 'instagram'` (Brand home Top Creators) ranks by verified Instagram
 * followers instead, then tops up with the most-followed rest.
 */
async function listTop(viewer, { role = ROLES.CREATOR, featured = false, limit = 12, sort } = {}) {
  const targetRole = LISTABLE_ROLES.includes(role) ? role : ROLES.CREATOR;
  const take = Math.min(Math.max(Number(limit) || 12, 1), 100);
  const isFeatured = featured === true || featured === 'true';
  const orderBy = [{ followers: { _count: 'desc' } }, { createdAt: 'desc' }];
  const where = listableWhere(targetRole, viewer);
  const select = {
    ...userInclude.select,
    ...igVerifiedSelect,
    _count: { select: { followers: true, posts: true } },
  };
  let rows = [];
  if (sort === 'instagram') {
    const ids = await idsByInstagramFollowers(where, take);
    const found = ids.length ? await prisma.user.findMany({ where: { AND: [where, { id: { in: ids } }] }, select }) : [];
    const byId = new Map(found.map((u) => [u.id, u]));
    rows = ids.map((id) => byId.get(id)).filter(Boolean);
  } else if (isFeatured) {
    rows = await prisma.user.findMany({ where: { ...where, ...IG_VERIFIED }, orderBy, take, select });
  }
  if (rows.length < take) {
    const seen = rows.map((r) => r.id);
    const more = await prisma.user.findMany({
      where: seen.length ? { AND: [where, { id: { notIn: seen } }] } : where,
      orderBy,
      take: take - rows.length,
      select,
    });
    rows.push(...more);
  }
  const categoryMap = await categoryService.resolveCategoryMap(
    rows.flatMap((u) => (u.creatorProfile || u.freelancerProfile)?.categories || []),
  );
  return withRatings(rows.map(({ instagramVerifications, ...u }) => ({
    ...shapeUser(u, categoryMap),
    isVerified: isIgVerified({ instagramVerifications }),
    instagramVerified: isIgVerified({ instagramVerifications }),
    instagram: instagramCardStats({ instagramVerifications }),
    followerCount: u._count.followers,
    postCount: u._count.posts,
  })));
}

/**
 * "Similar Profiles" on a creator/freelancer page: same role, sharing at least
 * one category, most-followed first. Topped up with the most-followed of that
 * role when too few share a category, so the section isn't empty for new niches.
 */
async function listSimilar(viewer, userId, { limit = 6 } = {}) {
  const take = Math.min(Math.max(Number(limit) || 6, 1), 20);
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, creatorProfile: { select: { categories: true } }, freelancerProfile: { select: { categories: true } } },
  });
  if (!target || !LISTABLE_ROLES.includes(target.role)) throw ApiError.notFound('User not found');

  const blocks = viewer
    ? await prisma.block.findMany({
        where: { OR: [{ blockerId: viewer.id }, { blockedId: viewer.id }] },
        select: { blockerId: true, blockedId: true },
      })
    : [];
  const exclude = [target.id, ...(viewer ? [viewer.id] : []), ...blocks.map((b) => (b.blockerId === viewer.id ? b.blockedId : b.blockerId))];

  const base = { role: target.role, status: 'ACTIVE', isProfileCompleted: true, id: { notIn: exclude } };
  const categories = (target.creatorProfile || target.freelancerProfile)?.categories || [];
  const profileKey = target.role === ROLES.CREATOR ? 'creatorProfile' : 'freelancerProfile';
  const select = { ...userInclude.select, ...igVerifiedSelect, _count: { select: { followers: true, posts: true } } };
  const orderBy = [{ followers: { _count: 'desc' } }, { createdAt: 'desc' }];

  const rows = categories.length
    ? await prisma.user.findMany({ where: { ...base, [profileKey]: { categories: { hasSome: categories } } }, orderBy, take, select })
    : [];
  if (rows.length < take) {
    const more = await prisma.user.findMany({
      where: { ...base, id: { notIn: [...exclude, ...rows.map((r) => r.id)] } },
      orderBy,
      take: take - rows.length,
      select,
    });
    rows.push(...more);
  }

  const categoryMap = await categoryService.resolveCategoryMap(
    rows.flatMap((u) => (u.creatorProfile || u.freelancerProfile)?.categories || []),
  );
  return withRatings(rows.map(({ instagramVerifications, ...u }) => ({
    ...shapeUser(u, categoryMap),
    isVerified: isIgVerified({ instagramVerifications }),
    instagramVerified: isIgVerified({ instagramVerifications }),
    instagram: instagramCardStats({ instagramVerifications }),
    followerCount: u._count.followers,
    postCount: u._count.posts,
  })));
}

// Typed as a "city" but not one: states, union territories and the country.
const NOT_A_CITY = new Set([
  'india', 'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat', 'haryana',
  'himachal pradesh', 'jharkhand', 'karnataka', 'kerala', 'madhya pradesh', 'maharashtra', 'manipur', 'meghalaya',
  'mizoram', 'nagaland', 'odisha', 'orissa', 'punjab', 'rajasthan', 'sikkim', 'tamil nadu', 'tamilnadu', 'telangana',
  'tripura', 'uttar pradesh', 'uttarakhand', 'west bengal', 'andaman and nicobar islands', 'dadra and nagar haveli',
  'daman and diu', 'jammu and kashmir', 'ladakh', 'lakshadweep', 'puducherry', 'ap', 'ts', 'up',
]);
// Cities re-counted per request (the most common first parts); the home shows at most 30.
const CITY_CANDIDATES = 60;

// Spellings of the same city; the first is the name shown on the card. Counting and the
// city's people list both match any of them, so "Bangalore" and "Bengaluru" are one card.
const CITY_ALIASES = [
  ['Bengaluru', 'Bangalore'],
  ['Visakhapatnam', 'Vizag', 'Vishakhapatnam', 'Visakapatnam', 'Vishakapatnam'],
  ['Mumbai', 'Bombay'],
  ['Gurugram', 'Gurgaon'],
  ['Kolkata', 'Calcutta'],
  ['Chennai', 'Madras'],
  ['Puducherry', 'Pondicherry'],
  ['Thiruvananthapuram', 'Trivandrum'],
  ['Kochi', 'Cochin'],
  ['Mysuru', 'Mysore'],
  ['Vadodara', 'Baroda'],
  ['Rajahmundry', 'Rajamahendravaram', 'Rajamundry'],
  ['Tirupati', 'Tirupathi'],
  ['Secunderabad', 'Secundrabad'],
];
const ALIAS_GROUP = new Map(CITY_ALIASES.flatMap((g) => g.map((n) => [n.toLowerCase(), g])));
/** Every spelling to match for a city name (just the name itself when it has no aliases). */
const citySpellings = (city) => ALIAS_GROUP.get(String(city).trim().toLowerCase()) || [String(city).trim()];

/** "Hyderabad, Telangana" / " hyderabad " → "Hyderabad". */
function cityOf(location) {
  const first = String(location || '').split(',')[0].replace(/\s+/g, ' ').trim();
  if (!first) return null;
  return first.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

async function viewerCity(viewer) {
  if (!viewer) return null;
  const u = await prisma.user.findUnique({
    where: { id: viewer.id },
    select: {
      creatorProfile: { select: { location: true } },
      freelancerProfile: { select: { location: true } },
      brandProfile: { select: { city: true } },
    },
  });
  return cityOf(u?.brandProfile?.city || u?.creatorProfile?.location || u?.freelancerProfile?.location);
}

/**
 * How many listable users of a role are in each city (parsed from the
 * free-text profile location), plus the viewer's own city as `near`.
 */
async function listCities(viewer, { role = ROLES.CREATOR, limit = 12 } = {}) {
  const targetRole = LISTABLE_ROLES.includes(role) ? role : ROLES.CREATOR;
  const profileModel = targetRole === ROLES.FREELANCER ? prisma.freelancerProfile : prisma.creatorProfile;
  const [profiles, total] = await Promise.all([
    profileModel.findMany({
      where: { location: { not: null }, user: listableWhere(targetRole, null) },
      select: { location: true, categoryId: true, categories: true },
      take: 20000,
    }),
    // Everyone listable of this role, located or not (the home's "N creators" line).
    prisma.user.count({ where: listableWhere(targetRole, null) }),
  ]);

  // Candidate cities: the first part of each free-text location ("Hyderabad, Telangana"
  // → "Hyderabad"), skipping states / the country people sometimes type as their city.
  const firstParts = new Map();
  for (const p of profiles) {
    const raw = cityOf(p.location);
    // Skip states / the country, and junk with no real name in it ("#00").
    if (!raw || NOT_A_CITY.has(raw.toLowerCase()) || !/[a-z]{3}/i.test(raw)) continue;
    const city = ALIAS_GROUP.has(raw.trim().toLowerCase()) ? citySpellings(raw)[0] : raw;
    firstParts.set(city, (firstParts.get(city) || 0) + 1);
  }
  const candidates = [...firstParts.entries()].sort((a, b) => b[1] - a[1]).slice(0, CITY_CANDIDATES).map(([c]) => c);

  // Count the way the city's list finds people (location contains the city, any case), so the
  // number on a card matches what opens: "Madhapur, Hyderabad" counts for Hyderabad too.
  const lowered = profiles.map((p) => ({ loc: String(p.location || '').toLowerCase(), p }));
  const statFor = (city) => {
    const needles = citySpellings(city).map((x) => x.toLowerCase());
    let count = 0;
    const categories = new Set();
    for (const { loc, p } of lowered) {
      if (!needles.some((n) => loc.includes(n))) continue;
      count += 1;
      if (p.categoryId) categories.add(p.categoryId);
      for (const c of p.categories || []) categories.add(c);
    }
    return { city, count, categoryCount: categories.size };
  };
  const seenCity = new Set();
  const all = candidates
    .filter((c) => { const k = c.toLowerCase(); if (seenCity.has(k)) return false; seenCity.add(k); return true; })
    .map(statFor)
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));

  const mine = await viewerCity(viewer);
  const mineName = mine ? citySpellings(mine)[0] : null;
  const near = mineName ? (all.find((c) => c.city.toLowerCase() === mineName.toLowerCase()) || statFor(mineName)) : null;
  const take = Math.min(Math.max(Number(limit) || 12, 1), 30);
  return { total, near, cities: all.filter((c) => c.city !== near?.city).slice(0, take) };
}

async function status(followerId, followingId) {
  const row = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId, followingId } },
  });
  return { isFollowing: !!row };
}

module.exports = {
  userInclude,
  shapeUser,
  withRatings,
  completedCollabCounts,
  follow,
  unfollow,
  listFollowing,
  listFollowers,
  listSuggestions,
  listByCategory,
  listTop,
  listSimilar,
  listCities,
  cityOf,
  status,
};
