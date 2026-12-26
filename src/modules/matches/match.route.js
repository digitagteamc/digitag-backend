const { Router } = require('express');
const Joi = require('joi');
const controller = require('./match.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { uuid } = require('../../validations/common.validation');

const router = Router();

const listQuery = Joi.object({ limit: Joi.number().integer().min(1).max(20).optional() });
const dismissBody = Joi.object({
  kind: Joi.string().valid('CAMPAIGN', 'PERSON').required(),
  targetId: uuid.required(),
});

// Smart Match: today's best matches for the signed-in user, and "Not interested".
router.get('/', authenticate, validateRequest({ query: listQuery }), controller.list);
router.post('/dismiss', authenticate, validateRequest({ body: dismissBody }), controller.dismiss);

module.exports = router;
