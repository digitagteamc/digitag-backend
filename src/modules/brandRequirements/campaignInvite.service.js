const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { isCompanyRole, COMPANY_ROLES } = require('../../constants/roles');
const { displayName } = require('../../utils/userHelpers');
const { assertNotBlocked } = require('../blocks/block.service');
const { assertApprovedBrand } = require('../brands/brandApproval');
const push = require('../../services/push/push.service');

/*
 * "Invite to campaign": a Brand / Agency, looking at a Creator's or Freelancer's
 * profile, invites them to apply to one of its live campaigns. It's an invitation
 * to apply, not a chat — so Agencies can invite too; the person still applies
 * the normal way and (for agencies) TeamC makes the intro after a shortlist.
 */

const DAILY_LIMIT = 50;

const liveCampaign = (userId) => ({
  userId,
  role: { in: COMPANY_ROLES },
  status: 'OPEN',
  isActive: true,
  OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
});

/** My live campaigns for the picker, each marked for this person: can invite / invited / applied / not open to their role. */
async function inviteOptions(user, inviteeId) {
  if (!isCompanyRole(user.role)) throw ApiError.forbidden('Only brands and agencies can invite');
  const invitee = await prisma.user.findUnique({ where: { id: inviteeId }, select: { id: true, role: true } });
  if (!invitee) throw ApiError.notFound('User not found');
  const posts = await prisma.post.findMany({
    where: liveCampaign(user.id),
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, category: true, budget: true, targetRoles: true, expiresAt: true, createdAt: true },
    take: 50,
  });
  const ids = posts.map((p) => p.id);
  const [invites, applied] = ids.length
    ? await Promise.all([
        prisma.campaignInvite.findMany({ where: { inviteeId, postId: { in: ids } }, select: { postId: true } }),
        prisma.collaboration.findMany({ where: { senderId: inviteeId, postId: { in: ids } }, select: { postId: true } }),
      ])
    : [[], []];
  const invited = new Set(invites.map((i) => i.postId));
  const appliedSet = new Set(applied.map((a) => a.postId));
  return posts.map((p) => ({
    id: p.id,
    title: p.title,
    category: p.category,
    budget: p.budget,
    applyBy: p.expiresAt,
    state: appliedSet.has(p.id) ? 'APPLIED'
      : invited.has(p.id) ? 'INVITED'
      : !p.targetRoles.includes(invitee.role) ? 'NOT_OPEN_TO_ROLE'
      : 'CAN_INVITE',
  }));
}

async function inviteToCampaign(user, postId, inviteeId) {
  if (!isCompanyRole(user.role)) throw ApiError.forbidden('Only brands and agencies can invite');
  await assertApprovedBrand(user.id);
  const post = await prisma.post.findFirst({ where: { id: postId, ...liveCampaign(user.id) } });
  if (!post) throw ApiError.notFound('This campaign is closed or not yours');
  if (inviteeId === user.id) throw ApiError.badRequest('You cannot invite yourself');

  const invitee = await prisma.user.findUnique({ where: { id: inviteeId }, select: { id: true, role: true, status: true } });
  if (!invitee || invitee.status !== 'ACTIVE') throw ApiError.notFound('User not found');
  if (!post.targetRoles.includes(invitee.role)) {
    throw ApiError.badRequest(`This campaign isn't open to ${invitee.role.toLowerCase()}s. Edit who can see it first.`);
  }
  await assertNotBlocked(user.id, inviteeId);

  const already = await prisma.collaboration.findFirst({ where: { senderId: inviteeId, postId }, select: { id: true } });
  if (already) throw ApiError.conflict('They have already applied to this campaign');

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const today = await prisma.campaignInvite.count({ where: { inviterId: user.id, createdAt: { gte: since } } });
  if (today >= DAILY_LIMIT) throw ApiError.tooMany('Daily invite limit reached. Try again tomorrow.');

  let invite;
  try {
    invite = await prisma.campaignInvite.create({ data: { postId, inviterId: user.id, inviteeId } });
  } catch (err) {
    if (err.code === 'P2002') throw ApiError.conflict('Already invited to this campaign');
    throw err;
  }

  const me = await prisma.user.findUnique({
    where: { id: user.id },
    select: { id: true, role: true, brandProfile: { select: { name: true } } },
  });
  const from = displayName(me) || 'A brand';
  const what = post.title || (post.category ? `${post.category} campaign` : 'a campaign');
  await push.sendToUser(inviteeId, (t) =>
    push.notificationMessage(
      t,
      { type: 'CAMPAIGN_INVITE', postId },
      { title: `${from} invited you to a campaign`, body: `${what}${post.budget ? ` · ${post.budget}` : ''}. Tap to see it and apply.` },
    ),
  ).catch(() => {});

  return { id: invite.id, postId, inviteeId, createdAt: invite.createdAt };
}

/** postIds (of the given ones) this user was invited to — for the "You're invited" badge. */
async function invitedPostIds(userId, postIds) {
  if (!postIds.length) return new Set();
  const rows = await prisma.campaignInvite.findMany({ where: { inviteeId: userId, postId: { in: postIds } }, select: { postId: true } });
  return new Set(rows.map((r) => r.postId));
}

module.exports = { inviteOptions, inviteToCampaign, invitedPostIds };
