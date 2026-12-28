const { Router } = require('express');
const Joi = require('joi');

const { prisma } = require('../../config/db');
const { success, ApiError } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { authenticateAdmin } = require('../../middlewares/adminAuthMiddleware');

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

const scheduleSelect = { id: true, iconKey: true, label: true, startsAt: true, endsAt: true, isActive: true };

const entrySchema = Joi.object({
  iconKey: Joi.string().valid(...ICON_KEYS).required(),
  label: Joi.string().trim().max(60).required(),
  startsAt: Joi.date().iso().required(),
  endsAt: Joi.date().iso().greater(Joi.ref('startsAt')).required(),
  isActive: Joi.boolean().default(true),
});
const patchSchema = Joi.object({
  iconKey: Joi.string().valid(...ICON_KEYS),
  label: Joi.string().trim().max(60),
  startsAt: Joi.date().iso(),
  endsAt: Joi.date().iso(),
  isActive: Joi.boolean(),
}).min(1);
const idParams = Joi.object({ id: Joi.string().uuid().required() });

// ─── Public: the app reads this on launch (guests too) ──────────────────────
const publicRouter = Router();

publicRouter.get('/', asyncHandler(async (_req, res) => {
  const now = Date.now();
  const items = await prisma.appIconSchedule.findMany({
    where: { isActive: true, endsAt: { gt: new Date(now) }, startsAt: { lt: new Date(now + LOOKAHEAD_DAYS * DAY) } },
    select: { iconKey: true, startsAt: true, endsAt: true },
    orderBy: { startsAt: 'asc' },
    take: 50,
  });
  res.set('Cache-Control', 'public, max-age=900');
  return success(res, { data: { serverTime: new Date(now).toISOString(), schedule: items } });
}));

// ─── Admin: edit the calendar without an app release ────────────────────────
const adminRouter = Router();

adminRouter.get('/app-icons', authenticateAdmin, asyncHandler(async (_req, res) => {
  const items = await prisma.appIconSchedule.findMany({ select: scheduleSelect, orderBy: { startsAt: 'asc' } });
  return success(res, { data: { iconKeys: ICON_KEYS, schedule: items } });
}));

adminRouter.post('/app-icons', authenticateAdmin, validateRequest({ body: entrySchema }), asyncHandler(async (req, res) => {
  const item = await prisma.appIconSchedule.create({ data: req.body, select: scheduleSelect });
  return success(res, { statusCode: 201, message: 'Icon scheduled', data: item });
}));

adminRouter.patch('/app-icons/:id', authenticateAdmin, validateRequest({ params: idParams, body: patchSchema }), asyncHandler(async (req, res) => {
  const current = await prisma.appIconSchedule.findUnique({ where: { id: req.params.id } });
  if (!current) throw ApiError.notFound('Schedule entry not found');
  const startsAt = req.body.startsAt ?? current.startsAt;
  const endsAt = req.body.endsAt ?? current.endsAt;
  if (endsAt <= startsAt) throw ApiError.unprocessable('endsAt must be after startsAt');
  const item = await prisma.appIconSchedule.update({ where: { id: req.params.id }, data: req.body, select: scheduleSelect });
  return success(res, { message: 'Schedule updated', data: item });
}));

adminRouter.delete('/app-icons/:id', authenticateAdmin, validateRequest({ params: idParams }), asyncHandler(async (req, res) => {
  const { count } = await prisma.appIconSchedule.deleteMany({ where: { id: req.params.id } });
  if (!count) throw ApiError.notFound('Schedule entry not found');
  return success(res, { message: 'Schedule entry removed' });
}));

module.exports = { publicRouter, adminRouter, ICON_KEYS };
