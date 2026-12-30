const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, isCompanyRole } = require('../../constants/roles');
const { displayName } = require('../../utils/userHelpers');
const categoryService = require('../categories/category.service');
const { ratingSummaries } = require('../reviews/review.service');
const push = require('../../services/push/push.service');

/*
 * The owner's "View responses" screen: every response to one campaign, enriched
 * with who the person is (followers, rating, match), split into tabs, sortable.
 */

const TABS = {
  // Pending responses from deleted accounts can't be hired; leave them out.
  new: { status: 'PENDING', ownerSavedAt: null, sender: { status: { not: 'DELETED' } } },
  saved: { status: 'PENDING', ownerSavedAt: { not: null }, sender: { status: { not: 'DELETED' } } },
  hired: { status: { in: ['ACCEPTED', 'COMPLETED'] } },
  declined: { status: 'DECLINED' },
};

const profileSelect = {
  name: true, profilePicture: true, location: true, tagId: true, bio: true, instagramHandle: true,
  instagramFollowers: true, youtubeFollowers: true, categories: true, categoryId: true,
};
const applicantSelect = {
  id: true, role: true, isPremium: true,
  creatorProfile: { select: { ...profileSelect, isAvailableForCollab: true } },
  freelancerProfile: { select: profileSelect },
};

const norm = (s) => String(s || '').trim().toLowerCase();

async function ownCampaign(user, postId) {
  const post = await prisma.post.findUnique({ where: { id: postId } });
  if (!post || !isCompanyRole(post.role)) throw ApiError.notFound('Campaign not found');
  if (post.userId !== user.id) throw ApiError.forbidden('Only the owner can manage responses');
  return post;
}

function quoteFit(quote, post) {
  if (quote == null || (post.budgetMin == null && post.budgetMax == null)) return null;
  if (post.budgetMin != null && quote < post.budgetMin) return 'below';
  if (post.budgetMax != null && quote > post.budgetMax) return 'above';
  return 'within';
}

/** Same signals as the applicant-side match % (brandRequirement.service), from the owner's side. */
function scoreFor(post, profile, categoryNames) {
  const checks = [];
  if (post.category) {
    const want = norm(post.category);
    checks.push(categoryNames.has(want) || [...categoryNames].some((c) => c.includes(want) || want.includes(c)));
  }
  checks.push(Boolean(profile?.profilePicture && profile?.bio));
  checks.push(Boolean(profile?.instagramHandle));
  if (profile && 'isAvailableForCollab' in profile) checks.push(Boolean(profile.isAvailableForCollab));
  return checks.length ? Math.round((checks.filter(Boolean).length / checks.length) * 100) : null;
}

async function listResponses(user, postId, query = {}) {
  const post = await ownCampaign(user, postId);
  const tab = TABS[query.tab] ? query.tab : 'new';

  const [rows, counts] = await Promise.all([
    prisma.collaboration.findMany({
      where: { postId, ...TABS[tab] },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { sender: { select: applicantSelect } },
    }),
    Promise.all(Object.entries(TABS).map(async ([k, w]) => [k, await prisma.collaboration.count({ where: { postId, ...w } })])),
  ]);

  const profiles = rows.map((r) => r.sender?.creatorProfile || r.sender?.freelancerProfile || null);
  const catIds = profiles.flatMap((p) => [...(p?.categories || []), p?.categoryId].filter(Boolean));
  const [catMap, ratings] = await Promise.all([
    categoryService.resolveCategoryMap([...new Set(catIds)]),
    ratingSummaries(rows.map((r) => r.senderId)),
  ]);

  let items = rows.map((r, i) => {
    const p = profiles[i];
    const names = new Set();
    for (const id of [...(p?.categories || []), p?.categoryId].filter(Boolean)) {
      const c = catMap.get(id);
      if (c?.name) names.add(norm(c.name));
      if (c?.slug) names.add(norm(c.slug));
    }
    const followers = Math.max(p?.instagramFollowers || 0, p?.youtubeFollowers || 0) || null;
    return {
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
      respondedAt: r.respondedAt,
      message: r.message,
      quoteAmount: r.quoteAmount,
      quoteFit: quoteFit(r.quoteAmount, post),
      sampleLinks: r.sampleLinks || [],
      savedAt: r.ownerSavedAt,
      responseNote: r.responseNote,
      matchScore: scoreFor(post, p, names),
      applicant: {
        id: r.senderId,
        role: r.sender?.role,
        name: p?.name || displayName(r.sender) || null,
        picture: p?.profilePicture || null,
        location: p?.location || null,
        tagId: p?.tagId || null,
        isPremium: Boolean(r.sender?.isPremium),
        followers,
        instagramHandle: p?.instagramHandle || null,
        rating: ratings.get(r.senderId) || null,
      },
    };
  });

  const sort = query.sort || 'match';
  const by = {
    match: (a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1),
    quote: (a, b) => (a.quoteAmount ?? Infinity) - (b.quoteAmount ?? Infinity),
    followers: (a, b) => (b.applicant.followers ?? -1) - (a.applicant.followers ?? -1),
    rating: (a, b) => (b.applicant.rating?.average ?? -1) - (a.applicant.rating?.average ?? -1),
    newest: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
  }[sort];
  if (by) items = [...items].sort((a, b) => by(a, b) || new Date(b.createdAt) - new Date(a.createdAt));

  return {
    items,
    counts: Object.fromEntries(counts),
    campaign: {
      id: post.id, title: post.title, budget: post.budget, status: post.status,
      creatorCountMax: post.creatorCountMax, isAgency: post.role === ROLES.AGENCY,
    },
  };
}

async function setSaved(user, postId, collabId, saved) {
  await ownCampaign(user, postId);
  const c = await prisma.collaboration.findUnique({ where: { id: collabId } });
  if (!c || c.postId !== postId) throw ApiError.notFound('Response not found');
  if (c.status !== 'PENDING') throw ApiError.badRequest('Only waiting responses can be saved for later');
  await prisma.collaboration.update({ where: { id: collabId }, data: { ownerSavedAt: saved ? new Date() : null } });
  return { id: collabId, saved };
}

/** "Decline all remaining" — every waiting response (optionally also the saved ones). */
async function declineRemaining(user, postId, { note = null, includeSaved = false } = {}) {
  const post = await ownCampaign(user, postId);
  const where = { postId, status: 'PENDING', ...(includeSaved ? {} : { ownerSavedAt: null }) };
  const pending = await prisma.collaboration.findMany({ where, select: { id: true, senderId: true } });
  if (!pending.length) return { declined: 0 };
  const clean = note?.trim() || null;
  await prisma.collaboration.updateMany({
    where: { id: { in: pending.map((c) => c.id) }, status: 'PENDING' },
    data: { status: 'DECLINED', respondedAt: new Date(), ...(clean ? { responseNote: clean } : {}) },
  });
  const owner = await prisma.user.findUnique({ where: { id: user.id }, select: { role: true, brandProfile: { select: { name: true } } } });
  const who = owner?.brandProfile?.name || (owner?.role === ROLES.AGENCY ? 'The agency' : 'The brand');
  const title = post.title || 'their campaign';
  const body = `${who} went with other people for "${title}".${clean ? ` "${clean}"` : ''}`;
  await Promise.all(pending.map((c) =>
    push.sendToUser(c.senderId, (t) =>
      push.notificationMessage(t, { type: 'COLLAB_DECLINED', collabId: c.id }, { title: 'Campaign update', body }),
    ).catch(() => {}),
  ));
  return { declined: pending.length };
}

module.exports = { listResponses, setSaved, declineRemaining };
