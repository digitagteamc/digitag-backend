const { Router } = require('express');
const controller = require('./calls.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { idParam } = require('../../validations/common.validation');
const schemas = require('./calls.validation');

const router = Router();

router.use(authenticate);

router.post('/fcm-token', validateRequest({ body: schemas.fcmTokenBody }), controller.registerFcmToken);
router.delete('/fcm-token', controller.unregisterFcmToken);
router.post('/voip-token', validateRequest({ body: schemas.voipTokenBody }), controller.registerVoipToken);
router.post('/initiate', validateRequest({ body: schemas.initiateBody }), controller.initiateCall);
router.get('/:id', validateRequest({ params: idParam }), controller.getCall);
router.post('/:id/accept', validateRequest({ params: idParam }), controller.acceptCall);
router.post('/:id/decline', validateRequest({ params: idParam }), controller.declineCall);
router.post('/:id/end', validateRequest({ params: idParam }), controller.endCall);

module.exports = router;
