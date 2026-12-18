const Joi = require('joi');

// Missing ids/tokens used to reach Prisma as `undefined` and come back as 500s.
const initiateBody = Joi.object({ calleeId: Joi.string().uuid().required() });
const fcmTokenBody = Joi.object({
  fcmToken: Joi.string().trim().min(10).max(4096).required(),
  platform: Joi.string().valid('ios', 'android', 'web').optional(),
});
const voipTokenBody = Joi.object({ voipToken: Joi.string().trim().min(10).max(4096).required() });

module.exports = { initiateBody, fcmTokenBody, voipTokenBody };
