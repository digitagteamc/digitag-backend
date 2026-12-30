const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { COLLAB_TARGET_ROLES, ROLES, isCompanyRole } = require('../../constants/roles');
const { displayName } = require('../../utils/userHelpers');
const { assertApprovedBrand } = require('../brands/brandApproval');
const { agencyContactError } = require('../brands/agencyContact');
const agencyIntros = require('../brands/agencyIntro.service');
const { myReviewsFor } = require('../reviews/review.service');
const push = require('../../services/push/push.service');
const { assertNotBlocked } = require('../blocks/block.service');
const { buildPaginationMeta } = require('../../utils/pagination');
const { instagramShortcode } = require('../instagram/instagramStats');

const userInclude = {
  select: {
    id: true,
    role: true,
    // No mobileNumber / fcmToken: these objects go to the other party verbatim.
    isPremium: true,
    creatorProfile: { select: { name: true, profilePicture: true, location: true } },
    freelancerProfile: { select: { name: true, profilePicture: true, location: true } },
    brandProfile: { select: { name: true, profilePicture: true, city: true } },
  },
};

const postInclude = {
  select: {
    id: true,
    title: true,
    description: true,
    collaborationType: true,
    imageUrl: true,
    location: true,
    role: true,
    kind: true,
    createdAt: true,
  },
};

// Two-user pair is always stored with the lexicographically smaller id in A.
function orderedPair(userIdA, userIdB) {
  return userIdA < userIdB
    ? { participantAId: userIdA, participantBId: userIdB }
    : { participantAId: userIdB, participantBId: userIdA };
}

// Premium perk: free accounts get a limited number of outgoing collaboration
// requests per calendar month (resets on the 1st); Premium is unlimited.
const FREE_COLLAB_REQUESTS_PER_MONTH = 10;

function startOfCurrentMonth() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** The delivered Instagram post's public numbers (jobs/collabResults.js), or null when not tracked. */
function shapeResults(collab) {
  if (!collab.resultStatus) return null;
  return {
    status: collab.resultStatus,
    views: collab.resultViews ?? null,
    likes: collab.resultLikes ?? null,
    comments: collab.resultComments ?? null,
    history: Array.isArray(collab.resultHistory) ? collab.resultHistory : [],
    checkedAt: collab.resultCheckedAt ?? null,
  };
}

function shapeCollab(collab) {
  if (!collab) return collab;
  return {
    id: collab.id,
    senderId: collab.senderId,
    receiverId: collab.receiverId,
    postId: collab.postId,
    requirementId: isCompanyRole(collab.post?.role) ? collab.postId : null,
    message: collab.message,
    quoteAmount: collab.quoteAmount ?? null,
    sampleLinks: collab.sampleLinks || [],
    responseNote: collab.responseNote ?? null,
    contentSubmittedAt: collab.contentSubmittedAt ?? null,
    contentLink: collab.contentLink ?? null,
    results: shapeResults(collab),
    status: collab.status,
    respondedAt: collab.respondedAt,
    createdAt: collab.createdAt,
    updatedAt: collab.updatedAt,
    sender: collab.sender,
    receiver: collab.receiver,
    post: collab.post,
  };
}

/** Free-tier monthly collab-request quota. Returns limit: null for Premium
 *  (unlimited) so the mobile app can render "Unlimited" instead of a count. */
async function getCollabRequestQuota(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isPremium: true } });
  if (user?.isPremium) return { used: 0, limit: null, remaining: null };
  const used = await prisma.collaboration.count({
    where: { senderId: userId, createdAt: { gte: startOfCurrentMonth() } },
  });
  return { used, limit: FREE_COLLAB_REQUESTS_PER_MONTH, remaining: Math.max(FREE_COLLAB_REQUESTS_PER_MONTH - used, 0) };
}

async function createCollaboration(
  senderId,
  { receiverId, postId = null, requirementId = null, message = null, quoteAmount = null, sampleLinks = [] },
  senderRole,
) {
  postId = postId || requirementId;
  if (senderId === receiverId) {
    throw ApiError.badRequest('You cannot send a collaboration request to yourself');
  }
  // Agencies reach people only through the TeamC team, never by request.
  if (senderRole === ROLES.AGENCY) throw agencyContactError();
  await assertNotBlocked(senderId, receiverId);
  if (isCompanyRole(senderRole)) await assertApprovedBrand(senderId);

  const quota = await getCollabRequestQuota(senderId);
  if (quota.limit !== null && quota.used >= quota.limit) {
    throw ApiError.forbidden(
      `You've reached your monthly limit of ${FREE_COLLAB_REQUESTS_PER_MONTH} collaboration requests. Upgrade to Premium for unlimited requests.`,
    );
  }

  const receiver = await prisma.user.findUnique({ where: { id: receiverId } });
  if (!receiver) throw ApiError.notFound('Recipient user not found');
  // One phone number can hold a Creator and a Freelancer profile (same account):
  // those are the same person, so they can't collaborate or hire each other.
  if (receiver.accountId) {
    const sender = await prisma.user.findUnique({ where: { id: senderId }, select: { accountId: true } });
    if (sender?.accountId && sender.accountId === receiver.accountId) {
      throw ApiError.badRequest('This is your own profile. Switch to another account to collaborate with it.');
    }
  }

  const allowedReceiverRoles = COLLAB_TARGET_ROLES[senderRole] || [];
  if (!allowedReceiverRoles.includes(receiver.role)) {
    throw ApiError.forbidden('You can only collaborate with users of a different role');
  }
  // Brands and Agencies are reached only through the "Collab" / "Interested"
  // button on one of their campaign posts — never a blind profile-level request.
  if (isCompanyRole(receiver.role) && !postId) {
    throw ApiError.badRequest(receiver.role === ROLES.AGENCY
      ? 'Pick one of the agency\'s campaigns to respond to'
      : 'Pick one of the brand\'s posts to collaborate on');
  }

  if (postId) {
    const post = await prisma.post.findUnique({ where: { id: postId } });
    if (!post || !post.isActive) throw ApiError.notFound('Post not found');
    if (post.userId !== receiverId) {
      throw ApiError.badRequest('Post does not belong to the specified recipient');
    }
    // Owner-driven lifecycle: once marked COMPLETED (or CLOSED), the post
    // stops accepting new requests from anyone, not just whoever already
    // collaborated on it.
    if (post.status === 'COMPLETED') throw ApiError.conflict('This collaboration opportunity has already been filled');
    if (post.status === 'CLOSED') {
      if (isCompanyRole(post.role)) throw ApiError.conflict('Applications for this campaign have closed');
      throw ApiError.notFound('Post not found');
    }
    if (isCompanyRole(post.role) && !post.targetRoles.includes(senderRole)) {
      throw ApiError.forbidden('This requirement is not open to your role');
    }
    // Campaigns: the housekeeping job closes these every 15 min — don't let
    // anyone slip in between the deadline / last spot and that run.
    if (isCompanyRole(post.role)) {
      if (post.expiresAt && post.expiresAt <= new Date()) {
        throw ApiError.conflict('Applications for this campaign have closed');
      }
      if (post.creatorCountMax > 0) {
        const filled = await prisma.collaboration.count({ where: { postId, status: { in: ['ACCEPTED', 'COMPLETED'] } } });
        if (filled >= post.creatorCountMax) throw ApiError.conflict('All spots on this campaign are filled');
      }
    }
  }

  // Prevent duplicate PENDING requests for the same (sender, receiver, post).
  // Prisma findUnique can't take null on a composite unique field, so use findFirst.
  const existing = await prisma.collaboration.findFirst({
    where: { senderId, receiverId, postId: postId || null },
  });
  if (existing && existing.status === 'PENDING') {
    throw ApiError.conflict('A pending request already exists for this recipient');
  }
  if (existing && existing.status === 'ACCEPTED') {
    throw ApiError.conflict('You already have an active collaboration with this user');
  }

  const application = {
    message: message || null,
    quoteAmount: quoteAmount ?? null,
    sampleLinks: Array.isArray(sampleLinks) ? sampleLinks : [],
  };
  let collab;
  if (existing) {
    // Re-applying after a cancel/decline. The status guard in the WHERE makes
    // this atomic: if a concurrent submit already flipped it to PENDING, no
    // row matches and we report the duplicate instead of double-notifying.
    const { count } = await prisma.collaboration.updateMany({
      where: { id: existing.id, status: { notIn: ['PENDING', 'ACCEPTED'] } },
      data: { ...application, status: 'PENDING', respondedAt: null },
    });
    if (!count) throw ApiError.conflict('A pending request already exists for this recipient');
    collab = await prisma.collaboration.findUnique({
      where: { id: existing.id },
      include: { sender: userInclude, receiver: userInclude, post: postInclude },
    });
  } else {
    try {
      collab = await prisma.collaboration.create({
        data: { senderId, receiverId, postId: postId || null, ...application },
        include: { sender: userInclude, receiver: userInclude, post: postInclude },
      });
    } catch (err) {
      // Double-tap / retry raced past the findFirst above: the unique
      // (senderId, receiverId, postId) index caught it.
      if (err?.code === 'P2002') throw ApiError.conflict('A pending request already exists for this recipient');
      throw err;
    }
  }

  const senderName = displayName(collab.sender);
  // Campaign responses: the first one on each campaign is pushed right away;
  // the rest go into the owner's 10 AM daily digest (jobs/campaignDigest.js).
  if (isCompanyRole(receiver.role) && collab.postId) {
    const earlier = await prisma.collaboration.count({ where: { postId: collab.postId, id: { not: collab.id } } });
    if (earlier > 0) return shapeCollab(collab);
    await prisma.collaboration.update({ where: { id: collab.id }, data: { ownerDigestedAt: new Date() } });
  }
  // A freelancer applying to a creator's gig: open the gig's applicants.
  if (collab.post?.kind === 'GIG') {
    const quote = collab.quoteAmount ? ` · quote ₹${collab.quoteAmount.toLocaleString('en-IN')}` : '';
    await push.sendToUser(receiverId, (t) =>
      push.notificationMessage(
        t,
        { type: 'GIG_APPLICATION', collabId: collab.id, postId: collab.postId },
        { title: 'New gig application', body: `${senderName} applied to "${collab.post.title || 'your gig'}"${quote}` },
      ),
    );
    return shapeCollab(collab);
  }
  await push.sendToUser(receiverId, (t) =>
    push.notificationMessage(
      t,
      // postId lets a Brand / Agency tap straight into that campaign's responses.
      { type: 'COLLAB_REQUEST', collabId: collab.id, ...(collab.postId ? { postId: collab.postId } : {}) },
      isCompanyRole(receiver.role)
        ? { title: 'New response to your campaign', body: `${senderName} is interested in your campaign` }
        : { title: 'New Collaboration Request', body: `${senderName} wants to collaborate with you` },
    ),
  );

  return shapeCollab(collab);
}

async function listCollaborations(userId, { direction = 'incoming', status, requirementId } = {}, paging = null) {
  const where = {};
  if (direction === 'incoming') where.receiverId = userId;
  else if (direction === 'outgoing') where.senderId = userId;
  else where.OR = [{ receiverId: userId }, { senderId: userId }];

  if (status) {
    const statuses = String(status).split(',');
    where.status = statuses.length > 1 ? { in: statuses } : statuses[0];
  }
  // "View Responses" on one brand requirement (a requirement is a brand post).
  if (requirementId) where.postId = requirementId;

  const [items, total] = await Promise.all([
    prisma.collaboration.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { sender: userInclude, receiver: userInclude, post: postInclude },
      ...(paging ? { skip: paging.skip, take: paging.take } : {}),
    }),
    paging ? prisma.collaboration.count({ where }) : null,
  ]);
  // My rating on completed ones, so My Collabs can show "Rate" or "You rated ★4".
  const reviews = await myReviewsFor(userId, items.filter((c) => c.status === 'COMPLETED').map((c) => c.id));
  const shaped = items.map((c) => ({ ...shapeCollab(c), myReview: reviews.get(c.id) || null }));
  if (!paging) return shaped;
  return { items: shaped, meta: buildPaginationMeta({ total, page: paging.page, limit: paging.limit }) };
}

/**
 * Who does the work and who signs it off. In a Brand/Agency collab the company
 * marks it complete; between a Creator and a Freelancer the Creator does. The
 * other side is the one who delivers (marks content sent). Null if neither rule fits.
 */
function trackerSides(parties) {
  const company = parties.find((p) => isCompanyRole(p.role));
  const completer = company || parties.find((p) => p.role === ROLES.CREATOR);
  if (!completer) return null;
  const doer = parties.find((p) => p.id !== completer.id);
  return doer ? { completerId: completer.id, doerId: doer.id } : null;
}

function resultsReset(link) {
  return {
    resultStatus: instagramShortcode(link) ? 'TRACKING' : null,
    contentMediaId: null,
    resultViews: null,
    resultLikes: null,
    resultComments: null,
    resultHistory: [],
    resultCheckedAt: null,
    resultNotifiedAt: null,
  };
}

async function respondToCollaboration(userId, collabId, action, { note = null, contentLink = null } = {}) {
  const collab = await prisma.collaboration.findUnique({ where: { id: collabId } });
  if (!collab) throw ApiError.notFound('Collaboration request not found');

  // COMPLETE action: only the hiring party can mark work as done — the Brand
  // in a brand collaboration, otherwise the Creator.
  // SUBMIT_CONTENT: the delivering side says the work is sent (optionally with
  // a link); the other side is nudged to review and mark it complete.
  if (action === 'SUBMIT_CONTENT') {
    const isParty = collab.senderId === userId || collab.receiverId === userId;
    if (!isParty) throw ApiError.forbidden('You are not part of this collaboration');
    if (collab.status !== 'ACCEPTED') throw ApiError.badRequest('Only active collaborations can be updated');
    const parties = await prisma.user.findMany({
      where: { id: { in: [collab.senderId, collab.receiverId] } },
      select: { id: true, role: true },
    });
    const sides = trackerSides(parties);
    if (sides && sides.doerId !== userId) {
      throw ApiError.forbidden('Only the person doing the work can mark content as sent');
    }
    const updated = await prisma.collaboration.update({
      where: { id: collabId },
      data: {
        contentSubmittedAt: new Date(),
        contentLink: contentLink?.trim() || null,
        completeRemindedAt: null,
        // An Instagram link starts results tracking; a new link starts it over.
        ...resultsReset(contentLink),
      },
      include: { sender: userInclude, receiver: userInclude, post: postInclude },
    });
    const iAmSender = updated.senderId === userId;
    const otherPartyId = iAmSender ? updated.receiverId : updated.senderId;
    const senderName = displayName(iAmSender ? updated.sender : updated.receiver);
    await push.sendToUser(otherPartyId, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_CONTENT_SENT', collabId: updated.id },
        { title: 'Content sent', body: `${senderName} sent their work. Check it and mark the collab complete in My Collabs.` },
      ),
    );
    return shapeCollab(updated);
  }

  if (action === 'COMPLETE') {
    const isParty = collab.senderId === userId || collab.receiverId === userId;
    if (!isParty) throw ApiError.forbidden('You are not part of this collaboration');
    if (collab.status !== 'ACCEPTED') {
      throw ApiError.badRequest('Only accepted collaborations can be marked complete');
    }
    const parties = await prisma.user.findMany({
      where: { id: { in: [collab.senderId, collab.receiverId] } },
      select: { id: true, role: true },
    });
    const hasBrand = parties.some((p) => isCompanyRole(p.role));
    const callerRole = parties.find((p) => p.id === userId)?.role;
    if (hasBrand && !isCompanyRole(callerRole)) {
      throw ApiError.forbidden('Only the Brand or Agency can mark this collaboration as complete');
    }
    if (!hasBrand && callerRole !== ROLES.CREATOR) {
      throw ApiError.forbidden('Only a Creator can mark collaboration as complete');
    }

    const updated = await prisma.collaboration.update({
      where: { id: collabId },
      data: { status: 'COMPLETED', respondedAt: new Date() },
      include: { sender: userInclude, receiver: userInclude, post: postInclude },
    });

    // Tell the other party their work was marked done — same pattern as the
    // accept/decline notifications, and persists to the Notifications tab.
    const iAmSender = updated.senderId === userId;
    const otherPartyId = iAmSender ? updated.receiverId : updated.senderId;
    const completer = iAmSender ? updated.sender : updated.receiver;
    const completerName = displayName(completer);
    await push.sendToUser(otherPartyId, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_COMPLETED', collabId: updated.id },
        { title: 'Collaboration Completed', body: `${completerName} marked your collaboration as complete` },
      ),
    );
    // Lazy require: post.service is heavy and this path is rare.
    require('../posts/post.service').releaseDeletedCampaignImages(updated.postId).catch(() => {});

    return shapeCollab(updated);
  }

  if (collab.receiverId !== userId) throw ApiError.forbidden('Only the recipient can respond');
  // An Agency "accepting" a response shortlists that person: no chat is opened
  // (agencies talk to people only through TeamC), so skip the conversation.
  let responderIsAgency = false;
  if (action === 'ACCEPT') {
    const me = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (isCompanyRole(me?.role)) await assertApprovedBrand(userId);
    responderIsAgency = me?.role === ROLES.AGENCY;
    const sender = await prisma.user.findUnique({ where: { id: collab.senderId }, select: { status: true } });
    if (sender?.status === 'DELETED') throw ApiError.badRequest('This person deleted their account');
  }
  if (collab.status !== 'PENDING') {
    throw ApiError.badRequest(`Request is already ${collab.status.toLowerCase()}`);
  }

  const nextStatus = action === 'ACCEPT' ? 'ACCEPTED' : action === 'DECLINE' ? 'DECLINED' : null;
  if (!nextStatus) throw ApiError.badRequest('Invalid action');

  const updated = await prisma.$transaction(async (tx) => {
    const updatedCollab = await tx.collaboration.update({
      where: { id: collabId },
      data: {
        status: nextStatus,
        respondedAt: new Date(),
        ...(nextStatus === 'DECLINED' && note?.trim() ? { responseNote: note.trim() } : {}),
      },
      include: { sender: userInclude, receiver: userInclude, post: postInclude },
    });

    if (nextStatus === 'ACCEPTED' && !responderIsAgency) {
      const pair = orderedPair(collab.senderId, collab.receiverId);
      const existingConv = await tx.conversation.findUnique({
        where: {
          participantAId_participantBId: pair,
        },
      });

      if (existingConv) {
        // Always re-point at the newly accepted collab: a conversation left
        // linked to an old COMPLETED collab would stay locked forever even
        // though the pair just started a fresh collaboration.
        if (existingConv.collaborationId !== collabId) {
          await tx.conversation.update({
            where: { id: existingConv.id },
            data: { collaborationId: collabId },
          });
        }
      } else {
        await tx.conversation.create({
          data: { ...pair, collaborationId: collabId },
        });
      }
    }

    return updatedCollab;
  });

  // Shortlist → TeamC's intro queue + alert (fire-and-forget; never fails the shortlist).
  if (nextStatus === 'ACCEPTED' && responderIsAgency) agencyIntros.recordShortlist(updated.id);
  // A gig hires one freelancer: once someone is hired it stops taking applications.
  if (nextStatus === 'ACCEPTED' && updated.postId) {
    const filled = await prisma.post.updateMany({ where: { id: updated.postId, kind: 'GIG', status: 'OPEN' }, data: { status: 'COMPLETED' } });
    // The gig leaves the feed: drop cached feeds.
    if (filled.count) await require('../feeds/feed.service').invalidateAllFeeds().catch(() => {});
  }

  const responderName = displayName(updated.receiver);
  const notifBody = nextStatus === 'ACCEPTED'
    ? responderIsAgency
      ? `${responderName} shortlisted you. The TeamC team will contact you with the next steps.`
      : `${responderName} accepted your collaboration request`
    : `${responderName} declined your collaboration request${note?.trim() ? `: "${note.trim()}"` : ''}`;
  await push.sendToUser(updated.senderId, (t) =>
    push.notificationMessage(
      t,
      { type: nextStatus === 'ACCEPTED' ? 'COLLAB_ACCEPTED' : 'COLLAB_DECLINED', collabId: updated.id },
      { title: nextStatus === 'ACCEPTED' ? (responderIsAgency ? 'You were shortlisted!' : 'Collaboration Accepted!') : 'Collaboration Declined', body: notifBody },
    ),
  );

  return shapeCollab(updated);
}

async function cancelCollaboration(userId, collabId) {
  const collab = await prisma.collaboration.findUnique({ where: { id: collabId } });
  if (!collab) throw ApiError.notFound('Collaboration request not found');
  if (collab.senderId !== userId) throw ApiError.forbidden('Only the sender can cancel');
  if (collab.status !== 'PENDING') {
    throw ApiError.badRequest('Only pending requests can be cancelled');
  }
  const updated = await prisma.collaboration.update({
    where: { id: collabId },
    data: { status: 'CANCELLED', respondedAt: new Date() },
  });
  return shapeCollab(updated);
}

/**
 * Collab between me and another user (either direction). Used by the profile
 * screen to pick the right CollabAction state — most-recent collab overall
 * when no postId is given (a profile isn't tied to one specific post).
 *
 * When postId IS given (post-detail screen), scope strictly to that post:
 * a freelancer with 3 posts must show each post's own collaboration status
 * independently, not whichever collab with that user happens to be newest.
 */
async function getCollaborationWith(userId, otherUserId, postId = null) {
  if (userId === otherUserId) return null;
  const pairOr = [
    { senderId: userId, receiverId: otherUserId },
    { senderId: otherUserId, receiverId: userId },
  ];
  const collab = await prisma.collaboration.findFirst({
    where: postId ? { postId, OR: pairOr } : { OR: pairOr },
    orderBy: { updatedAt: 'desc' },
    include: { sender: userInclude, receiver: userInclude, post: postInclude },
  });
  return collab ? shapeCollab(collab) : null;
}

/** Every post-scoped collaboration between two users, keyed by postId.
 *  A profile screen needs the collab state for each of that user's posts —
 *  asking per post meant one request per post on every profile open, which
 *  is what pushed the app into the API rate limit. All of them live in the
 *  same pair, so one query answers the whole screen. */
async function getCollaborationsWithByPost(userId, otherUserId) {
  if (userId === otherUserId) return {};
  const collabs = await prisma.collaboration.findMany({
    where: {
      postId: { not: null },
      OR: [
        { senderId: userId, receiverId: otherUserId },
        { senderId: otherUserId, receiverId: userId },
      ],
    },
    orderBy: { updatedAt: 'desc' },
    include: { sender: userInclude, receiver: userInclude, post: postInclude },
  });

  // Ordered newest-first, so the first entry seen for a post is the current
  // one — matching getCollaborationWith's single-post behaviour.
  const byPost = {};
  for (const c of collabs) {
    if (!byPost[c.postId]) byPost[c.postId] = shapeCollab(c);
  }
  return byPost;
}

/**
 * Campaign results for the post's owner: every collab on the post whose
 * delivered Instagram post is (or was) tracked, best views first, plus totals.
 */
async function getPostResults(userId, postId) {
  const post = await prisma.post.findUnique({ where: { id: postId }, select: { id: true, userId: true, title: true, description: true } });
  if (!post || post.userId !== userId) throw ApiError.notFound('Campaign not found');
  const collabs = await prisma.collaboration.findMany({
    where: { postId, resultStatus: { not: null } },
    include: { sender: userInclude, receiver: userInclude },
  });
  const items = collabs.map((c) => {
    const other = c.senderId === userId ? c.receiver : c.sender;
    const profile = other?.creatorProfile || other?.freelancerProfile || other?.brandProfile || {};
    return {
      collabId: c.id,
      person: { id: other?.id, role: other?.role, name: profile.name || 'Creator', profilePicture: profile.profilePicture || null },
      contentLink: c.contentLink,
      ...shapeResults(c),
    };
  }).sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || (b.likes ?? -1) - (a.likes ?? -1));
  const sum = (k) => items.reduce((t, i) => t + (i[k] || 0), 0);
  const measured = items.filter((i) => i.views != null || i.likes != null);
  return {
    post: { id: post.id, title: post.title || post.description?.slice(0, 80) || 'Campaign' },
    totals: { tracked: items.length, measured: measured.length, views: sum('views'), likes: sum('likes'), comments: sum('comments') },
    items,
  };
}

/**
 * Proven results on a profile: collabs where this person delivered an
 * Instagram post that was measured. Totals only, no brand names.
 */
async function resultsSummaryFor(userId) {
  const collabs = await prisma.collaboration.findMany({
    where: {
      OR: [{ senderId: userId }, { receiverId: userId }],
      resultStatus: { in: ['TRACKING', 'DONE'] },
    },
    select: {
      resultViews: true, resultLikes: true,
      sender: { select: { id: true, role: true } }, receiver: { select: { id: true, role: true } },
    },
    take: 200,
  });
  const mine = collabs.filter((c) => {
    const sides = trackerSides([c.sender, c.receiver]);
    return sides?.doerId === userId && (c.resultViews != null || c.resultLikes != null);
  });
  if (!mine.length) return null;
  const views = mine.map((c) => c.resultViews).filter((v) => v != null);
  return {
    collabs: mine.length,
    totalViews: views.length ? views.reduce((a, b) => a + b, 0) : null,
    bestViews: views.length ? Math.max(...views) : null,
    totalLikes: mine.reduce((t, c) => t + (c.resultLikes || 0), 0),
  };
}

module.exports = {
  getPostResults,
  resultsSummaryFor,
  trackerSides,
  shapeResults,
  createCollaboration,
  listCollaborations,
  respondToCollaboration,
  cancelCollaboration,
  getCollaborationWith,
  getCollaborationsWithByPost,
  getCollabRequestQuota,
};
