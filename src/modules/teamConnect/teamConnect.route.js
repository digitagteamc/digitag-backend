const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const service = require('./teamConnect.service');
const asyncHandler = require('../../utils/asyncHandler');

/*
 * Read-back API for Team Connect (server to server, X-Server-Key). Team Connect uses it to catch
 * up on purchase.paid events it missed, to backfill existing customers, and to fill a client's
 * profile. Not for browsers or the app.
 */

const router = Router();

router.use(rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }));
router.use((req, res, next) => {
  if (!service.validServerKey(req.get('X-Server-Key'))) return res.status(401).json({ success: false, message: 'Unauthorized' });
  return next();
});

// GET /integrations/purchases?since=<ISO time> → { items: [purchase.paid…], nextSince }
router.get('/purchases', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await service.purchasesSince(req.query.since));
}));

// GET /integrations/users?q=<name, phone or email> → { items: [{ id, role, name, phone, email, city }] } (max 20)
router.get('/users', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ items: await service.searchUsersForTeamConnect(req.query.q) });
}));

// GET /integrations/users/:id → name, phone, email, city, languages, channels
router.get('/users/:id', asyncHandler(async (req, res) => {
  const user = await service.userForTeamConnect(req.params.id);
  if (!user) return res.status(404).json({ success: false, message: 'Not found' });
  res.set('Cache-Control', 'no-store');
  return res.json({ user });
}));

module.exports = router;
