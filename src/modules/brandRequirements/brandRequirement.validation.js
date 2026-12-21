const Joi = require('joi');

const createRequirementSchema = Joi.object({
  targetType: Joi.string().valid('CREATORS', 'AGENCIES').default('CREATORS'),
  // The composer's "Freelancers can also see this" checkbox. AGENCIES
  // requirements always reach freelancers regardless.
  freelancersCanSee: Joi.boolean().default(true),
  // "Auto-invite matching creators": push the campaign to people whose profile category matches.
  autoInvite: Joi.boolean().default(true),
  title: Joi.string().trim().max(150).allow('', null).optional(),
  category: Joi.string().trim().max(100).allow('', null).optional(),
  budget: Joi.string().trim().max(100).allow('', null).optional(),
  creatorCountMin: Joi.number().integer().min(0).allow(null).optional(),
  creatorCountMax: Joi.number().integer().min(0).allow(null).optional(),
  genderPreference: Joi.string().trim().max(50).allow('', null).optional(),
  deliverables: Joi.string().trim().max(500).allow('', null).optional(),
  visibility: Joi.string().trim().max(100).allow('', null).optional(),
  message: Joi.string().trim().max(2000).allow('', null).optional(),
  // "Applications close on" (YYYY-MM-DD or ISO). Closes at the end of that day, IST.
  // Up to 3 reference images, uploaded first via POST /uploads/image?folder=posts.
  imageUrls: Joi.array().items(Joi.string().uri({ scheme: ['https', 'http'] }).max(1000)).max(3).optional(),
  imageKeys: Joi.array().items(Joi.string().max(500)).max(3).optional(),
  applyBy: Joi.date().iso().min('now').max(Date.now() + 90 * 24 * 60 * 60 * 1000).allow(null).optional(),
});

// Edit after launch. Everything optional; at least one field.
const updateRequirementSchema = Joi.object({
  title: Joi.string().trim().max(150).allow('', null).optional(),
  category: Joi.string().trim().max(100).allow('', null).optional(),
  budget: Joi.string().trim().max(100).allow('', null).optional(),
  creatorCountMin: Joi.number().integer().min(0).allow(null).optional(),
  creatorCountMax: Joi.number().integer().min(0).allow(null).optional(),
  deliverables: Joi.string().trim().max(500).allow('', null).optional(),
  message: Joi.string().trim().max(2000).allow('', null).optional(),
  freelancersCanSee: Joi.boolean().optional(),
  applyBy: Joi.date().iso().min('now').max(Date.now() + 90 * 24 * 60 * 60 * 1000).allow(null).optional(),
  // Closed campaign: open it for applications again as part of the same save.
  reopen: Joi.boolean().optional(),
}).min(1);

const responsesQuery = Joi.object({
  tab: Joi.string().valid('new', 'saved', 'hired', 'declined').optional(),
  sort: Joi.string().valid('match', 'quote', 'followers', 'rating', 'newest').optional(),
});
const responseParams = Joi.object({ id: Joi.string().uuid().required(), collabId: Joi.string().uuid().required() });
const saveBody = Joi.object({ saved: Joi.boolean().required() });
const declineRemainingBody = Joi.object({
  note: Joi.string().trim().max(300).allow('', null).optional(),
  includeSaved: Joi.boolean().optional(),
});

const inviteOptionsQuery = Joi.object({ userId: Joi.string().uuid().required() });
const inviteBody = Joi.object({ userId: Joi.string().uuid().required() });

const listQuery = Joi.object({
  targetType: Joi.string().valid('CREATORS', 'AGENCIES').optional(),
  category: Joi.string().trim().max(100).optional(),
  // Paid Collabs niche chip — matched against title, brief, category and brand industry.
  niche: Joi.string().trim().max(50).optional(),
  sort: Joi.string().valid('best', 'newest', 'pay').optional(),
  // GET /mine dashboard filter.
  status: Joi.string().valid('active', 'closed', 'done').optional(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
}).unknown(true);

module.exports = { responsesQuery, responseParams, saveBody, declineRemainingBody, createRequirementSchema, updateRequirementSchema, listQuery, inviteOptionsQuery, inviteBody };
