const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { sendPlainEmail } = require('../../services/email/plainEmail');

// Channel teams work from the web CRM (no app, no push), so email is how they
// hear about new requests and brand replies.

const portalUrl = () => `${(env.WEBSITE_URL || 'https://thedigitag.ai').replace(/\/$/, '')}/channel-portal`;

const inr = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? `₹${n.toLocaleString('en-IN')}` : null;
};
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null);

/** Active CRM logins of the channel + the channel's own contact email. */
async function channelRecipients(channelId) {
  const [users, channel] = await Promise.all([
    prisma.channelUser.findMany({ where: { channelId, isActive: true }, select: { email: true } }),
    prisma.mediaChannel.findUnique({ where: { id: channelId }, select: { contactEmail: true } }),
  ]);
  return [...users.map((u) => u.email), channel?.contactEmail].filter(Boolean);
}

async function loadRequest(requestId) {
  return prisma.adRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true, channelId: true, campaignName: true, brief: true, startDate: true, endDate: true,
      budget: true, totalAmount: true, createdAt: true, status: true,
      channel: { select: { name: true } },
      brand: { select: { brandProfile: { select: { name: true } } } },
      items: { select: { itemName: true, adTypeName: true, quantity: true, unit: true, lineTotal: true } },
    },
  });
}

const brandOf = (r) => r.brand?.brandProfile?.name || 'A brand';
const titleOf = (r) => r.campaignName || 'an ad campaign';

function requestSummary(r) {
  return [
    `Campaign: ${titleOf(r)}`,
    ...r.items.map((i) => `• ${i.adTypeName} — ${i.itemName} × ${i.quantity}${i.unit ? ` ${i.unit}` : ''} (${inr(i.lineTotal) || '—'})`),
    `Quoted total: ${inr(r.totalAmount) || '—'}${r.budget != null ? ` · Brand budget: ${inr(r.budget)}` : ''}`,
    r.startDate || r.endDate ? `Dates: ${day(r.startDate) || '?'} → ${day(r.endDate) || '?'}` : null,
    r.brief ? `Brief: ${r.brief}` : null,
  ];
}

async function emailChannel(requestId, build) {
  try {
    const r = await loadRequest(requestId);
    if (!r) return;
    const to = await channelRecipients(r.channelId);
    const { subject, lines } = build(r);
    await sendPlainEmail({ to, subject, lines: [...lines, '', `Reply in the DigiTag channel portal: ${portalUrl()}`] });
  } catch (err) {
    logger.warn('[AdRequests] channel email failed', { requestId, err: err.message });
  }
}

const notifyChannelNewRequest = (requestId) => emailChannel(requestId, (r) => ({
  subject: `New ad request from ${brandOf(r)} on DigiTag`,
  lines: [`${brandOf(r)} wants to advertise on ${r.channel.name}.`, '', ...requestSummary(r), '', 'Accept, decline or mark it under review so the brand knows where it stands.'],
}));

const notifyChannelBrandNote = (requestId, note) => emailChannel(requestId, (r) => ({
  subject: `${brandOf(r)} replied on "${titleOf(r)}"`,
  lines: [`${brandOf(r)} sent a message about ${titleOf(r)}:`, '', note],
}));

const notifyChannelCancelled = (requestId, note) => emailChannel(requestId, (r) => ({
  subject: `${brandOf(r)} cancelled "${titleOf(r)}"`,
  lines: [`${brandOf(r)} no longer needs this ad request.`, note ? `Reason: ${note}` : null],
}));

const notifyChannelReminder = (requestId) => emailChannel(requestId, (r) => ({
  subject: `Reminder: ${brandOf(r)} is waiting on your reply`,
  lines: [`${brandOf(r)} sent this ad request on ${day(r.createdAt)} and hasn't heard back yet.`, '', ...requestSummary(r)],
}));

/** One email to TeamC listing requests that channels have ignored for 48h+. */
async function alertTeamCStale(requests) {
  if (!requests.length) return 'skipped';
  return sendPlainEmail({
    to: env.TEAMC_ALERT_EMAIL,
    subject: `${requests.length} ad ${requests.length === 1 ? 'request' : 'requests'} waiting 48h+ for a channel reply`,
    lines: [
      'These brand ad requests have had no reply from the channel for over 48 hours:',
      '',
      ...requests.map((r) => `• ${brandOf(r)} → ${r.channel.name}: ${titleOf(r)} (${inr(r.totalAmount) || '—'}, sent ${day(r.createdAt)})`),
      '',
      'Nudge the channel, or help the brand pick another one. Admin panel → Ad Requests.',
    ],
  });
}

module.exports = {
  loadRequest,
  notifyChannelNewRequest,
  notifyChannelBrandNote,
  notifyChannelCancelled,
  notifyChannelReminder,
  alertTeamCStale,
};
