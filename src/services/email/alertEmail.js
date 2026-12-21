// Operational alerts to the team (not user-facing). Sends through the same
// provider as email OTPs (EMAIL_PROVIDER = resend | ses) to ALERT_EMAILS.
// With no recipients or the mock provider it only logs — callers also log and
// report to Sentry, so an alert is never silently lost.
const env = require('../../config/env');
const logger = require('../../utils/logger');

const recipients = () => (env.ALERT_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);

async function sendAlertEmail({ subject, text }) {
  const to = recipients();
  const provider = (env.EMAIL_PROVIDER || 'mock').toLowerCase();
  if (!to.length || provider === 'mock') {
    logger.warn('[alert] email not sent (no ALERT_EMAILS or mock provider)', { subject });
    return false;
  }
  const fullSubject = `[DigiTag ${env.NODE_ENV}] ${subject}`;
  try {
    if (provider === 'resend') {
      const { Resend } = require('resend');
      const { error } = await new Resend(env.RESEND_API_KEY).emails.send({ from: env.EMAIL_FROM, to, subject: fullSubject, text });
      if (error) throw new Error(error.message || 'Resend error');
    } else if (provider === 'ses') {
      const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');
      const client = new SESClient({
        region: env.AWS.region,
        credentials: { accessKeyId: env.AWS.accessKeyId, secretAccessKey: env.AWS.secretAccessKey },
      });
      await client.send(new SendEmailCommand({
        Source: env.EMAIL_FROM,
        Destination: { ToAddresses: to },
        Message: { Subject: { Data: fullSubject }, Body: { Text: { Data: text } } },
      }));
    }
    return true;
  } catch (err) {
    logger.error('[alert] email send failed', { subject, err: err.message });
    return false;
  }
}

module.exports = { sendAlertEmail };
