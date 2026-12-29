const env = require('../../config/env');
const { allowedEmails } = require('../outboundGuard');

/**
 * Plain-text transactional email via Resend. Returns 'sent' or 'skipped'
 * (no provider / no recipients); throws on a provider error so callers can log.
 */
async function sendPlainEmail({ to, subject, lines }) {
  const recipients = allowedEmails([...new Set((Array.isArray(to) ? to : [to]).filter(Boolean).map((e) => String(e).trim().toLowerCase()))]);
  if (!recipients.length) return 'skipped';
  if ((env.EMAIL_PROVIDER || '').toLowerCase() !== 'resend' || !env.RESEND_API_KEY) return 'skipped';
  // Lazy-required so environments without Resend never load it.
  const { Resend } = require('resend');
  const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
    from: env.EMAIL_FROM,
    to: recipients,
    subject,
    text: lines.filter((l) => l !== null && l !== undefined).join('\n'),
  });
  if (error) throw new Error(error.message || 'Resend send failed');
  return 'sent';
}

module.exports = { sendPlainEmail };
