const { Router } = require('express');
const { createRateLimiter } = require('../../utils/rateLimiter');

const controller = require('./eventRegistration.controller');
const schemas = require('./eventRegistration.validation');
const { optionalAuth } = require('../../middlewares/authMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { uuid } = require('../../validations/common.validation');
const Joi = require('joi');

const ticketCodeParam = Joi.object({ ticketCode: uuid.required() });

// Public registration form is open to anyone (no login) — rate-limit hard
// since it's an open write endpoint, same convention as waitlist.route.js.
const registerLimiter = createRateLimiter('event-register', {
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: (req) => req.user?.id || req.ip,
  message: { success: false, message: 'Too many attempts, try again shortly.' },
});

// Each call sends a paid WhatsApp message — public (ticket code only), so cap
// it per ticket and per IP or one leaked link could be replayed indefinitely.
const resendLimiter = createRateLimiter('event-resend-whatsapp', {
  windowMs: 10 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => `${req.params.ticketCode}:${req.ip}`,
  message: { success: false, message: 'Ticket already re-sent recently — check WhatsApp, or try again in a few minutes.' },
});

const router = Router();

router.post(
  '/',
  optionalAuth,
  registerLimiter,
  validateRequest({ body: schemas.createRegistrationSchema }),
  controller.create,
);

router.get('/:ticketCode', validateRequest({ params: ticketCodeParam }), controller.getByTicketCode);
router.get('/:ticketCode/qr.png', validateRequest({ params: ticketCodeParam }), controller.getQrPng);
router.post('/:ticketCode/resend-whatsapp', resendLimiter, validateRequest({ params: ticketCodeParam }), controller.resendWhatsapp);

module.exports = router;
