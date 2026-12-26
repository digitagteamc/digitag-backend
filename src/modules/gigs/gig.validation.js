const Joi = require('joi');

// Skills a gig can ask for (the app's picker). Freelancers are matched to a
// gig by these words against their own skills and categories.
const GIG_SKILLS = [
  'Reel Editing', 'Video Editing', 'Thumbnail Design', 'Graphic Design', 'Photography',
  'Videography', 'Scriptwriting', 'Voice-Over', 'Social Media Management', 'Makeup & Styling',
  'Music & Sound', 'Other',
];

const MAX_DAYS_AHEAD = 90;

const createGigSchema = Joi.object({
  title: Joi.string().trim().min(3).max(100).required(),
  description: Joi.string().trim().min(10).max(1000).required(),
  skill: Joi.string().valid(...GIG_SKILLS).required(),
  // Fixed pay in whole rupees.
  budget: Joi.number().integer().min(100).max(1000000).required(),
  // Date (YYYY-MM-DD or ISO): today up to 90 days ahead; checked in the service.
  deadline: Joi.date().iso().required(),
  location: Joi.string().trim().max(120).allow('', null).optional(),
  remoteOk: Joi.boolean().default(true),
});

const listQuery = Joi.object({
  skill: Joi.string().valid(...GIG_SKILLS).optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(20),
});

module.exports = { GIG_SKILLS, MAX_DAYS_AHEAD, createGigSchema, listQuery };
