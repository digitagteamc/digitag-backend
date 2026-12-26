const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES, COMPANY_ROLES, isCompanyRole } = require('../../constants/roles');
const { userInclude, shapeUser, withRatings } = require('../follows/follow.service');
const { scorePersonForCampaign, scorePersonForViewer, dailyTiebreak } = require('./match.scoring');

// Smart Match: each user's best matches today.
//  - Creator / Freelancer: open campaigns that fit them, then people they could work with.
//  - Brand / Agency with live campaigns: the best people for those campaigns (to invite).
//  - Brand / Agency without one: the best people for their industry.
// Scoring lives in match.scoring.js; this file loads candidates and applies
// the exclusions (already applied / invited / in a collab, dismissed, blocked,
// own accounts, hidden from search).

const MIN_SCORE = 15;
const CAMPAIGN_POOL = 300;
const PEOPLE_POOL = 600;
// People rank a little below campaigns for Creators / Freelancers, whose main
// goal is finding paid work.
const PERSON_WEIGHT_FOR_TALENT = 0.85;

const campaignSelect = {
  id: true,
  title: true,
  description: true,
  category: true,
  budget: true,
  budgetMin: true,
  budgetMax: true,
  location: true,
  collaborationType: true,
  deliverables: true,
  imageUrl: true,
  imageUrls: true,
  targetRoles: true,
  expiresAt: true,
  createdAt: true,
  userId: true,
  user: { select: { id: true, role: true, brandProfile: { select: { name: true, profilePicture: true } } } },
};

const peopleSelect = {
  ...userInclude.select,
  accountId: true,
  creatorProfile: {
    select: { ...userInclude.select.creatorProfile.select, preferredCollabType: true, isAvailableForCollab: true },
  },
};

/** Loads shared data once; the daily alert job reuses one context for every user. */
function createContext(now = new Date()) {
  const memo = new Map();
  const once = (key, fn) => {
    if (!memo.has(key)) memo.set(key, fn());
    return memo.get(key);
  };
  const ctx = {
    now,
    categoryMap: () =>
      once('cats', async () => new Map((await prisma.category.findMany({ select: { id: true, name: true } })).map((c) => [c.id, c]))),
    campaignsFor: (role) =>
      once(`campaigns:${role}`, () =>
        prisma.post.findMany({
          where: {
            role: { in: COMPANY_ROLES },
            status: 'OPEN',
            isActive: true,
            isHidden: false,
            targetRoles: { has: role },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            user: { status: 'ACTIVE' },
          },
          orderBy: { createdAt: 'desc' },
          take: CAMPAIGN_POOL,
          select: campaignSelect,
        })),
    people: () =>
      once('people', async () => {
        const rows = await prisma.user.findMany({
          where: {
            role: { in: [ROLES.CREATOR, ROLES.FREELANCER] },
            status: 'ACTIVE',
            isDiscoverable: true,
            OR: [{ creatorProfile: { isNot: null } }, { freelancerProfile: { isNot: null } }],
          },
          orderBy: { createdAt: 'desc' },
          take: PEOPLE_POOL,
          select: peopleSelect,
        });
        const cats = await ctx.categoryMap();
        const shaped = rows.map((u) => ({
          ...shapeUser(u, cats),
          accountId: u.accountId,
          preferredCollabType: u.creatorProfile?.preferredCollabType || null,
          isAvailableForCollab: u.creatorProfile ? u.creatorProfile.isAvailableForCollab !== false : true,
        }));
        return withRatings(shaped);
      }),
  };
  return ctx;
}

/** The viewer's own matching inputs: role, categories, location, prices, industry. */
async function loadViewer(userId, ctx) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      accountId: true,
      status: true,
      creatorProfile: { select: { categories: true, location: true } },
      freelancerProfile: { select: { categories: true, location: true, skills: true } },
      brandProfile: { select: { industry: true, city: true } },
    },
  });
  if (!u || u.status !== 'ACTIVE') throw ApiError.notFound('User not found');
  const cats = await ctx.categoryMap();
  const p = u.creatorProfile || u.freelancerProfile;
  return {
    id: u.id,
    role: u.role,
    accountId: u.accountId,
    categoryNames: (p?.categories || []).map((id) => cats.get(id)?.name).filter(Boolean),
    skills: u.freelancerProfile?.skills || [],
    location: p?.location || u.brandProfile?.city || null,
    industry: u.brandProfile?.industry || null,
  };
}

/** Everyone the viewer must not be matched with. */
async function exclusionsFor(viewer) {
  const [blocks, dismissed, collabs, siblings] = await Promise.all([
    prisma.block.findMany({
      where: { OR: [{ blockerId: viewer.id }, { blockedId: viewer.id }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.matchDismissal.findMany({ where: { userId: viewer.id }, select: { kind: true, targetId: true } }),
    prisma.collaboration.findMany({
      where: { OR: [{ senderId: viewer.id }, { receiverId: viewer.id }], status: { in: ['PENDING', 'ACCEPTED'] } },
      select: { senderId: true, receiverId: true, postId: true },
    }),
    viewer.accountId
      ? prisma.user.findMany({ where: { accountId: viewer.accountId }, select: { id: true } })
      : Promise.resolve([]),
  ]);
  const people = new Set([viewer.id, ...siblings.map((s) => s.id)]);
  for (const b of blocks) people.add(b.blockerId === viewer.id ? b.blockedId : b.blockerId);
  const busyWith = new Set(collabs.map((c) => (c.senderId === viewer.id ? c.receiverId : c.senderId)));
  const appliedCampaigns = new Set(collabs.filter((c) => c.senderId === viewer.id && c.postId).map((c) => c.postId));
  const dismissedPeople = new Set(dismissed.filter((d) => d.kind === 'PERSON').map((d) => d.targetId));
  const dismissedCampaigns = new Set(dismissed.filter((d) => d.kind === 'CAMPAIGN').map((d) => d.targetId));
  return { people, busyWith, appliedCampaigns, dismissedPeople, dismissedCampaigns };
}

function campaignCard(c) {
  return {
    id: c.id,
    title: c.title || null,
    description: c.description,
    category: c.category || null,
    budget: c.budget || null,
    budgetMin: c.budgetMin ?? null,
    budgetMax: c.budgetMax ?? null,
    location: c.location || null,
    collaborationType: c.collaborationType,
    deliverables: c.deliverables || null,
    imageUrl: c.imageUrls?.[0] || c.imageUrl || null,
    expiresAt: c.expiresAt,
    createdAt: c.createdAt,
    owner: {
      id: c.user.id,
      role: c.user.role,
      name: c.user.brandProfile?.name || null,
      profilePicture: c.user.brandProfile?.profilePicture || null,
    },
  };
}

function personCard(p) {
  const { accountId, preferredCollabType, isAvailableForCollab, ...card } = p;
  return card;
}

/**
 * Best first. Strong matches (MIN_SCORE+) lead; when there are fewer than
 * `limit` of them (thin profiles, few campaigns), the best of the rest fill
 * in, so nobody sees an empty list while there is anything to show.
 */
function rank(items, viewerId, now, limit) {
  const sorted = [...items].sort((a, b) => b.score - a.score || dailyTiebreak(viewerId, a.id, now) - dailyTiebreak(viewerId, b.id, now));
  const strong = sorted.filter((it) => it.score >= MIN_SCORE);
  if (strong.length >= limit) return strong.slice(0, limit);
  return [...strong, ...sorted.filter((it) => it.score < MIN_SCORE && it.score > 0)].slice(0, limit);
}

/** Creator / Freelancer: campaigns that fit them, then people to work with. */
async function talentMatches(viewer, ex, ctx) {
  const [campaigns, people] = await Promise.all([ctx.campaignsFor(viewer.role), ctx.people()]);
  const me = (await ctx.people()).find((p) => p.id === viewer.id) || { ...viewer, instagram: null };
  const meForScoring = { ...me, role: viewer.role, categoryNames: viewer.categoryNames, skills: viewer.skills, location: viewer.location };

  const campaignItems = campaigns
    .filter((c) => !ex.appliedCampaigns.has(c.id) && !ex.dismissedCampaigns.has(c.id) && !ex.people.has(c.userId))
    .map((c) => {
      const s = scorePersonForCampaign(meForScoring, c, ctx.now);
      return { kind: 'CAMPAIGN', id: c.id, score: s.score, reasons: s.reasons, freshAt: c.createdAt, campaign: campaignCard(c) };
    });

  // Creators work with Freelancers and vice versa.
  const otherRole = viewer.role === ROLES.CREATOR ? ROLES.FREELANCER : ROLES.CREATOR;
  const personItems = people
    .filter((p) => p.role === otherRole && !ex.people.has(p.id) && !ex.busyWith.has(p.id) && !ex.dismissedPeople.has(p.id))
    .filter((p) => !viewer.accountId || p.accountId !== viewer.accountId)
    .map((p) => {
      const s = scorePersonForViewer(p, viewer, ctx.now);
      return {
        kind: 'PERSON',
        id: p.id,
        score: Math.round(s.score * PERSON_WEIGHT_FOR_TALENT),
        reasons: s.reasons,
        freshAt: p.createdAt,
        person: personCard(p),
        forCampaign: null,
      };
    });

  return [...campaignItems, ...personItems];
}

/** Brand / Agency: the best people for their live campaigns, else for their industry. */
async function companyMatches(viewer, ex, ctx) {
  const now = ctx.now;
  const myCampaigns = await prisma.post.findMany({
    where: {
      userId: viewer.id,
      status: 'OPEN',
      isActive: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: campaignSelect,
  });
  const people = (await ctx.people()).filter(
    (p) => !ex.people.has(p.id) && !ex.dismissedPeople.has(p.id) && (!viewer.accountId || p.accountId !== viewer.accountId),
  );

  if (myCampaigns.length === 0) {
    const items = people
      .filter((p) => !ex.busyWith.has(p.id))
      .map((p) => {
        const s = scorePersonForViewer(p, viewer, now);
        return { kind: 'PERSON', id: p.id, score: s.score, reasons: s.reasons, freshAt: p.createdAt, person: personCard(p), forCampaign: null };
      });
    return { items, hasCampaigns: false };
  }

  // Already invited to / applied for each campaign: don't suggest them for it.
  const ids = myCampaigns.map((c) => c.id);
  const [invites, applied] = await Promise.all([
    prisma.campaignInvite.findMany({ where: { postId: { in: ids } }, select: { postId: true, inviteeId: true } }),
    prisma.collaboration.findMany({ where: { postId: { in: ids } }, select: { postId: true, senderId: true } }),
  ]);
  const taken = new Set([...invites.map((i) => `${i.postId}:${i.inviteeId}`), ...applied.map((a) => `${a.postId}:${a.senderId}`)]);

  const items = [];
  for (const p of people) {
    let best = null;
    for (const c of myCampaigns) {
      if (!c.targetRoles.includes(p.role) || taken.has(`${c.id}:${p.id}`)) continue;
      const s = scorePersonForCampaign(p, c, now);
      if (!best || s.score > best.s.score) best = { s, c };
    }
    if (!best) continue;
    items.push({
      kind: 'PERSON',
      id: p.id,
      score: best.s.score,
      // "New" is about the campaign; for a person it reads oddly.
      reasons: best.s.reasons.filter((r) => r !== 'New'),
      freshAt: p.createdAt,
      person: personCard(p),
      forCampaign: { id: best.c.id, title: best.c.title || best.c.category || 'Your campaign' },
    });
  }
  return { items, hasCampaigns: true };
}

/** Today's matches for a user, best first. */
async function getMatches(userId, { limit = 5, ctx = createContext() } = {}) {
  const viewer = await loadViewer(userId, ctx);
  if (viewer.role === ROLES.ADMIN) return { items: [], hasCampaigns: false };
  const ex = await exclusionsFor(viewer);
  const company = isCompanyRole(viewer.role);
  const res = company ? await companyMatches(viewer, ex, ctx) : { items: await talentMatches(viewer, ex, ctx), hasCampaigns: null };
  return {
    items: rank(res.items, viewer.id, ctx.now, limit),
    // Brands / Agencies without a live campaign get a "post one for better matches" prompt.
    hasCampaigns: res.hasCampaigns,
  };
}

async function dismiss(userId, kind, targetId) {
  await prisma.matchDismissal.upsert({
    where: { userId_kind_targetId: { userId, kind, targetId } },
    create: { userId, kind, targetId },
    update: {},
  });
  return { dismissed: true };
}

module.exports = { getMatches, dismiss, createContext };
