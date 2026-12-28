const { Router } = require('express');

const authRoutes = require('../modules/auth/auth.route');
const adminRoutes = require('../modules/admin/admin.route');
const categoryRoutes = require('../modules/categories/category.route');
const userRoutes = require('../modules/users/user.route');
const creatorRoutes = require('../modules/creators/creator.route');
const freelancerRoutes = require('../modules/freelancers/freelancer.route');
const postRoutes = require('../modules/posts/post.route');
const feedRoutes = require('../modules/feeds/feed.route');
const uploadRoutes = require('../modules/uploads/upload.route');
const collaborationRoutes = require('../modules/collaborations/collaboration.route');
const conversationRoutes = require('../modules/conversations/conversation.route');
const followRoutes = require('../modules/follows/follow.route');
const matchRoutes = require('../modules/matches/match.route');
const gigRoutes = require('../modules/gigs/gig.route');
const appIconRoutes = require('../modules/appIcons/appIcons.route');
const shortlistRoutes = require('../modules/shortlist/shortlist.route');
const blockRoutes = require('../modules/blocks/block.route');
const reportRoutes = require('../modules/reports/report.route');
const searchRoutes = require('../modules/search/search.route');
const instagramRoutes = require('../modules/instagram/instagram.route');
const emailVerificationRoutes = require('../modules/email-verifications/emailVerification.route');
const socialVerificationRoutes = require('../modules/social-verifications/socialVerification.route');
const callRoutes = require('../modules/calls/calls.route');
const subscriptionRoutes = require('../modules/subscriptions/subscription.route');
const subscriptionWebhookRoutes = require('../modules/subscriptions/subscription.webhook.route');
const notificationRoutes = require('../modules/notifications/notification.route');
const waitlistRoutes = require('../modules/waitlist/waitlist.route');
const eventRegistrationRoutes = require('../modules/eventRegistrations/eventRegistration.route');
const brandRoutes = require('../modules/brands/brand.route');
const brandCatalogRoutes = require('../modules/brands/brandCatalog.route');
const brandRequirementRoutes = require('../modules/brandRequirements/brandRequirement.route');
const channelRoutes = require('../modules/channels/channel.route');
const adRequestRoutes = require('../modules/ad-requests/adRequest.route');
const crmRoutes = require('../modules/crm/crm.route');
const brandAdminRoutes = require('../modules/brand-admin/brandAdmin.route');
const celebrityApplicationRoutes = require('../modules/celebrity-applications/celebrityApplication.route');
const celebrityRoutes = require('../modules/celebrities/celebrity.route');
const reviewRoutes = require('../modules/reviews/review.route');
const creatorOnboardingRoutes = require('../modules/creatorOnboarding/creatorOnboarding.route');
const adSurveyRoutes = require('../modules/adSurvey/adSurvey.route');
const webStoreRoutes = require('../modules/webStore/webStore.route');
const teamConnectRoutes = require('../modules/teamConnect/teamConnect.route');
const env = require('../config/env');
const { prisma } = require('../config/db');
const cache = require('../services/cache/cache.service');
const { optionalAuth } = require('../middlewares/authMiddleware');

const router = Router();

// Liveness — the load balancer's health check. Deliberately checks nothing
// external: a database blip must not make every server look unhealthy at
// once and get them all pulled from the load balancer.
router.get('/health', (_req, res) => {
  res.json({ success: true, service: 'digitag-api', time: new Date().toISOString() });
});

// Readiness — for external monitoring and alarms. Reports whether the
// database and Redis answer; 503 when a required one doesn't. Redis is only
// required where it backs the shared rate limits (RATE_LIMIT_STORE=redis).
const READY_CHECK_TIMEOUT_MS = 3000;
const withTimeout = (promise) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(false), READY_CHECK_TIMEOUT_MS))]);

router.get('/health/ready', async (_req, res) => {
  const [database, redis] = await Promise.all([
    withTimeout(prisma.$queryRaw`SELECT 1`.then(() => true, () => false)),
    withTimeout(cache.ping()),
  ]);
  const redisRequired = env.RATE_LIMIT.store === 'redis';
  const ready = database && (redis || !redisRequired);
  res.status(ready ? 200 : 503).json({
    success: ready,
    service: 'digitag-api',
    checks: { database, redis },
    time: new Date().toISOString(),
  });
});

// Remote flags the app reads on launch — a fast, no-deploy way to show/hide
// whole feature surfaces (currently just Premium) without an app-store build.
// A reviewer account (see PREMIUM_REVIEWER_PHONE_NUMBERS) always sees it on,
// regardless of the global flag — Apple's App Review needs to be able to
// test the subscription at any point during their (unpredictable-length)
// review, without exposing it to real users the whole time it's pending.
router.get('/config', optionalAuth, (req, res) => {
  const isReviewer = req.user && env.PREMIUM_REVIEWER_PHONE_NUMBERS.includes(req.user.mobileNumber);
  res.json({ success: true, data: { premiumEnabled: env.PREMIUM_ENABLED || Boolean(isReviewer) } });
});

router.use('/auth', authRoutes);
// Brand-side admin pages (brands approval, YouTube channels, ad types,
// celebrities). Before /admin because the admin router authenticates every
// request that reaches it; this one authenticates per route.
router.use('/admin', appIconRoutes.adminRouter);
router.use('/admin', brandAdminRoutes);
router.use('/admin', celebrityApplicationRoutes.adminRouter);
router.use('/admin', celebrityRoutes.adminRouter);
router.use('/admin', adminRoutes);
router.use('/categories', categoryRoutes);
router.use('/users', userRoutes);
router.use('/creators', creatorRoutes);
router.use('/freelancers', freelancerRoutes);
router.use('/posts', postRoutes);
router.use('/feed', feedRoutes);
router.use('/uploads', uploadRoutes);
router.use('/collaborations', collaborationRoutes);
router.use('/reviews', reviewRoutes);
router.use('/conversations', conversationRoutes);
router.use('/follows', followRoutes);
router.use('/matches', matchRoutes);
router.use('/gigs', gigRoutes);
router.use('/app-icons', appIconRoutes.publicRouter);
router.use('/shortlist', shortlistRoutes);
router.use('/blocks', blockRoutes);
router.use('/reports', reportRoutes);
router.use('/search', searchRoutes);
router.use('/instagram', instagramRoutes);
router.use('/email-verifications', emailVerificationRoutes);
router.use('/social-verifications', socialVerificationRoutes);
router.use('/calls', callRoutes);
router.use('/subscriptions', subscriptionRoutes);
router.use('/webhooks', subscriptionWebhookRoutes);
router.use('/notifications', notificationRoutes);
router.use('/waitlist', waitlistRoutes);
router.use('/event-registrations', eventRegistrationRoutes);
router.use('/brands', brandRoutes);
router.use('/brand-requirements', brandRequirementRoutes);
router.use('/channels', channelRoutes);
router.use('/ad-requests', adRequestRoutes);
router.use('/crm', crmRoutes);
router.use('/celebrity-applications', celebrityApplicationRoutes.publicRouter);
router.use('/celebrities', celebrityRoutes.router);
router.use(brandCatalogRoutes);
router.use('/creator-onboarding', creatorOnboardingRoutes);
router.use('/ad-surveys', adSurveyRoutes);
router.use('/web-store', webStoreRoutes);
router.use('/integrations', teamConnectRoutes);

module.exports = router;
