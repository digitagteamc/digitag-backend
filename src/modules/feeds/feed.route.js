const { Router } = require('express');
const Joi = require('joi');
const { createRateLimiter } = require('../../utils/rateLimiter');

const controller = require('./feed.controller');
const { optionalAuth } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { pagination, uuid } = require('../../validations/common.validation');

// 30 feed fetches per minute — prevents infinite-scroll abuse
const feedLimiter = createRateLimiter('feed', {
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.user?.id || req.ip,
});

const router = Router();

const feedQuery = pagination.keys({
  collaborationType: Joi.string().valid('PAID', 'UNPAID').optional(),
  location: Joi.string().trim().max(120).optional(),
  search: Joi.string().trim().max(120).optional(),
  categoryId: uuid.optional(),
  // Home role tabs: only this role's posts (instead of the viewer's default opposite-role feed).
  ownerRole: Joi.string().valid('CREATOR', 'FREELANCER').optional(),
  // "Verified" tab: only posts by Instagram-verified members.
  verified: Joi.boolean().optional(),
});

// Public: browsable without an account (Apple 5.1.1 — non-account-based browsing).
// Logged-in users still get their normal opposite-role feed; optionalAuth just
// means a missing/invalid token no longer blocks the request.
router.get('/', optionalAuth, feedLimiter, validateRequest({ query: feedQuery }), controller.getFeed);

module.exports = router;
