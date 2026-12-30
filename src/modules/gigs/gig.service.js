const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES } = require('../../constants/roles');
const logger = require('../../utils/logger');
const push = require('../../services/push/push.service');
const { scoreGigForFreelancer } = require('./gig.scoring');
const { MAX_DAYS_AHEAD } = require('./gig.validation');

// Open gigs show in the feed, so any gig change drops the cached feeds (lazy:
// feed.service pulls in post.service).
const invalidateFeeds = () => require('../feeds/feed.service').invalidateAllFeeds().catch(() => {});

// Gigs: a Creator hires a Freelancer for one task (edit a reel, design a
// thumbnail...) at a fixed price and deadline. A gig is a Post with
// kind = 'GIG'; freelancers apply with the regular collaboration request
// (POST /collaborations with postId + quoteAmount + message), and the
// creator hires from the applicants, which opens the chat and the collab
// tracker. Hiring someone marks the gig filled (COMPLETED).

const DAY = 24 * 60 * 60 * 1000;
const ALERT_LIMIT = 100;

const personSelect = {
  id: true,
  role: true,
  creatorProfile: { select: { name: true, profilePicture: true, location: true } },
  freelancerProfile: { select: { name: true, profilePicture: true, location: true, skills: true } },
  instagramVerifications: { where: { status: 'VERIFIED' }, select: { followers: true }, take: 1 },
};

function shapePerson(u) {
  if (!u) return null;
  const p = u.creatorProfile || u.freelancerProfile || {};
  return {
    id: u.id,
    role: u.role,
    name: p.name || 'DigiTag member',
    profilePicture: p.profilePicture || null,
    location: p.location || null,
    skills: u.freelancerProfile?.skills || [],
    instagramVerified: Boolean(u.instagramVerifications?.length),
    instagramFollowers: u.instagramVerifications?.[0]?.followers ?? null,
  };
}

function startOfToday(now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Gig as the app shows it. `extra` carries per-viewer fields. */
function shapeGig(g, extra = {}) {
  const now = new Date();
  return {
    id: g.id,
    title: g.title,
    description: g.description,
    skill: g.gigSkill,
    budget: g.budgetMin,
    deadline: g.deadline,
    location: g.location,
    remoteOk: g.remoteOk,
    status: g.status,
    deadlinePassed: Boolean(g.deadline && g.deadline < startOfToday(now)),
    createdAt: g.createdAt,
    owner: shapePerson(g.user),
    applicantCount: g._count?.collaborations ?? 0,
    ...extra,
  };
}

const gigInclude = {
  user: { select: personSelect },
  _count: { select: { collaborations: true } },
};

async function createGig(user, body) {
  if (user.role !== ROLES.CREATOR) throw ApiError.forbidden('Only creators can post gigs');
  const deadline = new Date(body.deadline);
  deadline.setHours(23, 59, 59, 999);
  const now = new Date();
  if (deadline < startOfToday(now)) throw ApiError.badRequest('Pick a deadline from today onwards');
  if (deadline.getTime() - now.getTime() > (MAX_DAYS_AHEAD + 1) * DAY) {
    throw ApiError.badRequest(`Pick a deadline within ${MAX_DAYS_AHEAD} days`);
  }
  const gig = await prisma.post.create({
    data: {
      kind: 'GIG',
      userId: user.id,
      role: ROLES.CREATOR,
      title: body.title,
      description: body.description,
      gigSkill: body.skill,
      category: body.skill,
      budget: `₹${body.budget}`,
      budgetMin: body.budget,
      budgetMax: body.budget,
      collaborationType: 'PAID',
      deadline,
      expiresAt: deadline,
      location: body.location || null,
      remoteOk: body.remoteOk !== false,
    },
    include: gigInclude,
  });
  await invalidateFeeds();
  // Tell matching freelancers, without making the creator wait.
  setImmediate(() => alertFreelancers(gig).catch((err) => logger.warn('[Gigs] alert failed', { err: err.message })));
  return shapeGig(gig, { isMine: true });
}

/** Profiles on the same phone share an accountId; they can't hire each other. */
async function otherAccountsOnly(userId) {
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { accountId: true } });
  return me?.accountId ? { OR: [{ accountId: null }, { accountId: { not: me.accountId } }] } : {};
}

/** Active freelancers whose skills fit the gig, best first (same city and pay break ties). */
async function matchingFreelancers(gig, take = ALERT_LIMIT) {
  // Not the poster's own Freelancer profile (same phone): it got "New gig" for its own post.
  const notMine = await otherAccountsOnly(gig.userId);
  const [pool, allCats, blocks] = await Promise.all([
    prisma.user.findMany({
      where: { role: ROLES.FREELANCER, status: 'ACTIVE', id: { not: gig.userId }, freelancerProfile: { isNot: null }, ...notMine },
      select: { id: true, freelancerProfile: { select: { skills: true, categories: true, location: true, hourlyRate: true, availability: true } } },
      take: 2000,
    }),
    categoryMapAll(),
    prisma.block.findMany({ where: { OR: [{ blockerId: gig.userId }, { blockedId: gig.userId }] }, select: { blockerId: true, blockedId: true } }),
  ]);
  const blocked = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  return pool
    .filter((u) => !blocked.has(u.id) && u.freelancerProfile.availability !== 'NOT_AVAILABLE')
    .map((u) => {
      const f = u.freelancerProfile;
      const fit = scoreGigForFreelancer(gig, {
        skills: f.skills,
        categoryNames: (f.categories || []).map((id) => allCats.get(id)?.name).filter(Boolean),
        location: f.location,
        hourlyRate: f.hourlyRate,
      });
      return { id: u.id, ...fit };
    })
    .filter((m) => m.reasons.includes('Matches your skills'))
    .sort((a, b) => b.score - a.score)
    .slice(0, take);
}

let categoryCache = null;
async function categoryMapAll() {
  if (categoryCache && Date.now() - categoryCache.at < 10 * 60 * 1000) return categoryCache.map;
  const rows = await prisma.category.findMany({ select: { id: true, name: true } });
  categoryCache = { at: Date.now(), map: new Map(rows.map((c) => [c.id, c])) };
  return categoryCache.map;
}

async function alertFreelancers(gig) {
  const people = await matchingFreelancers(gig);
  const owner = shapePerson(gig.user);
  const body = `${owner?.name || 'A creator'} needs ${gig.gigSkill.toLowerCase()} · ₹${gig.budgetMin.toLocaleString('en-IN')}. Tap to apply.`;
  for (const p of people) {
    await push.sendToUser(p.id, (t) =>
      push.notificationMessage(t, { type: 'NEW_GIG', postId: gig.id }, { title: `New gig: ${gig.title}`, body }),
    ).catch(() => {});
  }
  logger.info('[Gigs] alert sent', { gigId: gig.id, freelancers: people.length });
  return people.length;
}

/** Open gigs for a freelancer: best fit first, then newest. Others see newest first. */
async function listGigs(user, { skill, page = 1, limit = 20 } = {}) {
  const now = new Date();
  const [blocks, mine, notMine] = await Promise.all([
    prisma.block.findMany({ where: { OR: [{ blockerId: user.id }, { blockedId: user.id }] }, select: { blockerId: true, blockedId: true } }),
    prisma.collaboration.findMany({
      where: { senderId: user.id, post: { kind: 'GIG' } },
      select: { postId: true, status: true },
    }),
    // Gigs from the viewer's other profiles: applying fails with "This is your own profile".
    otherAccountsOnly(user.id),
  ]);
  const blocked = [...new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]))].filter((id) => id !== user.id);
  const where = {
    kind: 'GIG',
    status: 'OPEN',
    isActive: true,
    isHidden: false,
    userId: { notIn: [user.id, ...blocked] },
    user: { status: 'ACTIVE', ...notMine },
    OR: [{ deadline: null }, { deadline: { gte: startOfToday(now) } }],
    ...(skill ? { gigSkill: skill } : {}),
  };
  const gigs = await prisma.post.findMany({ where, orderBy: { createdAt: 'desc' }, take: 300, include: gigInclude });

  let viewer = null;
  if (user.role === ROLES.FREELANCER) {
    const f = await prisma.freelancerProfile.findUnique({ where: { userId: user.id }, select: { skills: true, categories: true, location: true, hourlyRate: true } });
    if (f) {
      const cats = await categoryMapAll();
      viewer = { ...f, categoryNames: (f.categories || []).map((id) => cats.get(id)?.name).filter(Boolean) };
    }
  }
  const applied = new Map(mine.map((c) => [c.postId, c.status]));
  const scored = gigs.map((g) => {
    const fit = viewer ? scoreGigForFreelancer(g, viewer) : { score: 0, reasons: [] };
    return { g, fit };
  });
  if (viewer) scored.sort((a, b) => b.fit.score - a.fit.score || b.g.createdAt - a.g.createdAt);
  const start = (page - 1) * limit;
  const items = scored.slice(start, start + limit).map(({ g, fit }) =>
    shapeGig(g, { reasons: fit.reasons, myApplication: applied.get(g.id) || null, isMine: false }));
  return { items, meta: { page, limit, total: scored.length, hasMore: start + limit < scored.length } };
}

/** The creator's own gigs, newest first, with applicant counts by status. */
async function listMyGigs(user) {
  const gigs = await prisma.post.findMany({
    where: { userId: user.id, kind: 'GIG', isActive: true },
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: gigInclude,
  });
  const counts = await prisma.collaboration.groupBy({
    by: ['postId', 'status'],
    where: { postId: { in: gigs.map((g) => g.id) } },
    _count: { _all: true },
  });
  const byGig = new Map();
  for (const c of counts) {
    const m = byGig.get(c.postId) || {};
    m[c.status] = c._count._all;
    byGig.set(c.postId, m);
  }
  return gigs.map((g) => {
    const m = byGig.get(g.id) || {};
    return shapeGig(g, { isMine: true, pendingCount: m.PENDING || 0, hired: (m.ACCEPTED || 0) + (m.COMPLETED || 0) });
  });
}

/** One gig. The owner also gets the applicants; a freelancer gets their own application. */
async function getGig(user, id) {
  const g = await prisma.post.findUnique({ where: { id }, include: gigInclude });
  if (!g || g.kind !== 'GIG' || !g.isActive || (g.isHidden && g.userId !== user.id)) throw ApiError.notFound('Gig not found');
  const isMine = g.userId === user.id;
  if (!isMine && g.status === 'CLOSED') throw ApiError.notFound('Gig not found');
  if (!isMine) {
    const blocked = await prisma.block.findFirst({
      where: { OR: [{ blockerId: user.id, blockedId: g.userId }, { blockerId: g.userId, blockedId: user.id }] },
      select: { id: true },
    });
    if (blocked) throw ApiError.notFound('Gig not found');
    const mine = await prisma.collaboration.findFirst({
      where: { postId: id, senderId: user.id },
      select: { id: true, status: true, quoteAmount: true, message: true },
    });
    return shapeGig(g, { isMine, myApplication: mine?.status || null, myApplicationDetail: mine || null });
  }
  const applications = await prisma.collaboration.findMany({
    // Pending applications from deleted accounts can't be hired; hide them.
    where: { postId: id, NOT: { status: 'PENDING', sender: { status: 'DELETED' } } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, status: true, quoteAmount: true, message: true, sampleLinks: true, createdAt: true,
      sender: { select: personSelect },
    },
  });
  return shapeGig(g, {
    isMine,
    applicants: applications.map((a) => ({
      collabId: a.id,
      status: a.status,
      quoteAmount: a.quoteAmount,
      message: a.message,
      sampleLinks: a.sampleLinks,
      createdAt: a.createdAt,
      person: shapePerson(a.sender),
    })),
  });
}

/** Owner closes (stops taking applications) or reopens a gig. */
async function setGigStatus(user, id, status) {
  const g = await prisma.post.findUnique({ where: { id }, select: { id: true, userId: true, kind: true, isActive: true } });
  if (!g || g.kind !== 'GIG' || !g.isActive || g.userId !== user.id) throw ApiError.notFound('Gig not found');
  await prisma.post.update({ where: { id }, data: { status, closedAt: status === 'CLOSED' ? new Date() : null } });
  await invalidateFeeds();
  return getGig(user, id);
}

module.exports = { createGig, listGigs, listMyGigs, getGig, setGigStatus, matchingFreelancers, alertFreelancers, shapeGig };
