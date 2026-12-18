const { Router } = require('express');
const Joi = require('joi');

const controller = require('./shortlist.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { uuid } = require('../../validations/common.validation');

const router = Router();
const userIdParam = Joi.object({ userId: uuid.required() });

router.get('/', authenticate, controller.list);
router.get('/ids', authenticate, controller.ids);
router.post('/:userId', authenticate, validateRequest({ params: userIdParam }), controller.add);
router.delete('/:userId', authenticate, validateRequest({ params: userIdParam }), controller.remove);

module.exports = router;
