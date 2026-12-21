const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { COMPANY_ROLES } = require('../constants/roles');
const { runExclusive, JOB_LOCKS } = require('./jobLock');

/*
 * Brand / Agency campaign housekeeping, every 15 minutes (one process at a time):
 *  1. Close campaigns whose "applications close on" deadline has passed.
 *  2. Close campaigns whose spots are all filled (accepted / shortlisted / completed).
 *  3. Remind the owner about responses left unanswered for 48h (at most every 48h).
 *  4. Remind invited people who haven't applied that the campaign closes within 24h.
 *  5. Campaigns closed 7+ days ago: decline anyone still waiting, and tell them.
 */

const HOUR = 60 * 60 * 1000;
const UNANSWERED_AFTER_MS = 48 * HOUR;
const STALE_AFTER_CLOSE_MS = 7 * 24 * HOUR;
const FILLED_STATUSES = ['ACCEPTED', 'COMPLETED'];
const openCampaign = { role: { in: COMPANY_ROLES }, status: 'OPEN', isActive: true };

const titleOf = (p) => p.title || (p.category ? `${p.category} campaign` : 'your campaign');

async function closeCampaign(post, reason) {
  await prisma.post.update({ where: { id: post.id }, data: { status: 'CLOSED', closedAt: new Date() } });
  const pending = await prisma.collaboration.count({ where: { postId: post.id, status: 'PENDING' } });
  const body = reason === 'deadline'
    ? `Applications for "${titleOf(post)}" have closed.${pending ? ` ${pending} response${pending === 1 ? '' : 's'} still waiting for you.` : ''}`
    : `All spots on "${titleOf(post)}" are filled, so it's closed to new applications.`;
  await push.sendToUser(post.userId, (t) =>
    push.notificationMessage(t, { type: 'CAMPAIGN_CLOSED', postId: post.id }, { title: 'Campaign closed', body }),
  ).catch(() => {});
}

async function closeExpired(now) {
  const expired = await prisma.post.findMany({
    where: { ...openCampaign, expiresAt: { lte: now } },
    select: { id: true, userId: true, title: true, category: true },
    take: 200,
  });
  for (const p of expired) await closeCampaign(p, 'deadline');
  return expired.length;
}

async function closeFilled() {
  const capped = await prisma.post.findMany({
    where: { ...openCampaign, creatorCountMax: { gt: 0 } },
    select: { id: true, userId: true, title: true, category: true, creatorCountMax: true },
    take: 500,
  });
  if (!capped.length) return 0;
  const counts = await prisma.collaboration.groupBy({
    by: ['postId'],
    where: { postId: { in: capped.map((p) => p.id) }, status: { in: FILLED_STATUSES } },
    _count: { _all: true },
  });
  const filled = new Map(counts.map((c) => [c.postId, c._count._all]));
  const full = capped.filter((p) => (filled.get(p.id) || 0) >= p.creatorCountMax);
  for (const p of full) await closeCampaign(p, 'filled');
  return full.length;
}

async function remindOwners(now) {
  const cutoff = new Date(now.getTime() - UNANSWERED_AFTER_MS);
  const waiting = await prisma.collaboration.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lte: cutoff },
      OR: [{ ownerRemindedAt: null }, { ownerRemindedAt: { lte: cutoff } }],
      receiver: { role: { in: COMPANY_ROLES }, status: 'ACTIVE' },
      post: { role: { in: COMPANY_ROLES }, isActive: true },
    },
    select: { id: true, receiverId: true, postId: true, post: { select: { title: true, category: true } } },
    take: 1000,
  });
  if (!waiting.length) return 0;
  // One reminder per owner, naming their busiest campaign.
  const byOwner = new Map();
  for (const c of waiting) {
    const o = byOwner.get(c.receiverId) || { ids: [], perPost: new Map() };
    o.ids.push(c.id);
    const k = c.postId;
    o.perPost.set(k, { n: (o.perPost.get(k)?.n || 0) + 1, post: c.post, postId: k });
    byOwner.set(c.receiverId, o);
  }
  for (const [ownerId, o] of byOwner) {
    const top = [...o.perPost.values()].sort((a, b) => b.n - a.n)[0];
    const total = o.ids.length;
    await push.sendToUser(ownerId, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_REQUEST', postId: top.postId },
        {
          title: `${total} response${total === 1 ? '' : 's'} waiting for you`,
          body: `People are waiting to hear back on "${titleOf(top.post)}". Shortlist or decline so they know where they stand.`,
        },
      ),
    ).catch(() => {});
    await prisma.collaboration.updateMany({ where: { id: { in: o.ids } }, data: { ownerRemindedAt: now } });
  }
  return byOwner.size;
}

async function remindInvitees(now) {
  const soon = new Date(now.getTime() + 24 * HOUR);
  const invites = await prisma.campaignInvite.findMany({
    where: { remindedAt: null, post: { ...openCampaign, expiresAt: { gt: now, lte: soon } } },
    select: { id: true, inviteeId: true, postId: true, post: { select: { title: true, category: true } } },
    take: 1000,
  });
  if (!invites.length) return 0;
  const applied = await prisma.collaboration.findMany({
    where: { OR: invites.map((i) => ({ senderId: i.inviteeId, postId: i.postId })) },
    select: { senderId: true, postId: true },
  });
  const done = new Set(applied.map((a) => `${a.senderId}:${a.postId}`));
  for (const i of invites) {
    if (!done.has(`${i.inviteeId}:${i.postId}`)) {
      await push.sendToUser(i.inviteeId, (t) =>
        push.notificationMessage(
          t,
          { type: 'CAMPAIGN_INVITE', postId: i.postId },
          { title: 'Closes tomorrow', body: `You were invited to "${titleOf(i.post)}". Applications close within 24 hours.` },
        ),
      ).catch(() => {});
    }
  }
  await prisma.campaignInvite.updateMany({ where: { id: { in: invites.map((i) => i.id) } }, data: { remindedAt: now } });
  return invites.length;
}

async function declineStale(now) {
  // Lazy: post.service pulls in a lot, and the job file is loaded at boot.
  const { declinePendingApplicants } = require('../modules/posts/post.service');
  const stale = await prisma.post.findMany({
    where: {
      role: { in: COMPANY_ROLES },
      status: 'CLOSED',
      isActive: true,
      closedAt: { lte: new Date(now.getTime() - STALE_AFTER_CLOSE_MS) },
      collaborations: { some: { status: 'PENDING' } },
    },
    select: { id: true, title: true },
    take: 200,
  });
  for (const p of stale) await declinePendingApplicants(p, 'stale');
  return stale.length;
}

async function runCampaignHousekeeping() {
  try {
    await runExclusive(
      JOB_LOCKS.CAMPAIGN_HOUSEKEEPING,
      async () => {
        const now = new Date();
        const expired = await closeExpired(now);
        const filled = await closeFilled();
        const owners = await remindOwners(now);
        const invitees = await remindInvitees(now);
        const stale = await declineStale(now);
        if (expired || filled || owners || invitees || stale) {
          logger.info('[Campaigns] housekeeping', { expired, filled, ownersReminded: owners, inviteesReminded: invitees, staleClosed: stale });
        }
      },
      { timeoutMs: 10 * 60 * 1000 },
    );
  } catch (err) {
    logger.error('[Campaigns] housekeeping failed', { err: err.message });
  }
}

const POLL_MS = 15 * 60 * 1000;

function scheduleCampaignHousekeeping() {
  setTimeout(runCampaignHousekeeping, 30 * 1000).unref();
  return setInterval(runCampaignHousekeeping, POLL_MS).unref();
}

module.exports = { scheduleCampaignHousekeeping, runCampaignHousekeeping };
