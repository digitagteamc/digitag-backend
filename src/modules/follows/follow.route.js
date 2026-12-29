const { Router } = require('express');
const Joi = require('joi');

const controller = require('./follow.controller');
const { authenticate, optionalAuth } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { uuid } = require('../../validations/common.validation');

const router = Router();

const userIdParam = Joi.object({ userId: uuid.required() });
const limitQuery = Joi.object({
  limit: Joi.number().integer().min(1).max(50).optional(),
  page: Joi.number().integer().min(1).optional(),
  locations: Joi.string().max(1000).optional(),
  includeFollowed: Joi.boolean().optional(),
}).unknown(true);
const byCategoryQuery = Joi.object({
  categorySlug: Joi.string().required(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
}).unknown(true);

router.get('/following', authenticate, controller.following);
router.get('/followers', authenticate, controller.followers);
router.get('/suggestions', authenticate, validateRequest({ query: limitQuery }), controller.suggestions);
// Guest-browsable, same as /feed — a category grid on the home screen is
// discovery, not an account feature.
router.get('/by-category', optionalAuth, validateRequest({ query: byCategoryQuery }), controller.byCategory);

// Home sections (Top / Star Creators, Creators by location). Guest-browsable
// like /by-category: public profile cards and aggregate counts only.
const topQuery = Joi.object({
  role: Joi.string().valid('CREATOR', 'FREELANCER').optional(),
  featured: Joi.boolean().optional(),
  sort: Joi.string().valid('followers', 'instagram').optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
}).unknown(true);
const citiesQuery = Joi.object({
  role: Joi.string().valid('CREATOR', 'FREELANCER').optional(),
  limit: Joi.number().integer().min(1).max(30).optional(),
}).unknown(true);
router.get('/top', optionalAuth, validateRequest({ query: topQuery }), controller.top);
// "Similar Profiles" on a creator / freelancer page.
router.get(
  '/:userId/similar',
  authenticate,
  validateRequest({ params: userIdParam, query: Joi.object({ limit: Joi.number().integer().min(1).max(20).optional() }).unknown(true) }),
  controller.similar,
);
router.get('/cities', optionalAuth, validateRequest({ query: citiesQuery }), controller.cities);

router.get('/:userId/status', authenticate, validateRequest({ params: userIdParam }), controller.status);
router.get('/:userId/following', authenticate, validateRequest({ params: userIdParam }), controller.userFollowing);
router.get('/:userId/followers', authenticate, validateRequest({ params: userIdParam }), controller.userFollowers);
router.post('/:userId', authenticate, validateRequest({ params: userIdParam }), controller.follow);
router.delete('/:userId', authenticate, validateRequest({ params: userIdParam }), controller.unfollow);

module.exports = router;
