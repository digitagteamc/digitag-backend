const { Router } = require('express');
const Joi = require('joi');
const controller = require('./gig.controller');
const { createGigSchema, listQuery } = require('./gig.validation');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { idParam } = require('../../validations/common.validation');

const router = Router();
const statusBody = Joi.object({ status: Joi.string().valid('OPEN', 'CLOSED').required() });

// Gigs: creators hire freelancers for one task. Applying, hiring and the chat
// go through /collaborations (postId = the gig's id).
router.get('/skills', authenticate, controller.skills);
router.get('/mine', authenticate, controller.mine);
router.get('/', authenticate, validateRequest({ query: listQuery }), controller.list);
router.post('/', authenticate, validateRequest({ body: createGigSchema }), controller.create);
router.get('/:id', authenticate, validateRequest({ params: idParam }), controller.detail);
router.patch('/:id/status', authenticate, validateRequest({ params: idParam, body: statusBody }), controller.setStatus);

module.exports = router;
