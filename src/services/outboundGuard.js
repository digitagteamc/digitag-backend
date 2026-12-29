const { prisma } = require('../config/db');
const logger = require('../utils/logger');

/**
 * Safety net for dev / staging servers: their database is a copy of real users,
 * and they use the same Firebase project, AiSensy account and email sender as
 * production. With OUTBOUND_GUARD=on, messages that leave the server (push,
 * VoIP call push, email, WhatsApp) go only to the people allowlisted below;
 * everyone else is skipped and logged. In-app notification rows are still
 * written, so flows behave the same inside the app.
 *
 *   OUTBOUND_GUARD=on
 *   OUTBOUND_ALLOW_PHONES=9876543210,9123456780   every profile on these numbers
 *   OUTBOUND_ALLOW_USER_IDS=<uuid>,<uuid>         extra users by id
 *   OUTBOUND_ALLOW_EMAILS=qa@example.com          email recipients
 *
 * Unset (production): every function here passes everything through untouched.
 */

const list = (name) => String(process.env[name] || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const last10 = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

function guardOn() {
  return ['on', 'true', '1'].includes(String(process.env.OUTBOUND_GUARD || '').toLowerCase());
}

/** The ids from `userIds` that may receive push; all of them when the guard is off. */
async function allowedUserIds(userIds, channel = 'push') {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!guardOn() || !ids.length) return ids;
  const phones = list('OUTBOUND_ALLOW_PHONES').map(last10).filter((p) => p.length === 10);
  const extra = new Set(list('OUTBOUND_ALLOW_USER_IDS'));
  let allowed = ids.filter((id) => extra.has(id));
  if (phones.length) {
    const rows = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, mobileNumber: true } });
    const phoneSet = new Set(phones);
    allowed = [...new Set([...allowed, ...rows.filter((u) => phoneSet.has(last10(u.mobileNumber))).map((u) => u.id)])];
  }
  if (allowed.length < ids.length) {
    logger.info(`[OutboundGuard] ${channel}: sending to ${allowed.length} of ${ids.length} (rest not allowlisted)`);
  }
  return allowed;
}

/** Email recipients that may be mailed; all of them when the guard is off. */
function allowedEmails(recipients, channel = 'email') {
  if (!guardOn()) return recipients;
  const ok = new Set(list('OUTBOUND_ALLOW_EMAILS').map((e) => e.toLowerCase()));
  const allowed = recipients.filter((e) => ok.has(String(e).toLowerCase()));
  if (allowed.length < recipients.length) {
    logger.info(`[OutboundGuard] ${channel}: sending to ${allowed.length} of ${recipients.length} (rest not allowlisted)`);
  }
  return allowed;
}

/** Whether a phone number may get a WhatsApp / SMS message; always true when the guard is off. */
function phoneAllowed(phone, channel = 'whatsapp') {
  if (!guardOn()) return true;
  const ok = list('OUTBOUND_ALLOW_PHONES').map(last10).includes(last10(phone));
  if (!ok) logger.info(`[OutboundGuard] ${channel}: skipped a number that is not allowlisted`);
  return ok;
}

module.exports = { guardOn, allowedUserIds, allowedEmails, phoneAllowed };
