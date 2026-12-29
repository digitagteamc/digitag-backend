const { Router } = require('express');
const Joi = require('joi');
const { Prisma } = require('@prisma/client');

const { prisma } = require('../../config/db');
const { success, ApiError } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { authenticateAdmin } = require('../../middlewares/adminAuthMiddleware');
const { uploadImage } = require('../../middlewares/uploadMiddleware');
const uploadService = require('../uploads/upload.service');

// Festival icons built into the app. A key the installed app doesn't know is
// ignored there, so a new design still needs an app release first.
const ICON_KEYS = [
  'newyear', 'sankranti', 'republicday', 'holi', 'ugadi', 'eid',
  'independenceday', 'ganeshchaturthi', 'dussehra', 'diwali', 'christmas',
];

const DAY = 24 * 60 * 60 * 1000;
// The app keeps this list and switches icons on its own, offline included,
// so send what is coming up, not only what is live now.
const LOOKAHEAD_DAYS = 400;

const scheduleSelect = { id: true, iconKey: true, label: true, startsAt: true, endsAt: true, isActive: true, theme: true };

// Optional Home-theme override. Every field is optional: the app keeps its built-in
// design for anything not set, so one field (say the greeting) can change on its own.
// Images: upload with POST /admin/app-icons/upload, then put the returned url here.
// Banner art is 400x200pt (send 1200x600, title area on the left 190pt kept clear);
// decoration is 440x110pt, transparent (send 1320x330).
const hex = Joi.string().pattern(/^#[0-9a-fA-F]{6}$/);
const themeSchema = Joi.object({
  greeting: Joi.string().trim().max(40),
  kicker: Joi.string().trim().max(32),
  title1: Joi.string().trim().max(20),
  title2: Joi.string().trim().max(24),
  sub: Joi.string().trim().max(60),
  cta: Joi.string().trim().max(22),
  action: Joi.string().valid('post', 'profile'),
  accent: hex, accent2: hex, tint: hex, ctaBg: hex, ctaFg: hex,
  bannerUrl: Joi.string().uri({ scheme: ['https'] }),
  decoUrl: Joi.string().uri({ scheme: ['https'] }),
}).allow(null);

const entrySchema = Joi.object({
  iconKey: Joi.string().valid(...ICON_KEYS).required(),
  label: Joi.string().trim().max(60).required(),
  startsAt: Joi.date().iso().required(),
  endsAt: Joi.date().iso().greater(Joi.ref('startsAt')).required(),
  isActive: Joi.boolean().default(true),
  theme: themeSchema,
});
const patchSchema = Joi.object({
  iconKey: Joi.string().valid(...ICON_KEYS),
  label: Joi.string().trim().max(60),
  startsAt: Joi.date().iso(),
  endsAt: Joi.date().iso(),
  isActive: Joi.boolean(),
  theme: themeSchema,
}).min(1);
// theme: null clears the override (back to the built-in design).
const toData = (body) => (body.theme === null ? { ...body, theme: Prisma.DbNull } : body);
const idParams = Joi.object({ id: Joi.string().uuid().required() });

// ─── Public: the app reads this on launch (guests too) ──────────────────────
const publicRouter = Router();

publicRouter.get('/', asyncHandler(async (_req, res) => {
  const now = Date.now();
  const items = await prisma.appIconSchedule.findMany({
    where: { isActive: true, endsAt: { gt: new Date(now) }, startsAt: { lt: new Date(now + LOOKAHEAD_DAYS * DAY) } },
    select: { iconKey: true, startsAt: true, endsAt: true, theme: true },
    orderBy: { startsAt: 'asc' },
    take: 50,
  });
  res.set('Cache-Control', 'public, max-age=900');
  // Old app builds ignore `theme`; leave it out when there's no override.
  const schedule = items.map(({ theme, ...rest }) => (theme && Object.keys(theme).length ? { ...rest, theme } : rest));
  return success(res, { data: { serverTime: new Date(now).toISOString(), schedule } });
}));

// ─── Admin: edit the calendar without an app release ────────────────────────
const adminRouter = Router();

adminRouter.get('/app-icons', authenticateAdmin, asyncHandler(async (_req, res) => {
  const items = await prisma.appIconSchedule.findMany({ select: scheduleSelect, orderBy: { startsAt: 'asc' } });
  return success(res, { data: { iconKeys: ICON_KEYS, schedule: items } });
}));

// Image for a theme override (banner or decoration) → { url }.
adminRouter.post('/app-icons/upload', authenticateAdmin, uploadImage({ prefix: 'festival-themes' }).single('image'), asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach the image as multipart field "image"');
  const { url } = await uploadService.handleImageUpload(req.file, { prefix: 'festival-themes' });
  return success(res, { statusCode: 201, message: 'Image uploaded', data: { url } });
}));

adminRouter.post('/app-icons', authenticateAdmin, validateRequest({ body: entrySchema }), asyncHandler(async (req, res) => {
  const item = await prisma.appIconSchedule.create({ data: toData(req.body), select: scheduleSelect });
  return success(res, { statusCode: 201, message: 'Icon scheduled', data: item });
}));

adminRouter.patch('/app-icons/:id', authenticateAdmin, validateRequest({ params: idParams, body: patchSchema }), asyncHandler(async (req, res) => {
  const current = await prisma.appIconSchedule.findUnique({ where: { id: req.params.id } });
  if (!current) throw ApiError.notFound('Schedule entry not found');
  const startsAt = req.body.startsAt ?? current.startsAt;
  const endsAt = req.body.endsAt ?? current.endsAt;
  if (endsAt <= startsAt) throw ApiError.unprocessable('endsAt must be after startsAt');
  const item = await prisma.appIconSchedule.update({ where: { id: req.params.id }, data: toData(req.body), select: scheduleSelect });
  return success(res, { message: 'Schedule updated', data: item });
}));

adminRouter.delete('/app-icons/:id', authenticateAdmin, validateRequest({ params: idParams }), asyncHandler(async (req, res) => {
  const { count } = await prisma.appIconSchedule.deleteMany({ where: { id: req.params.id } });
  if (!count) throw ApiError.notFound('Schedule entry not found');
  return success(res, { message: 'Schedule entry removed' });
}));

module.exports = { publicRouter, adminRouter, ICON_KEYS };
