const { prisma } = require('../../config/db');
const reviewService = require('../reviews/review.service');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, isCompanyRole } = require('../../constants/roles');
const categoryService = require('../categories/category.service');

// Lazy: collaboration.service pulls in much of the app; load it on first use.
const collabResultsFor = (userId) => require('../collaborations/collaboration.service').resultsSummaryFor(userId);

// Public Instagram stats shown with each connected account (kept in step
// with STATS_SELECT in instagram.service.js).
const INSTAGRAM_STATS_SELECT = {
  engagementRate: true,
  avgReelViews: true,
  postsAnalyzed: true,
  reelsAnalyzed: true,
  statsUpdatedAt: true,
  topMedia: true,
};

async function getUserIdByTag(tagId) {
  const [creator, freelancer] = await Promise.all([
    prisma.creatorProfile.findFirst({ where: { tagId: { equals: tagId, mode: 'insensitive' } }, select: { userId: true } }),
    prisma.freelancerProfile.findFirst({ where: { tagId: { equals: tagId, mode: 'insensitive' } }, select: { userId: true } }),
  ]);
  const match = creator || freelancer;
  if (!match) throw ApiError.notFound('Profile not found');
  return { userId: match.userId };
}

/** Profile columns that must never reach anyone but the owner (full-row
 *  creatorProfile/freelancerProfile selects would otherwise ship them). */
function stripPrivateProfileFields(profile) {
  if (!profile) return profile;
  // eslint-disable-next-line no-unused-vars
  const { email, profilePictureKey, ...rest } = profile;
  return rest;
}

/** Public, shareable "business card" page — thedigitag.ai/creator/:tag and
 *  /freelancer/:tag, for sending a full profile to someone who doesn't have
 *  (or hasn't opened) the app. Deliberately a separate function from
 *  getUserById rather than a parameter on it: getUserById's whole contract
 *  is "never mobileNumber, for anyone" (see its own comment), and this is a
 *  genuine, isolated exception to that — the product decision here is that
 *  a Freelancer's mobile number IS shown on their own public page (they're
 *  offering a service; being reachable is the point), while a Creator's
 *  stays hidden, same as everywhere else in the app. No auth at all, not
 *  even optionalAuth — truly public, since anyone with the link should see
 *  it whether or not they have a DigiTag account.
 */
async function getPublicProfileByTag(tagId) {
  const [creator, freelancer] = await Promise.all([
    prisma.creatorProfile.findFirst({ where: { tagId: { equals: tagId, mode: 'insensitive' } }, select: { userId: true } }),
    prisma.freelancerProfile.findFirst({ where: { tagId: { equals: tagId, mode: 'insensitive' } }, select: { userId: true } }),
  ]);
  const match = creator || freelancer;
  if (!match) throw ApiError.notFound('Profile not found');

  const user = await prisma.user.findUnique({
    // status: 'ACTIVE' in the where, not just trusting the tag lookup — a
    // deleted/suspended user's public page must 404, same as getUserById.
    where: { id: match.userId, status: 'ACTIVE' },
    select: {
      id: true,
      role: true,
      mobileNumber: true,
      createdAt: true,
      isPremium: true,
      mediaKitPublic: true,
      category: { select: { id: true, name: true, slug: true } },
      creatorProfile: true,
      freelancerProfile: true,
    },
  });
  // mediaKitPublic off = the person hid their public page (Privacy settings).
  if (!user || !user.mediaKitPublic) throw ApiError.notFound('Profile not found');

  const [followerCount, followingCount, collabCount, instagramAccounts, completedCollabCount, portfolioPosts, reviews] = await Promise.all([
    prisma.follow.count({ where: { followingId: user.id } }),
    prisma.follow.count({ where: { followerId: user.id } }),
    prisma.collaboration.count({
      where: { status: { in: ['ACCEPTED', 'COMPLETED'] }, OR: [{ senderId: user.id }, { receiverId: user.id }] },
    }),
    prisma.instagramVerification.findMany({
      where: { userId: user.id, status: 'VERIFIED' },
      select: { id: true, instagramUsername: true, followers: true, verifiedAt: true, ...INSTAGRAM_STATS_SELECT },
      orderBy: { verifiedAt: 'asc' },
    }),
    // Media kit extras: finished work, portfolio photos, stars.
    prisma.collaboration.count({ where: { status: 'COMPLETED', OR: [{ senderId: user.id }, { receiverId: user.id }] } }),
    prisma.post.findMany({
      where: { userId: user.id, isActive: true, isHidden: false, OR: [{ imageUrl: { not: null } }, { imageUrls: { isEmpty: false } }] },
      orderBy: { createdAt: 'desc' },
      take: 9,
      select: { id: true, imageUrl: true, imageUrls: true, description: true, category: true },
    }),
    reviewService.listUserReviews(user.id, { page: 1, limit: 3 }),
  ]);

  // Same category-UUID-to-name/slug resolution as getUserById.
  const categoryMap = await categoryService.resolveCategoryMap([
    ...(user.creatorProfile?.categories || []),
    ...(user.freelancerProfile?.categories || []),
  ]);
  const attachResolvedCategories = (profile) => {
    if (!profile) return profile;
    const resolved = (profile.categories || []).map((cid) => categoryMap.get(cid)).filter(Boolean);
    return { ...profile, categorySlugs: resolved.map((c) => c.slug), categoryNames: resolved.map((c) => c.name) };
  };

  return {
    id: user.id,
    role: user.role,
    createdAt: user.createdAt,
    isPremium: user.isPremium,
    category: user.category,
    // The one deliberate exception to "never mobileNumber" — see doc comment above.
    mobileNumber: user.role === ROLES.FREELANCER ? user.mobileNumber : null,
    creatorProfile: stripPrivateProfileFields(attachResolvedCategories(user.creatorProfile)),
    freelancerProfile: stripPrivateProfileFields(attachResolvedCategories(user.freelancerProfile)),
    followerCount,
    followingCount,
    collabCount,
    instagramAccounts,
    completedCollabCount,
    portfolio: portfolioPosts.map((p) => ({
      id: p.id,
      imageUrl: p.imageUrls?.[0] || p.imageUrl,
      caption: p.description ? p.description.slice(0, 140) : null,
      category: p.category,
    })),
    rating: reviews.meta.summary,
    recentReviews: reviews.items,
  };
}

// Fire-and-forget — a logging failure must never break loading someone's
// profile. Self-views don't count (viewing your own profile isn't a "view"),
// and there's no viewerId at all for guests. Upsert on the unique pair keeps
// this to one row per viewer, refreshing viewedAt, rather than growing
// unbounded for repeat visits — which also gives "most recent first" free.
function logProfileView(viewerId, viewedId) {
  if (!viewerId || viewerId === viewedId) return;
  prisma.profileView
    .upsert({
      where: { viewerId_viewedId: { viewerId, viewedId } },
      create: { viewerId, viewedId },
      update: { viewedAt: new Date() },
    })
    .catch(() => {});
}

/** Premium "Who Viewed My Profile" — gated on the caller's own isPremium,
 *  not the viewed users'; views are logged for everyone so upgrading
 *  immediately surfaces past views too, not just future ones. */
async function getProfileViewers(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isPremium: true } });
  if (!user?.isPremium) throw ApiError.forbidden('Who Viewed My Profile is a Premium feature.');

  const views = await prisma.profileView.findMany({
    where: { viewedId: userId },
    orderBy: { viewedAt: 'desc' },
    take: 100,
    include: {
      viewer: {
        select: {
          id: true,
          role: true,
          creatorProfile: { select: { name: true, profilePicture: true } },
          freelancerProfile: { select: { name: true, profilePicture: true } },
          brandProfile: { select: { name: true, profilePicture: true } },
        },
      },
    },
  });

  return views.map((v) => {
    const profile = v.viewer.creatorProfile || v.viewer.freelancerProfile || v.viewer.brandProfile;
    return {
      userId: v.viewer.id,
      role: v.viewer.role,
      name: profile?.name || null,
      profilePicture: profile?.profilePicture || null,
      viewedAt: v.viewedAt,
    };
  });
}

async function getUserById(id, viewerId) {
  logProfileView(viewerId, id);
  const [user, followerCount, followingCount, collabCount, instagramAccounts, collabResults] = await Promise.all([
    // This endpoint is publicly browsable (no auth required) — select only
    // profile-facing fields, never mobileNumber/fcmToken/status/etc.
    prisma.user.findUnique({
      // status: 'ACTIVE' in the where, not just the select — a deleted/
      // suspended user's full profile must 404, not just hide their posts.
      where: { id, status: 'ACTIVE' },
      select: {
        id: true,
        role: true,
        createdAt: true,
        isPremium: true,
        category: { select: { id: true, name: true, slug: true } },
        creatorProfile: true,
        freelancerProfile: true,
        // Public brand card — PAN/GSTIN and contact person stay private.
        brandProfile: {
          select: {
            id: true, name: true, profilePicture: true, industry: true, website: true, bio: true,
            city: true, state: true, companySize: true, instagramHandle: true, youtubeHandle: true, tagId: true,
            approvalStatus: true,
          },
        },
      },
    }),
    prisma.follow.count({ where: { followingId: id } }),
    prisma.follow.count({ where: { followerId: id } }),
    prisma.collaboration.count({
      where: {
        // Ongoing and finished: finished work used to drop out, so 'Collabs' read lower than 'Projects done'.
        status: { in: ['ACCEPTED', 'COMPLETED'] },
        OR: [{ senderId: id }, { receiverId: id }],
      },
    }),
    prisma.instagramVerification.findMany({
      where: { userId: id, status: 'VERIFIED' },
      select: { id: true, instagramUsername: true, followers: true, verifiedAt: true, ...INSTAGRAM_STATS_SELECT },
      orderBy: { verifiedAt: 'asc' },
    }),
    collabResultsFor(id),
  ]);
  if (!user) throw ApiError.notFound('User not found');

  // Profiles store `categories` as raw Category-table UUIDs — resolve them to
  // slugs/names so the app can display them instead of raw ids.
  const categoryMap = await categoryService.resolveCategoryMap([
    ...(user.creatorProfile?.categories || []),
    ...(user.freelancerProfile?.categories || []),
  ]);
  const attachResolvedCategories = (profile) => {
    if (!profile) return profile;
    const resolved = (profile.categories || []).map((cid) => categoryMap.get(cid)).filter(Boolean);
    return { ...profile, categorySlugs: resolved.map((c) => c.slug), categoryNames: resolved.map((c) => c.name) };
  };

  return {
    ...user,
    // Email is private: only the profile's owner gets it back.
    creatorProfile: (viewerId === id ? (x) => x : stripPrivateProfileFields)(attachResolvedCategories(user.creatorProfile)),
    freelancerProfile: (viewerId === id ? (x) => x : stripPrivateProfileFields)(attachResolvedCategories(user.freelancerProfile)),
    followerCount,
    followingCount,
    collabCount,
    instagramAccounts,
    collabResults,
  };
}

async function recomputeProfileCompletion(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
  });
  if (!user) return false;

  const profile = user.role === ROLES.CREATOR
    ? user.creatorProfile
    : isCompanyRole(user.role) ? user.brandProfile : user.freelancerProfile;
  // A profile counts as complete once the user has given a name. Category is
  // optional at signup; selectors can populate it later without re-gating the UX.
  const isCompleted = Boolean(profile && profile.name);

  if (user.isProfileCompleted !== isCompleted) {
    await prisma.user.update({
      where: { id: userId },
      data: { isProfileCompleted: isCompleted },
    });
  }
  return isCompleted;
}

async function getOnboardingStatus(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      isVerified: true,
      isProfileCompleted: true,
      categoryId: true,
    },
  });
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

async function getUserStats(id) {
  const [user, followerCount, followingCount, collabCount, completedCollabCount] = await Promise.all([
    prisma.user.findUnique({ where: { id }, select: { id: true } }),
    prisma.follow.count({ where: { followingId: id } }),
    prisma.follow.count({ where: { followerId: id } }),
    prisma.collaboration.count({
      where: { status: { in: ['ACCEPTED', 'COMPLETED'] }, OR: [{ senderId: id }, { receiverId: id }] },
    }),
    // Finished work (freelancer profile's "Projects done").
    prisma.collaboration.count({
      where: { status: 'COMPLETED', OR: [{ senderId: id }, { receiverId: id }] },
    }),
  ]);
  if (!user) throw ApiError.notFound('User not found');
  return { followerCount, followingCount, collabCount, completedCollabCount };
}

const PRIVACY_FIELDS = {
  isDiscoverable: true,
  showOnlineStatus: true,
  shareDataForPersonalization: true,
  pushNotificationsEnabled: true,
  notifyCategoryPosts: true,
  preferredLanguage: true,
  mediaKitPublic: true,
};

async function getPrivacySettings(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: PRIVACY_FIELDS });
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

async function updatePrivacySettings(userId, data) {
  const allowed = {};
  for (const key of Object.keys(PRIVACY_FIELDS)) {
    if (data[key] !== undefined) allowed[key] = data[key];
  }
  const user = await prisma.user.update({ where: { id: userId }, data: allowed, select: PRIVACY_FIELDS });
  return user;
}

// "Download My Data" — everything the user themselves created or that
// identifies them, in one JSON document. Deliberately excludes the other
// party's private details in shared records (e.g. a collaborator's phone
// number) — this is an export of *your* data, not a backdoor into theirs.
async function exportMyData(userId) {
  const [user, posts, sentCollabs, receivedCollabs, messages, follows, followers, blocks] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, mobileNumber: true, countryCode: true, role: true, isVerified: true,
        isProfileCompleted: true, isPremium: true, createdAt: true,
        creatorProfile: true, freelancerProfile: true, brandProfile: true,
        ...PRIVACY_FIELDS,
      },
    }),
    prisma.post.findMany({ where: { userId }, select: { id: true, description: true, imageUrl: true, location: true, collaborationType: true, budget: true, createdAt: true } }),
    prisma.collaboration.findMany({ where: { senderId: userId }, select: { id: true, status: true, message: true, createdAt: true, receiverId: true } }),
    prisma.collaboration.findMany({ where: { receiverId: userId }, select: { id: true, status: true, message: true, createdAt: true, senderId: true } }),
    prisma.message.findMany({ where: { senderId: userId }, select: { id: true, content: true, createdAt: true, conversationId: true }, orderBy: { createdAt: 'desc' }, take: 1000 }),
    prisma.follow.findMany({ where: { followerId: userId }, select: { followingId: true, createdAt: true } }),
    prisma.follow.findMany({ where: { followingId: userId }, select: { followerId: true, createdAt: true } }),
    prisma.block.findMany({ where: { blockerId: userId }, select: { blockedId: true, createdAt: true } }),
  ]);
  if (!user) throw ApiError.notFound('User not found');

  return {
    exportedAt: new Date().toISOString(),
    account: user,
    posts,
    collaborationsSent: sentCollabs,
    collaborationsReceived: receivedCollabs,
    messagesSent: messages,
    following: follows,
    followers,
    blockedUsers: blocks,
  };
}

module.exports = {
  getUserById,
  getUserIdByTag,
  getPublicProfileByTag,
  getUserStats,
  getProfileViewers,
  recomputeProfileCompletion,
  getOnboardingStatus,
  getPrivacySettings,
  updatePrivacySettings,
  exportMyData,
};
