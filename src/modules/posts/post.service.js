const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const MESSAGES = require('../../constants/messages');
const { ROLES, isCompanyRole } = require('../../constants/roles');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');
const s3UploadService = require('../../services/s3/s3Upload.service');
const push = require('../../services/push/push.service');
const { isBlockedBetween } = require('../blocks/block.service');
const logger = require('../../utils/logger');
const categoryService = require('../categories/category.service');
const { assertApprovedBrand } = require('../brands/brandApproval');
const { parseBudget } = require('../../utils/budget');

// Lazy require to avoid a circular dependency — feed.service.js requires post.service.js
// for buildPostInclude/shapePost, so loading invalidateAllFeeds at the top here would grab
// an incomplete exports object. Resolving it at call time (after both modules finish
// loading) sidesteps that.
function invalidateAllFeeds(...args) {
  return require('../feeds/feed.service').invalidateAllFeeds(...args);
}

const EXP_LABEL = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
  EXPERT: 'Expert',
};

function buildPostInclude() {
  return {
    user: {
      select: {
        id: true,
        role: true,
        isPremium: true,
        // Instagram-verified (DM verification done) — drives the "Verified" posts tab and badge.
        instagramVerifications: { where: { status: 'VERIFIED' }, select: { id: true }, take: 1 },
        creatorProfile: {
          select: {
            id: true,
            name: true,
            profilePicture: true,
            location: true,
            categoryId: true,
            category: { select: { id: true, name: true, slug: true } },
            categories: true,
            languages: true,
            language: true,
            experienceLevel: true,
            instagramHandle: true,
            twitterHandle: true,
            facebookHandle: true,
          },
        },
        freelancerProfile: {
          select: {
            id: true,
            name: true,
            profilePicture: true,
            location: true,
            categoryId: true,
            category: { select: { id: true, name: true, slug: true } },
            categories: true,
            languages: true,
            language: true,
            experienceLevel: true,
            skills: true,
            instagramHandle: true,
            twitterHandle: true,
            facebookHandle: true,
          },
        },
        brandProfile: {
          select: {
            id: true,
            name: true,
            profilePicture: true,
            city: true,
            state: true,
            industry: true,
            website: true,
            instagramHandle: true,
          },
        },
      },
    },
  };
}

// Brand requirement posts are always shown to Creators; Freelancers only see
// them when the brand ticked "freelancer required". Non-brand posts don't use
// targetRoles at all (OPPOSITE_FEED_ROLE decides their audience).
function normalizeTargetRoles(role, targetRoles) {
  if (!isCompanyRole(role)) return [];
  const set = new Set([ROLES.CREATOR]);
  if (Array.isArray(targetRoles) && targetRoles.includes(ROLES.FREELANCER)) set.add(ROLES.FREELANCER);
  return [...set];
}

// Extra brand-requirement details, only set via /brand-requirements (the
// /posts validation doesn't accept them).
function requirementFields(data) {
  return {
    requirementTarget: data.requirementTarget || null,
    creatorCountMin: data.creatorCountMin ?? null,
    creatorCountMax: data.creatorCountMax ?? null,
    genderPreference: data.genderPreference || null,
    deliverables: data.deliverables || null,
    visibility: data.visibility || null,
  };
}

// Profiles store `categories` as raw Category-table UUIDs (multi-select), not slugs/names.
// Explore/Home filter tabs compare against human-readable slugs/names, so posts need those
// UUIDs resolved before the frontend can match anything. Batched across a whole list of
// posts (one query) rather than per-post, to avoid an N+1 query per feed page.
async function resolveCategoryMap(posts) {
  const ids = [];
  for (const post of posts) {
    const u = post?.user;
    if (!u) continue;
    ids.push(...(u.creatorProfile?.categories || []), ...(u.freelancerProfile?.categories || []));
  }
  return categoryService.resolveCategoryMap(ids);
}

const isInstagramVerified = (user) => Boolean(user?.instagramVerifications?.length);

function shapeOwner(user, postRole, categoryMap = new Map()) {
  if (!user) return null;
  const role = postRole || user.role;
  if (isCompanyRole(role)) {
    const bp = user.brandProfile;
    return {
      id: user.id, role, name: bp?.name || null, profilePicture: bp?.profilePicture || null,
      location: [bp?.city, bp?.state].filter(Boolean).join(', ') || null,
      industry: bp?.industry || null, website: bp?.website || null,
      languages: null, experience: null, category: null, categories: [], categorySlugs: [], categoryNames: [],
      skills: [], instagramHandle: bp?.instagramHandle || null, twitterHandle: null, facebookHandle: null,
      isPremium: Boolean(user.isPremium),
      isInstagramVerified: isInstagramVerified(user),
    };
  }
  const profile = role === ROLES.CREATOR ? user.creatorProfile : user.freelancerProfile;
  if (!profile) {
    return {
      id: user.id, role, name: null, profilePicture: null, location: null, languages: null,
      experience: null, category: null, categories: [], categorySlugs: [], categoryNames: [],
      skills: [], instagramHandle: null, twitterHandle: null, facebookHandle: null,
      isPremium: Boolean(user.isPremium),
      isInstagramVerified: isInstagramVerified(user),
    };
  }

  // Format languages: prefer the array, fall back to single language string
  const langsArr = profile.languages && profile.languages.length > 0
    ? profile.languages
    : profile.language ? [profile.language] : [];
  const languages = langsArr.join(', ') || null;

  // Normalize: creatorProfile stores it as String ("Intermediate"), freelancerProfile as enum ("INTERMEDIATE")
  const expKey = profile.experienceLevel ? profile.experienceLevel.toUpperCase() : null;
  const experience = expKey ? (EXP_LABEL[expKey] || profile.experienceLevel) : null;

  const rawCategories = Array.isArray(profile.categories) ? profile.categories : [];
  const resolvedCategories = rawCategories.map((id) => categoryMap.get(id)).filter(Boolean);

  return {
    id: user.id,
    role,
    name: profile.name,
    profilePicture: profile.profilePicture,
    location: profile.location,
    languages,
    experience,
    category: profile.category || null,
    categories: rawCategories,
    categorySlugs: resolvedCategories.map((c) => c.slug),
    categoryNames: resolvedCategories.map((c) => c.name),
    isPremium: Boolean(user.isPremium),
    isInstagramVerified: isInstagramVerified(user),
    // Skills and handles were already being selected from the DB but dropped
    // here, so the category screen had to re-fetch each owner's full profile
    // just to read them — one extra request per unique owner in the feed.
    skills: Array.isArray(profile.skills) ? profile.skills : [],
    instagramHandle: profile.instagramHandle || null,
    twitterHandle: profile.twitterHandle || null,
    facebookHandle: profile.facebookHandle || null,
  };
}

function shapePost(post, categoryMap = new Map()) {
  if (!post) return post;
  const { user, ...rest } = post;
  return { ...rest, owner: shapeOwner(user, post.role, categoryMap) };
}

// A post with no expiry (boostHours omitted) stays live forever. One that was
// boosted stops being shown to anyone but its own owner once this time passes.
function notExpiredWhere() {
  return { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
}

function boostHoursToExpiresAt(boostHours) {
  if (!boostHours) return null;
  return new Date(Date.now() + boostHours * 60 * 60 * 1000);
}

/**
 * Who hears about a new Brand / Agency campaign: active Creators (and Freelancers,
 * when the campaign targets them) with category alerts on, whose profile lists the
 * campaign's category. If nobody matches (or there's no category), it falls back to
 * everyone in those roles so a campaign is never posted to silence.
 */
/** End of the chosen day in IST (23:59:59 +05:30), or null. */
function campaignDeadline(applyBy) {
  if (!applyBy) return null;
  const d = new Date(applyBy);
  if (Number.isNaN(d.getTime())) return null;
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  const day = ist.toISOString().slice(0, 10);
  return new Date(`${day}T23:59:59.000+05:30`);
}

async function campaignAudience(post) {
  const baseUser = { status: 'ACTIVE', notifyCategoryPosts: true, pushNotificationsEnabled: true };
  const roles = post.targetRoles || [];
  if (post.category) {
    const cats = await prisma.category.findMany({
      where: { name: { equals: post.category.trim(), mode: 'insensitive' }, isActive: true },
      select: { id: true },
    });
    const catIds = cats.map((c) => c.id);
    if (catIds.length) {
      const matchWhere = (relation) => ({
        OR: [{ categoryId: { in: catIds } }, { categories: { hasSome: catIds } }],
        user: { ...baseUser, ...relation },
      });
      const [creators, freelancers] = await Promise.all([
        roles.includes(ROLES.CREATOR)
          ? prisma.creatorProfile.findMany({ where: matchWhere({ role: ROLES.CREATOR }), select: { userId: true } })
          : [],
        roles.includes(ROLES.FREELANCER)
          ? prisma.freelancerProfile.findMany({ where: matchWhere({ role: ROLES.FREELANCER }), select: { userId: true } })
          : [],
      ]);
      const matched = [...new Set([...creators, ...freelancers].map((m) => m.userId))];
      if (matched.length) return matched;
    }
  }
  const everyone = await prisma.user.findMany({ where: { ...baseUser, role: { in: roles } }, select: { id: true } });
  return everyone.map((u) => u.id);
}

async function createPost(user, data) {
  if (isCompanyRole(user.role)) await assertApprovedBrand(user.id);
  const post = await prisma.post.create({
    data: {
      userId: user.id,
      role: user.role,
      description: data.description,
      location: data.location || null,
      collaborationType: data.collaborationType || 'UNPAID',
      category: data.category || null,
      budget: data.budget || null,
      ...parseBudget(data.budget),
      imageUrl: data.imageUrl || null,
      imageKey: data.imageKey || null,
      imageUrls: Array.isArray(data.imageUrls) ? data.imageUrls : [],
      imageKeys: Array.isArray(data.imageKeys) ? data.imageKeys : [],
      // Brand / Agency campaigns: expiresAt is the "applications close on" deadline.
      expiresAt: isCompanyRole(user.role) ? campaignDeadline(data.applyBy) : boostHoursToExpiresAt(data.boostHours),
      title: isCompanyRole(user.role) ? data.title || null : null,
      targetRoles: normalizeTargetRoles(user.role, data.freelancerRequired ? [ROLES.FREELANCER] : data.targetRoles),
      ...(isCompanyRole(user.role) ? requirementFields(data) : {}),
    },
    include: buildPostInclude(),
  });

  await invalidateAllFeeds();

  // Notify accepted-collaboration connections about the new post.
  const shaped = shapePost(post, await resolveCategoryMap([post]));
  const posterName = shaped.owner?.name || 'Someone';
  const preview = data.description ? data.description.slice(0, 60) : 'Check out my new post';
  setImmediate(async () => {
    try {
      const collabs = await prisma.collaboration.findMany({
        where: {
          // COMPLETED partners stay connected — same rule as messaging.
          status: { in: ['ACCEPTED', 'COMPLETED'] },
          OR: [{ senderId: user.id }, { receiverId: user.id }],
        },
        select: {
          sender: { select: { id: true } },
          receiver: { select: { id: true } },
        },
      });
      // Two users can accumulate multiple accepted/completed collaboration
      // rows over time (one per past post they worked on together) — dedupe
      // to one notification per person, not one per collaboration row.
      const otherIds = new Set(
        collabs.map((c) => (c.sender.id === user.id ? c.receiver.id : c.sender.id)),
      );
      await Promise.all(
        Array.from(otherIds).map(async (otherId) => {
          // A collaboration surviving a block (blocking doesn't cancel it) must
          // not keep pushing "new post" notifications from someone you blocked.
          if (await isBlockedBetween(user.id, otherId)) return;
          return push.sendToUser(otherId, (t) =>
            push.notificationMessage(
              t,
              { type: 'NEW_POST', postId: post.id },
              { title: `${posterName} posted`, body: preview },
            ),
          );
        }),
      );

      // Discovery notification. A Creator's post reaches Freelancers whose
      // profile categories match this post's category — Creators only want
      // Freelancers in the relevant trade to see a given gig. A Freelancer's
      // post reaches ALL Creators regardless of category — Creators want to
      // know about any freelancer availability, not just the one category
      // they last posted in. Never a blanket broadcast to the rest of the
      // app in either direction. Uses a batched multicast (sendBroadcast)
      // rather than one push per recipient, since either audience can run
      // into the thousands.
      //
      // One bulk block-list query instead of a per-recipient isBlockedBetween
      // call — the whole point of sendBroadcast is avoiding per-user
      // round-trips at scale, so exclusion has to batch the same way.
      //
      // Also skips the poster's other profiles on the same phone (shared accountId):
      // a Brand's own Creator profile was told "New campaign for you" about its own post.
      const getBlockedIds = async () => {
        const [blocks, me] = await Promise.all([
          prisma.block.findMany({
            where: { OR: [{ blockerId: user.id }, { blockedId: user.id }] },
            select: { blockerId: true, blockedId: true },
          }),
          prisma.user.findUnique({ where: { id: user.id }, select: { accountId: true } }),
        ]);
        const siblings = me?.accountId
          ? await prisma.user.findMany({ where: { accountId: me.accountId }, select: { id: true } })
          : [];
        return new Set([
          ...blocks.map((b) => (b.blockerId === user.id ? b.blockedId : b.blockerId)),
          ...siblings.map((u) => u.id),
        ]);
      };

      if (user.role === ROLES.CREATOR && data.category) {
        const category = await prisma.category.findFirst({
          where: {
            name: { equals: data.category, mode: 'insensitive' },
            isActive: true,
            applicableRoles: { has: 'FREELANCER' },
          },
          select: { id: true, name: true },
        });
        if (category) {
          const matches = await prisma.freelancerProfile.findMany({
            where: {
              categories: { has: category.id },
              user: { notifyCategoryPosts: true, pushNotificationsEnabled: true },
            },
            select: { userId: true },
          });
          const categoryUserIds = matches
            .map((m) => m.userId)
            .filter((id) => !otherIds.has(id)); // already notified as a collaborator above
          if (categoryUserIds.length) {
            const blockedIds = await getBlockedIds();
            const notBlocked = categoryUserIds.filter((id) => !blockedIds.has(id));
            await push.sendBroadcast(notBlocked, (t) =>
              push.notificationMessage(
                t,
                { type: 'NEW_POST', postId: post.id },
                { title: `New ${category.name} post from ${posterName}`, body: preview },
              ),
            );
          }
        }
      } else if (isCompanyRole(user.role)) {
        // Brand / Agency campaign → "new campaign for you" alerts, only when the
        // composer left "Auto-invite matching creators" on.
        if (data.autoInvite !== false) {
          const audienceIds = (await campaignAudience(post)).filter((id) => !otherIds.has(id));
          if (audienceIds.length) {
            const blockedIds = await getBlockedIds();
            const notBlocked = audienceIds.filter((id) => !blockedIds.has(id));
            const what = post.category ? `${post.category} campaign` : 'campaign';
            await push.sendBroadcast(notBlocked, (t) =>
              push.notificationMessage(
                t,
                { type: 'NEW_BRAND_POST', postId: post.id },
                {
                  title: `New ${what} for you`,
                  body: `${posterName} is looking for ${post.targetRoles.includes(ROLES.FREELANCER) ? 'creators & freelancers' : 'creators'}${post.budget ? ` · ${post.budget}` : ''}. Tap to apply.`,
                },
              ),
            );
          }
        }
      } else if (user.role === ROLES.FREELANCER) {
        const creators = await prisma.user.findMany({
          where: {
            role: ROLES.CREATOR,
            status: 'ACTIVE',
            notifyCategoryPosts: true,
            pushNotificationsEnabled: true,
          },
          select: { id: true },
        });
        const creatorIds = creators
          .map((u) => u.id)
          .filter((id) => !otherIds.has(id)); // already notified as a collaborator above
        if (creatorIds.length) {
          const blockedIds = await getBlockedIds();
          const notBlocked = creatorIds.filter((id) => !blockedIds.has(id));
          await push.sendBroadcast(notBlocked, (t) =>
            push.notificationMessage(
              t,
              { type: 'NEW_POST', postId: post.id },
              { title: `New post from ${posterName}`, body: preview },
            ),
          );
        }
      }
    } catch (err) {
      logger.error('[FCM] post notification failed', { err: err.message });
    }
  });

  return shaped;
}

async function updatePost(user, id, data) {
  const existing = await prisma.post.findUnique({ where: { id } });
  if (!existing || !existing.isActive) throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  if (existing.userId !== user.id) throw ApiError.forbidden(MESSAGES.POST.NOT_OWNER);

  if (data.imageKey && existing.imageKey && data.imageKey !== existing.imageKey) {
    await s3UploadService.deleteObject(existing.imageKey);
  }

  const { boostHours, targetRoles, title, freelancerRequired, ...rest } = data;
  const updateData = boostHours !== undefined ? { ...rest, expiresAt: boostHoursToExpiresAt(boostHours) } : rest;
  if (rest.budget !== undefined) Object.assign(updateData, parseBudget(rest.budget));
  if (isCompanyRole(existing.role)) {
    if (freelancerRequired !== undefined) {
      updateData.targetRoles = normalizeTargetRoles(existing.role, freelancerRequired ? [ROLES.FREELANCER] : []);
    } else if (targetRoles !== undefined) {
      updateData.targetRoles = normalizeTargetRoles(existing.role, targetRoles);
    }
    if (title !== undefined) updateData.title = title || null;
  }

  const post = await prisma.post.update({
    where: { id },
    data: updateData,
    include: buildPostInclude(),
  });
  await invalidateAllFeeds();
  return shapePost(post, await resolveCategoryMap([post]));
}

const BOOST_DURATION_HOURS = 24;
const FREE_BOOSTS_PER_MONTH = 3; // Premium only — this cap applies to Premium users, not free ones

function startOfCurrentMonth() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** Premium "Boost": jumps this post to the top of feeds for 24h. A monthly
 *  allowance (not unlimited) so it stays a deliberate choice per post rather
 *  than something left permanently on. */
async function getBoostQuota(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isPremium: true } });
  if (!user?.isPremium) return { isPremium: false, used: 0, limit: FREE_BOOSTS_PER_MONTH, remaining: 0 };
  const used = await prisma.post.count({
    where: { userId, boostedAt: { gte: startOfCurrentMonth() } },
  });
  return { isPremium: true, used, limit: FREE_BOOSTS_PER_MONTH, remaining: Math.max(FREE_BOOSTS_PER_MONTH - used, 0) };
}

async function boostPost(user, id) {
  const existing = await prisma.post.findUnique({ where: { id } });
  if (!existing || !existing.isActive) throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  if (existing.userId !== user.id) throw ApiError.forbidden(MESSAGES.POST.NOT_OWNER);

  const quota = await getBoostQuota(user.id);
  if (!quota.isPremium) throw ApiError.forbidden('Boost is a Premium feature. Upgrade to Premium to boost your posts.');
  if (quota.remaining <= 0) {
    throw ApiError.forbidden(`You've used all ${FREE_BOOSTS_PER_MONTH} of your Premium boosts this month. It resets on the 1st.`);
  }

  const now = new Date();
  const post = await prisma.post.update({
    where: { id },
    data: { boostedAt: now, boostedUntil: new Date(now.getTime() + BOOST_DURATION_HOURS * 60 * 60 * 1000) },
    include: buildPostInclude(),
  });
  await invalidateAllFeeds();
  return shapePost(post, await resolveCategoryMap([post]));
}

const POST_STATUS_VALUES = ['OPEN', 'COMPLETED', 'CLOSED'];

/** Owner-driven lifecycle control. COMPLETED keeps the post visible as a
 *  record but blocks new collaboration requests from anyone; CLOSED hides it
 *  from feeds like a delete, but — unlike isActive — the owner can reopen it
 *  by setting status back to OPEN. */
async function updatePostStatus(user, id, status, { declinePending = false } = {}) {
  if (!POST_STATUS_VALUES.includes(status)) throw ApiError.badRequest('Invalid post status');
  const existing = await prisma.post.findUnique({ where: { id } });
  if (!existing || !existing.isActive) throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  if (existing.userId !== user.id) throw ApiError.forbidden(MESSAGES.POST.NOT_OWNER);

  const data = { status };
  if (isCompanyRole(existing.role)) data.closedAt = status === 'CLOSED' ? new Date() : null;
  // Reopening a campaign its deadline closed: give it a fresh week, otherwise it
  // stays invisible and the housekeeping job closes it again within 15 minutes.
  if (status === 'OPEN' && isCompanyRole(existing.role) && existing.expiresAt && existing.expiresAt <= new Date()) {
    data.expiresAt = campaignDeadline(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
  }
  const post = await prisma.post.update({
    where: { id },
    data,
    include: buildPostInclude(),
  });
  if (isCompanyRole(existing.role) && (status === 'COMPLETED' || (status === 'CLOSED' && declinePending))) {
    await declinePendingApplicants(existing, status === 'COMPLETED' ? 'completed' : 'closed');
  }
  await invalidateAllFeeds();
  return shapePost(post, await resolveCategoryMap([post]));
}

/**
 * A campaign that's done or deleted can't hire anyone else — answer everyone
 * still waiting instead of leaving their request pending forever.
 */
async function declinePendingApplicants(post, reason) {
  const pending = await prisma.collaboration.findMany({
    where: { postId: post.id, status: 'PENDING' },
    select: { id: true, senderId: true },
  });
  if (!pending.length) return;
  await prisma.collaboration.updateMany({
    where: { id: { in: pending.map((c) => c.id) }, status: 'PENDING' },
    data: { status: 'DECLINED', respondedAt: new Date() },
  });
  const title = post.title || 'This campaign';
  const body = {
    deleted: `"${title}" was removed by the brand, so your application was closed.`,
    completed: `"${title}" has finished hiring. Keep an eye out for new campaigns!`,
    closed: `"${title}" stopped taking applications. Keep an eye out for new campaigns!`,
    stale: `"${title}" closed without a reply on your application. Keep an eye out for new campaigns!`,
  }[reason];
  await Promise.all(pending.map((c) =>
    push.sendToUser(c.senderId, (t) =>
      push.notificationMessage(t, { type: 'COLLAB_DECLINED', collabId: c.id }, { title: 'Campaign closed', body }),
    ).catch(() => {}),
  ));
}

async function deletePost(user, id) {
  const existing = await prisma.post.findUnique({ where: { id } });
  if (!existing || !existing.isActive) throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  if (existing.userId !== user.id) throw ApiError.forbidden(MESSAGES.POST.NOT_OWNER);

  await prisma.post.update({
    where: { id },
    data: { isActive: false },
  });
  if (isCompanyRole(existing.role)) await declinePendingApplicants(existing, 'deleted');

  // Campaign images stay while anyone hired on it is still working (they can
  // still open the campaign brief) — released when the last collab completes.
  const stillWorking = isCompanyRole(existing.role)
    && (await prisma.collaboration.count({ where: { postId: id, status: 'ACCEPTED' } })) > 0;
  if (!stillWorking) await deletePostImages(existing);

  await invalidateAllFeeds();
}

// imageKeys covers multi-image portfolio posts; imageKey is only checked
// as a fallback for older rows that predate the array field.
async function deletePostImages(post) {
  const keys = post.imageKeys?.length ? post.imageKeys : (post.imageKey ? [post.imageKey] : []);
  if (!keys.length) return;
  await Promise.all(keys.map((key) => s3UploadService.deleteObject(key)));
  await prisma.post.update({ where: { id: post.id }, data: { imageUrl: null, imageKey: null, imageUrls: [], imageKeys: [] } });
}

/** A deleted campaign's last active collab just finished — its images can go now. */
async function releaseDeletedCampaignImages(postId) {
  if (!postId) return;
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || post.isActive || !isCompanyRole(post.role)) return;
  const stillWorking = await prisma.collaboration.count({ where: { postId, status: 'ACCEPTED' } });
  if (!stillWorking) await deletePostImages(post);
}

async function getPostById(id, viewerId) {
  const post = await prisma.post.findFirst({
    where: { id, isActive: true, user: { status: 'ACTIVE' } },
    include: buildPostInclude(),
  });
  if (!post) throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  // A boosted post that's expired, or one the owner closed, is invisible to
  // everyone except its owner.
  const isExpired = post.expiresAt && post.expiresAt <= new Date();
  if ((isExpired || post.status === 'CLOSED') && post.userId !== viewerId) {
    throw ApiError.notFound(MESSAGES.POST.NOT_FOUND);
  }
  return shapePost(post, await resolveCategoryMap([post]));
}

async function listMyPosts(user, query = {}) {
  return listUserPosts(user.id, query, user.id);
}

async function listUserPosts(userId, query = {}, viewerId) {
  const { skip, take, page, limit } = parsePagination(query);

  // Gigs are listed on the Gigs screen (My gigs), not with someone's posts.
  const where = { userId, isActive: true, kind: 'POST' };
  if (query.collaborationType) where.collaborationType = query.collaborationType;
  // Owners see all of their own posts (including expired boosts and closed
  // ones); anyone else browsing someone's posts only sees the ones still
  // live and not closed, and only if that user isn't deleted/suspended.
  if (viewerId !== userId) {
    Object.assign(where, notExpiredWhere());
    where.status = { not: 'CLOSED' };
    where.user = { status: 'ACTIVE' };
  }

  const [items, total] = await Promise.all([
    prisma.post.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: buildPostInclude(),
    }),
    prisma.post.count({ where }),
  ]);

  const categoryMap = await resolveCategoryMap(items);
  return {
    items: items.map((p) => shapePost(p, categoryMap)),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

async function savePost(userId, postId) {
  await prisma.savedPost.upsert({
    where: { userId_postId: { userId, postId } },
    update: {},
    create: { userId, postId },
  });
  return { saved: true };
}

async function unsavePost(userId, postId) {
  await prisma.savedPost.deleteMany({ where: { userId, postId } });
  return { saved: false };
}

async function listSavedPosts(userId, query = {}) {
  const { limit = 20, page = 1 } = parsePagination(query);
  const skip = (page - 1) * limit;
  const where = { userId, post: { ...notExpiredWhere(), isActive: true, user: { status: 'ACTIVE' } } };
  const [rows, total] = await Promise.all([
    prisma.savedPost.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: { post: { include: buildPostInclude() } },
    }),
    prisma.savedPost.count({ where }),
  ]);
  const categoryMap = await resolveCategoryMap(rows.map((r) => r.post));
  const items = rows.map(r => shapePost(r.post, categoryMap)).filter(Boolean);
  return { items, meta: buildPaginationMeta({ total, page, limit }) };
}

async function getSavedPostIds(userId) {
  const rows = await prisma.savedPost.findMany({
    where: { userId },
    select: { postId: true },
  });
  return rows.map(r => r.postId);
}

module.exports = {
  createPost,
  updatePost,
  deletePost,
  boostPost,
  getBoostQuota,
  getPostById,
  listMyPosts,
  listUserPosts,
  savePost,
  unsavePost,
  listSavedPosts,
  getSavedPostIds,
  buildPostInclude,
  shapePost,
  resolveCategoryMap,
  notExpiredWhere,
  updatePostStatus,
  campaignDeadline,
  declinePendingApplicants,
  releaseDeletedCampaignImages,
};
