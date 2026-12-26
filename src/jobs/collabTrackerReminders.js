const { prisma } = require('../config/db');
const logger = require('../utils/logger');
const push = require('../services/push/push.service');
const { runExclusive, JOB_LOCKS } = require('./jobLock');
const { trackerSides } = require('../modules/collaborations/collaboration.service');

// Collab tracker nudges, one push each, sent 10 AM-7 PM IST:
//  - accepted 7+ days ago and no content sent yet → the delivering side:
//    "Have you sent your work? Mark it sent."
//  - content sent 3+ days ago and still not completed → the hiring side:
//    "Check the work and mark it complete."
// Collabs older than 60 days are left alone.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CONTENT_AFTER = 7 * DAY;
const COMPLETE_AFTER = 3 * DAY;
const IGNORE_OLDER_THAN = 60 * DAY;
const BATCH = 100;
const IST_OFFSET_MS = 5.5 * HOUR;

function inWorkingHours(now = new Date()) {
  const h = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return h >= 10 && h < 19;
}

const partySelect = {
  id: true,
  role: true,
  creatorProfile: { select: { name: true } },
  freelancerProfile: { select: { name: true } },
  brandProfile: { select: { name: true } },
};
const nameOf = (u) => u?.creatorProfile?.name || u?.freelancerProfile?.name || u?.brandProfile?.name || 'your collaborator';

/** Which reminder (if any) one collab needs now, and to whom (pure). */
function pickReminder(collab, now = new Date()) {
  const t = now.getTime();
  const sides = trackerSides([collab.sender, collab.receiver].filter(Boolean));
  if (!sides || !collab.respondedAt) return null;
  if (t - new Date(collab.respondedAt).getTime() > IGNORE_OLDER_THAN) return null;
  const byId = { [collab.sender.id]: collab.sender, [collab.receiver.id]: collab.receiver };
  if (!collab.contentSubmittedAt) {
    if (collab.contentRemindedAt || t - new Date(collab.respondedAt).getTime() < CONTENT_AFTER) return null;
    return { kind: 'content', to: sides.doerId, otherName: nameOf(byId[sides.completerId]) };
  }
  if (collab.completeRemindedAt || t - new Date(collab.contentSubmittedAt).getTime() < COMPLETE_AFTER) return null;
  return { kind: 'complete', to: sides.completerId, otherName: nameOf(byId[sides.doerId]) };
}

async function runOnce(now = new Date()) {
  const candidates = await prisma.collaboration.findMany({
    where: {
      status: 'ACCEPTED',
      respondedAt: { gte: new Date(now.getTime() - IGNORE_OLDER_THAN) },
      OR: [
        { contentSubmittedAt: null, contentRemindedAt: null, respondedAt: { lt: new Date(now.getTime() - CONTENT_AFTER) } },
        { contentSubmittedAt: { lt: new Date(now.getTime() - COMPLETE_AFTER) }, completeRemindedAt: null },
      ],
    },
    take: BATCH,
    select: {
      id: true,
      respondedAt: true,
      contentSubmittedAt: true,
      contentRemindedAt: true,
      completeRemindedAt: true,
      sender: { select: partySelect },
      receiver: { select: partySelect },
    },
  });

  let sent = 0;
  for (const c of candidates) {
    const r = pickReminder(c, now);
    if (!r) continue;
    // Stamp first, so a crash mid-push never double-sends.
    await prisma.collaboration.update({
      where: { id: c.id },
      data: r.kind === 'content' ? { contentRemindedAt: now } : { completeRemindedAt: now },
    });
    const body = r.kind === 'content'
      ? `Have you sent your work to ${r.otherName}? Mark it as sent in My Collabs.`
      : `${r.otherName} sent their work. Check it and mark the collab complete.`;
    await push.sendToUser(r.to, (t) =>
      push.notificationMessage(
        t,
        { type: 'COLLAB_REMINDER', collabId: c.id },
        { title: r.kind === 'content' ? 'Collab check-in' : 'Ready to complete?', body },
      ),
    ).catch((err) => logger.warn('[CollabTracker] push failed', { err: err.message }));
    sent += 1;
  }
  return { checked: candidates.length, sent };
}

async function runCollabTrackerReminders() {
  if (!inWorkingHours()) return;
  try {
    await runExclusive(JOB_LOCKS.COLLAB_TRACKER_REMINDERS, async () => {
      const res = await runOnce();
      if (res.sent) logger.info('[CollabTracker] reminders sent', res);
    }, { timeoutMs: 10 * 60 * 1000 });
  } catch (err) {
    logger.error('[CollabTracker] reminder job failed', { err: err.message });
  }
}

function scheduleCollabTrackerReminders() {
  setTimeout(runCollabTrackerReminders, 5 * 60 * 1000).unref();
  return setInterval(runCollabTrackerReminders, HOUR).unref();
}

module.exports = { scheduleCollabTrackerReminders, runCollabTrackerReminders, runOnce, pickReminder };
