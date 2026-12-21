const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { sendPlainEmail } = require('../../services/email/plainEmail');

const site = () => (env.WEBSITE_URL || 'https://thedigitag.ai').replace(/\/$/, '');

async function load(channelId) {
  return prisma.mediaChannel.findUnique({
    where: { id: channelId },
    select: {
      name: true, type: true, websiteUrl: true, subscriberCount: true, category: true, region: true,
      languages: true, contactEmail: true, contactPhone: true, rejectionReason: true,
      users: { where: { role: 'OWNER', isActive: true }, select: { name: true, email: true } },
    },
  });
}

/** TeamC: a channel listed itself and is waiting for approval. */
async function notifyTeamCNewChannel(channelId) {
  try {
    const c = await load(channelId);
    if (!c) return;
    const owner = c.users[0];
    await sendPlainEmail({
      to: env.TEAMC_ALERT_EMAIL,
      subject: `New channel waiting for approval: ${c.name}`,
      lines: [
        `${c.name} (${c.type}) signed up to sell ads on DigiTag.`,
        '',
        `Link: ${c.websiteUrl || '—'}`,
        `Subscribers / reach: ${Number(c.subscriberCount || 0).toLocaleString('en-IN')}`,
        `Category: ${c.category || '—'} · Region: ${c.region || '—'} · Languages: ${(c.languages || []).join(', ') || '—'}`,
        `Contact: ${owner?.name || '—'} · ${c.contactPhone || 'no phone'} · ${owner?.email || c.contactEmail || '—'}`,
        '',
        `Check the channel is genuine, then approve or reject it: ${site()}/admin/channels`,
      ],
    });
  } catch (err) {
    logger.warn('[Channels] signup alert failed', { channelId, err: err.message });
  }
}

/** The channel team: TeamC approved or rejected their listing. */
async function notifyChannelReviewed(channelId, approved) {
  try {
    const c = await load(channelId);
    if (!c) return;
    const to = [...c.users.map((u) => u.email), c.contactEmail];
    await sendPlainEmail(approved
      ? {
          to,
          subject: `${c.name} is now live on DigiTag`,
          lines: [
            `Good news — ${c.name} has been approved and brands can now find you and send ad requests.`,
            '',
            'Make sure your rate card is set up so brands can pick your ads:',
            `${site()}/channel-portal`,
          ],
        }
      : {
          to,
          subject: `About your DigiTag channel listing: ${c.name}`,
          lines: [
            `We couldn't approve ${c.name} for DigiTag right now.`,
            c.rejectionReason ? `Reason: ${c.rejectionReason}` : null,
            '',
            'Reply to support@thedigitag.ai if you think this is a mistake or want to share more details.',
          ],
        });
  } catch (err) {
    logger.warn('[Channels] review email failed', { channelId, err: err.message });
  }
}

module.exports = { notifyTeamCNewChannel, notifyChannelReviewed };
