const { Router } = require('express');
const { createRateLimiter } = require('../../utils/rateLimiter');
const controller = require('./admin.controller');
const { authenticateAdmin, requireSuperAdmin } = require('../../middlewares/adminAuthMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { uploadImage } = require('../../middlewares/uploadMiddleware');
const v = require('./admin.validation');
const creatorOnboardingSchemas = require('../creatorOnboarding/creatorOnboarding.validation');
const adSurveySchemas = require('../adSurvey/adSurvey.validation');
const webStoreSchemas = require('../webStore/webStore.validation');

const router = Router();

const adminLoginLimiter = createRateLimiter('admin-login', {
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many login attempts. Try again later.' },
});

// ─── Public ───────────────────────────────────────────────────────────────────
// POST /admin/login — returns { token, admin } directly, or { requiresTwoFactor: true, tempToken } if 2FA is on
router.post('/login', adminLoginLimiter, validateRequest({ body: v.login }), controller.login);
// POST /admin/2fa/verify-login — exchange tempToken + TOTP code for a real session
router.post('/2fa/verify-login', adminLoginLimiter, validateRequest({ body: v.verifyTwoFactorLogin }), controller.verifyTwoFactorLogin);

// ─── Protected (admin JWT required for all routes below) ──────────────────────
router.use(authenticateAdmin);

// Two-factor self-service (any admin, for their own account)
// POST /admin/2fa/setup — generates a secret + QR code
router.post('/2fa/setup', controller.setupTwoFactor);
// POST /admin/2fa/enable — confirm with a code to turn it on
router.post('/2fa/enable', validateRequest({ body: v.twoFactorCode }), controller.enableTwoFactor);
// POST /admin/2fa/disable
router.post('/2fa/disable', adminLoginLimiter, validateRequest({ body: v.twoFactorCode }), controller.disableTwoFactor);

// Team management — Super Admin only
// GET /admin/team
router.get('/team', requireSuperAdmin, controller.getAdmins);
// POST /admin/team
router.post('/team', requireSuperAdmin, validateRequest({ body: v.createAdmin }), controller.createAdmin);
// PATCH /admin/team/:id
router.patch('/team/:id', requireSuperAdmin, validateRequest({ params: v.idParam, body: v.updateAdmin }), controller.updateAdmin);

// Dashboard
// GET /admin/stats?from=&to=
router.get('/stats', validateRequest({ query: v.statsQuery }), controller.getStats);
// GET /admin/stats/categories — completed Creator/Freelancer profiles grouped by category
router.get('/stats/categories', controller.getCategoryBreakdown);
// GET /admin/signup-funnel — where/when signups drop off, bucketed into 5-hour IST windows
router.get('/signup-funnel', controller.getSignupFunnel);
// GET /admin/signup-funnel/users?from=&to=&role= — the individual users behind those buckets
router.get('/signup-funnel/users', validateRequest({ query: v.droppedOffUsersQuery }), controller.getDroppedOffUsers);
// GET /admin/revenue — Super Admin only (financial data)
router.get('/revenue', requireSuperAdmin, controller.getRevenueStats);

// Users — specific paths before /:id so they aren't swallowed by the param route
// GET /admin/users/export.csv — Super Admin only (PII export)
router.get('/users/export.csv', requireSuperAdmin, controller.exportUsersCsv);
// POST /admin/users/bulk-suspend
router.post('/users/bulk-suspend', requireSuperAdmin, validateRequest({ body: v.bulkUserIds }), controller.bulkSuspendUsers);
// GET /admin/users?page=&limit=&search=&role=&status=
router.get('/users', validateRequest({ query: v.listQuery }), controller.getUsers);
// GET /admin/users/:id
router.get('/users/:id', validateRequest({ params: v.idParam }), controller.getUser);
// GET /admin/users/:id/followers?page=&limit=
router.get('/users/:id/followers', validateRequest({ params: v.idParam }), controller.getUserFollowers);
// GET /admin/users/:id/following?page=&limit=
router.get('/users/:id/following', validateRequest({ params: v.idParam }), controller.getUserFollowing);
// POST /admin/users/:id/suspend — Super Admin only (account-level trust & safety action)
router.post('/users/:id/suspend', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.suspendUser);
// POST /admin/users/:id/unsuspend
router.post('/users/:id/unsuspend', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.unsuspendUser);
// DELETE /admin/users/:id
router.delete('/users/:id', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.deleteUser);

// Creators
// GET /admin/creators?page=&limit=&search=
router.get('/creators', validateRequest({ query: v.listQuery }), controller.getCreators);

// Freelancers
// GET /admin/freelancers?page=&limit=&search=
router.get('/freelancers', validateRequest({ query: v.listQuery }), controller.getFreelancers);

// Posts
// POST /admin/posts/bulk-action  { postIds, action }
router.post('/posts/bulk-action', validateRequest({ body: v.bulkPostAction }), controller.bulkModeratePosts);
// GET /admin/posts?page=&limit=&search=&role=&status=
router.get('/posts', validateRequest({ query: v.postListQuery }), controller.getPosts);
// POST /admin/posts/:id/hide
router.post('/posts/:id/hide', validateRequest({ params: v.idParam }), controller.hidePost);
// POST /admin/posts/:id/restore
router.post('/posts/:id/restore', validateRequest({ params: v.idParam }), controller.restorePost);
// POST /admin/posts/:id/approve
router.post('/posts/:id/approve', validateRequest({ params: v.idParam }), controller.approvePost);
// DELETE /admin/posts/:id
router.delete('/posts/:id', validateRequest({ params: v.idParam }), controller.deletePost);

// Collaborations
// GET /admin/collaborations?page=&limit=&status=
router.get('/collaborations', validateRequest({ query: v.collabListQuery }), controller.getCollaborations);

// Chats
// GET /admin/chats?page=&limit=&search=
router.get('/chats', validateRequest({ query: v.listQuery }), controller.getChats);

// Reports
// GET /admin/reports/sla — average pending age + resolution time
router.get('/reports/sla', controller.getReportSla);
// GET /admin/reports?page=&limit=&status=&type=
router.get('/reports', validateRequest({ query: v.reportListQuery }), controller.getReports);
// PATCH /admin/reports/:id  { status: "reviewed" | "dismissed" }
router.patch('/reports/:id', validateRequest({ params: v.idParam, body: v.reviewReport }), controller.updateReport);

// Blocks
// GET /admin/blocks?page=&limit=
router.get('/blocks', validateRequest({ query: v.blockListQuery }), controller.getBlocks);

// Subscriptions — financial data, Super Admin only
// GET /admin/subscriptions?page=&limit=&search=&status=
router.get('/subscriptions', requireSuperAdmin, validateRequest({ query: v.subscriptionListQuery }), controller.getSubscriptions);
// POST /admin/subscriptions/:id/grant — manual override, does not touch Razorpay
router.post('/subscriptions/:id/grant', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.grantPremium);
// POST /admin/subscriptions/:id/revoke
router.post('/subscriptions/:id/revoke', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.revokePremium);

// Categories
// GET /admin/categories?page=&limit=&search=
router.get('/categories', validateRequest({ query: v.categoryListQuery }), controller.getCategories);
// POST /admin/categories — Super Admin only (structural change, affects the whole app's taxonomy)
router.post('/categories', requireSuperAdmin, validateRequest({ body: v.createCategory }), controller.createCategory);
// PATCH /admin/categories/:id
router.patch('/categories/:id', requireSuperAdmin, validateRequest({ params: v.idParam, body: v.updateCategory }), controller.updateCategory);

// Broadcast — Super Admin only (reaches every user's device at once)
// POST /admin/uploads/image  multipart 'image' — returns { url } to include as
// the broadcast's imageUrl. Separate from /uploads/image (that one is gated by
// the regular user JWT middleware, which an admin session doesn't carry).
router.post('/uploads/image', requireSuperAdmin, uploadImage({ prefix: 'broadcasts' }).single('image'), controller.uploadBroadcastImage);
// POST /admin/broadcast  { title, body, target }
router.post('/broadcast', requireSuperAdmin, validateRequest({ body: v.broadcast }), controller.broadcast);
// GET /admin/broadcasts/pending — approval queue (before /:id-shaped routes below)
router.get('/broadcasts/pending', requireSuperAdmin, controller.getPendingBroadcasts);
// POST /admin/broadcasts/:id/approve
router.post('/broadcasts/:id/approve', requireSuperAdmin, validateRequest({ params: v.idParam }), controller.approveBroadcast);
// POST /admin/broadcasts/:id/reject  { reason? }
router.post('/broadcasts/:id/reject', requireSuperAdmin, validateRequest({ params: v.idParam, body: v.rejectBroadcast }), controller.rejectBroadcast);
// GET /admin/broadcasts?page=&limit=&target=&status= — history list
router.get('/broadcasts', requireSuperAdmin, validateRequest({ query: v.broadcastListQuery }), controller.getBroadcasts);

// Activity Logs
// GET /admin/activity-logs?page=&limit=
router.get('/activity-logs', validateRequest({ query: v.listQuery }), controller.getActivityLogs);

// Event registrations (celebrity meet etc.)
// GET /admin/event-registrations?eventSlug=&search=&checkedIn=&page=&limit=
router.get('/event-registrations', validateRequest({ query: v.eventRegistrationListQuery }), controller.getEventRegistrations);
// POST /admin/event-registrations/checkin  { ticketCode } — staff QR scan check-in
router.post('/event-registrations/checkin', validateRequest({ body: v.eventRegistrationCheckin }), controller.checkinEventRegistration);

// Creator onboarding form submissions (website /creator-onboarding-frm1)
// GET /admin/creator-onboarding?search=&page=&limit=
router.get('/creator-onboarding', validateRequest({ query: creatorOnboardingSchemas.listQuery }), controller.getCreatorOnboardings);

// Ad lead surveys (website /harsha-ad-survey)
// GET /admin/ad-surveys?survey=&search=&page=&limit=
router.get('/ad-surveys', validateRequest({ query: adSurveySchemas.listQuery }), controller.getAdSurveyResponses);
// GET /admin/ad-surveys/export.csv?survey=&search= — Super Admin only (PII export, same as users)
router.get('/ad-surveys/export.csv', requireSuperAdmin, validateRequest({ query: adSurveySchemas.exportQuery }), controller.exportAdSurveyCsv);

// Website package / service purchases (Razorpay one-time orders, /subscription page)
// GET /admin/web-purchases?status=&itemType=&search=&page=&limit=
router.get('/web-purchases', validateRequest({ query: webStoreSchemas.adminListQuery }), controller.getWebPurchases);
// GET /admin/web-purchases/export.csv — Super Admin only (customer PII + revenue)
router.get('/web-purchases/export.csv', requireSuperAdmin, validateRequest({ query: webStoreSchemas.adminExportQuery }), controller.exportWebPurchasesCsv);

// System health (admin panel warning banner)
// GET /admin/system-health · POST /admin/system-health/instagram/check
router.get('/system-health', controller.getSystemHealth);
router.post('/system-health/instagram/check', controller.checkInstagramToken);

module.exports = router;
