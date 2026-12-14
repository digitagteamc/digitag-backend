const { Router } = require('express');

const controller = require('./celebrity.controller');
const v = require('./celebrity.validation');
const { authenticate } = require('../../middlewares/authMiddleware');
const { authenticateAdmin, requireSuperAdmin } = require('../../middlewares/adminAuthMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');

// App: follow celebrities and send them message / collaboration requests.
// Mounted at /celebrities.
const router = Router();

// Before /:id so "requests" isn't read as a celebrity id.
router.get('/requests/mine', authenticate, validateRequest({ query: v.myRequestsQuery }), controller.myRequests);
router.post('/requests/:requestId/cancel', authenticate, validateRequest({ params: v.requestIdParam }), controller.cancelRequest);

router.get('/:id/follow', authenticate, validateRequest({ params: v.celebrityIdParam }), controller.followStatus);
router.post('/:id/follow', authenticate, validateRequest({ params: v.celebrityIdParam }), controller.follow);
router.delete('/:id/follow', authenticate, validateRequest({ params: v.celebrityIdParam }), controller.unfollow);
router.post(
  '/:id/requests',
  authenticate,
  validateRequest({ params: v.celebrityIdParam, body: v.createRequest }),
  controller.createRequest,
);

// Admin: the Digitag team works the request queue. Mounted at /admin, auth per
// route (a router-level authenticateAdmin would also catch /admin/login).
const adminRouter = Router();
adminRouter.get('/celebrity-requests', authenticateAdmin, validateRequest({ query: v.adminListQuery }), controller.adminList);
adminRouter.patch(
  '/celebrity-requests/:requestId',
  authenticateAdmin,
  requireSuperAdmin,
  validateRequest({ params: v.requestIdParam, body: v.adminUpdate }),
  controller.adminUpdate,
);

module.exports = { router, adminRouter };
