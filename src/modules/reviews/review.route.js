const { Router } = require('express');
const Joi = require('joi');
const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const MESSAGES = require('../../constants/messages');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { pagination } = require('../../validations/common.validation');
const service = require('./review.service');

const router = Router();

const reviewBody = Joi.object({
  rating: Joi.number().integer().min(1).max(5).required(),
  comment: Joi.string().trim().max(500).allow('', null).optional(),
});
const collabParam = Joi.object({ collaborationId: Joi.string().uuid().required() });
const userParam = Joi.object({ userId: Joi.string().uuid().required() });

// POST /reviews/collaborations/:collaborationId — rate the other side of a completed collab.
router.post(
  '/collaborations/:collaborationId',
  authenticate,
  validateRequest({ params: collabParam, body: reviewBody }),
  asyncHandler(async (req, res) => success(res, {
    message: 'Thanks for rating',
    data: await service.reviewCollab(req.user, req.params.collaborationId, req.body),
  })),
);

// GET /reviews/users/:userId — a profile's stars + reviews.
router.get(
  '/users/:userId',
  authenticate,
  validateRequest({ params: userParam, query: pagination }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await service.listUserReviews(req.params.userId, req.query);
    return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
  }),
);

module.exports = router;
