const Joi = require('joi');
const { uuid } = require('../../validations/common.validation');

const createSchema = Joi.object({
  receiverId: uuid.required(),
  postId: uuid.optional(),
  // The app's brand-requirement screens send requirementId — it is the post id.
  requirementId: uuid.optional(),
  message: Joi.string().trim().max(1000).allow('', null).optional(),
  // Apply to Collab extras (brand requirements).
  quoteAmount: Joi.number().integer().min(0).max(1000000000).allow(null).optional(),
  sampleLinks: Joi.array()
    .items(Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500))
    .max(6)
    .unique()
    .optional(),
});

const respondSchema = Joi.object({
  action: Joi.string().valid('ACCEPT', 'DECLINE', 'COMPLETE', 'SUBMIT_CONTENT').required(),
  // SUBMIT_CONTENT only: where the delivered work is (post/reel/drive link).
  contentLink: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500).allow('', null).optional(),
  // DECLINE only: a short note passed on to the applicant.
  note: Joi.string().trim().max(300).allow('', null).optional(),
});

const listQuery = Joi.object({
  direction: Joi.string().valid('incoming', 'outgoing', 'all').optional(),
  // One status, or several comma-separated (ACCEPTED,COMPLETED) so a tab that
  // shows more than one status can still page on the server.
  status: Joi.string()
    .pattern(/^(PENDING|ACCEPTED|DECLINED|CANCELLED|COMPLETED)(,(PENDING|ACCEPTED|DECLINED|CANCELLED|COMPLETED))*$/)
    .optional(),
  requirementId: uuid.optional(),
}).unknown(true);

module.exports = { createSchema, respondSchema, listQuery };
