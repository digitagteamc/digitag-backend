require('dotenv').config();

const required = (key, fallback = undefined) => {
  const value = process.env[key] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required env var: ${key}`);
  }
  return value;
};

const optional = (key, fallback = '') => process.env[key] ?? fallback;

const toInt = (value, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

const env = {
  NODE_ENV: optional('NODE_ENV', 'development'),
  PORT: toInt(process.env.PORT, 5000),
  API_PREFIX: optional('API_PREFIX', '/api/v1'),
  CORS_ORIGIN: optional('CORS_ORIGIN', '*'),

  DATABASE_URL: required('DATABASE_URL'),
  // Per process. Production runs several processes on several servers, so the
  // total (servers × processes × limit) must stay under the database's
  // max_connections — set it explicitly there (10 is the planned value).
  DB_CONNECTION_LIMIT: toInt(process.env.DB_CONNECTION_LIMIT, 20),

  REDIS_HOST: optional('REDIS_HOST', '127.0.0.1'),
  REDIS_PORT: toInt(process.env.REDIS_PORT, 6379),
  // Managed Redis (ElastiCache) requires TLS and an AUTH token.
  REDIS_TLS: optional('REDIS_TLS') === 'true',
  REDIS_PASSWORD: optional('REDIS_PASSWORD'),

  JWT_ACCESS_SECRET: required('JWT_ACCESS_SECRET', 'dev_access_secret'),
  JWT_REFRESH_SECRET: required('JWT_REFRESH_SECRET', 'dev_refresh_secret'),
  JWT_ACCESS_EXPIRES_IN: optional('JWT_ACCESS_EXPIRES_IN', '15m'),
  JWT_REFRESH_EXPIRES_IN: optional('JWT_REFRESH_EXPIRES_IN', '30d'),

  OTP_PROVIDER: optional('OTP_PROVIDER', 'mock'),
  OTP_LENGTH: toInt(process.env.OTP_LENGTH, 6),
  OTP_EXPIRY_MINUTES: toInt(process.env.OTP_EXPIRY_MINUTES, 5),
  OTP_MAX_ATTEMPTS: toInt(process.env.OTP_MAX_ATTEMPTS, 5),
  OTP_RESEND_COOLDOWN_SECONDS: toInt(process.env.OTP_RESEND_COOLDOWN_SECONDS, 30),
  TEST_PHONE_NUMBERS: optional('TEST_PHONE_NUMBERS', ''),

  TWILIO: {
    accountSid: optional('TWILIO_ACCOUNT_SID'),
    authToken: optional('TWILIO_AUTH_TOKEN'),
    phoneNumber: optional('TWILIO_PHONE_NUMBER'),
  },

  MSG91: {
    authKey: optional('MSG91_AUTH_KEY'),
    templateId: optional('MSG91_TEMPLATE_ID'),
    senderId: optional('MSG91_SENDER_ID'),
  },

  FIREBASE_PROJECT_ID: optional('FIREBASE_PROJECT_ID'),
  FIREBASE_CLIENT_EMAIL: optional('FIREBASE_CLIENT_EMAIL'),
  FIREBASE_PRIVATE_KEY: optional('FIREBASE_PRIVATE_KEY'),

  AWS: {
    region: optional('AWS_REGION', 'ap-south-1'),
    accessKeyId: optional('AWS_ACCESS_KEY_ID'),
    secretAccessKey: optional('AWS_SECRET_ACCESS_KEY'),
    bucket: optional('AWS_S3_BUCKET'),
    publicUrl: optional('AWS_S3_PUBLIC_URL'),
    signedUrlExpiresIn: toInt(process.env.AWS_S3_SIGNED_URL_EXPIRES_IN, 900),
  },

  RATE_LIMIT: {
    windowMs: toInt(process.env.RATE_LIMIT_WINDOW_MS, 60 * 1000), // 1-minute window
    max: toInt(process.env.RATE_LIMIT_MAX, 120),                   // 120 req/min per IP
    otpMax: toInt(process.env.OTP_RATE_LIMIT_MAX, 3),              // 3 OTP sends/min
    emailOtpMax: toInt(process.env.EMAIL_OTP_RATE_LIMIT_MAX, 3),   // 3 email OTP sends/min
    // 'redis' shares counters across every API process (required once more
    // than one process serves traffic); 'memory' keeps them per process.
    store: optional('RATE_LIMIT_STORE', 'memory'),
  },

  LOG_LEVEL: optional('LOG_LEVEL', 'info'),

  // Error monitoring (no-op when unset)
  SENTRY_DSN: optional('SENTRY_DSN'),

  // Instagram DM Verification
  INSTAGRAM_VERIFY_TOKEN: optional('INSTAGRAM_VERIFY_TOKEN', 'digitag_ig_verify_token'),
  INSTAGRAM_APP_SECRET: optional('INSTAGRAM_APP_SECRET'),
  INSTAGRAM_ACCESS_TOKEN: optional('INSTAGRAM_ACCESS_TOKEN'),
  INSTAGRAM_BUSINESS_ACCOUNT_ID: optional('INSTAGRAM_BUSINESS_ACCOUNT_ID'),
  INSTAGRAM_PAGE_TOKEN: optional('INSTAGRAM_PAGE_TOKEN'), // EAA... Facebook Page token for Business Discovery API
  DIGITAG_INSTAGRAM_USERNAME: optional('DIGITAG_INSTAGRAM_USERNAME', 'digitag.official'),
  // Set only on production — mirrors every incoming Instagram webhook event
  // to this URL (the dev server) so DM-based verification can be tested
  // live on dev too, since Meta only allows one registered webhook URL per
  // app. Left unset everywhere else so nothing tries to forward anywhere.
  INSTAGRAM_WEBHOOK_FORWARD_URL: optional('INSTAGRAM_WEBHOOK_FORWARD_URL'),

  // YouTube / Facebook OAuth verification
  SOCIAL_OAUTH_REDIRECT_URI: optional('SOCIAL_OAUTH_REDIRECT_URI'), // e.g. https://api.digitag.app/api/v1/social-verifications/callback
  APP_DEEP_LINK_URL: optional('APP_DEEP_LINK_URL', 'digitag://social-verify'),
  GOOGLE_OAUTH_CLIENT_ID: optional('GOOGLE_OAUTH_CLIENT_ID'),
  GOOGLE_OAUTH_CLIENT_SECRET: optional('GOOGLE_OAUTH_CLIENT_SECRET'),
  // Server key for the public YouTube Data API (channels.list by id): refreshes verified channels' subscriber counts.
  YOUTUBE_API_KEY: optional('YOUTUBE_API_KEY'),
  FACEBOOK_APP_ID: optional('FACEBOOK_APP_ID'),
  FACEBOOK_APP_SECRET: optional('FACEBOOK_APP_SECRET'),
  FACEBOOK_LOGIN_CONFIG_ID: optional('FACEBOOK_LOGIN_CONFIG_ID'), // required for "Facebook Login for Business" apps
  // Off by default — pages_show_list needs its own Meta App Review before it
  // works for anyone but app admins/testers. Flip to 'true' once approved.
  FACEBOOK_PAGES_ENABLED: optional('FACEBOOK_PAGES_ENABLED') === 'true',

  // Team Connect (runs the work for website package / service buyers). Unset = off.
  // TEAMC_WEBHOOK_URL gets each purchase.paid, signed with TEAMC_WEBHOOK_SECRET; Team Connect
  // reads purchases back with TEAMC_SERVER_KEY. The secrets must match Team Connect's
  // DIGITAG_WEBHOOK_SECRET and DIGITAG_SERVER_KEY.
  TEAM_CONNECT: {
    webhookUrl: optional('TEAMC_WEBHOOK_URL'),
    webhookSecret: optional('TEAMC_WEBHOOK_SECRET'),
    serverKey: optional('TEAMC_SERVER_KEY'),
    // Plans and prices come from here (Team Connect → Creators → Plans).
    catalogUrl: optional('TEAMC_CATALOG_URL'),
  },

  // Agora
  AGORA_APP_ID: optional('AGORA_APP_ID'),
  AGORA_APP_CERTIFICATE: optional('AGORA_APP_CERTIFICATE'),

  RAZORPAY: {
    keyId: optional('RAZORPAY_KEY_ID'),
    keySecret: optional('RAZORPAY_KEY_SECRET'),
    planId: optional('RAZORPAY_PLAN_ID'),
    webhookSecret: optional('RAZORPAY_WEBHOOK_SECRET'),
  },

  // iOS In-App Purchase (StoreKit) — from an App Store Connect API key
  // (Users and Access > Integrations > In-App Purchase), scoped to this app.
  // APPLE_PRIVATE_KEY is the .p8 file's contents (keep the \n-escaped PEM
  // format, same convention as FIREBASE_PRIVATE_KEY below).
  APPLE: {
    issuerId: optional('APPLE_ISSUER_ID'),
    keyId: optional('APPLE_KEY_ID'),
    privateKey: optional('APPLE_PRIVATE_KEY'),
    bundleId: optional('APPLE_BUNDLE_ID'),
    // 'true' while testing against sandbox purchases (TestFlight/Xcode),
    // switch to 'false' once real App Store purchases are live.
    sandbox: optional('APPLE_IAP_SANDBOX') !== 'false',
  },

  // PushKit VoIP push (iOS incoming calls) — a "VoIP Services" key from
  // Apple Developer > Certificates, Identifiers & Profiles > Keys, separate
  // from the IAP key above. APPLE_VOIP_PRIVATE_KEY is that key's .p8 file
  // contents (same \n-escaped PEM convention as APPLE_PRIVATE_KEY). Left
  // unconfigured until that key exists — incoming calls just fall back to
  // the existing FCM-based ringing push until then.
  APPLE_VOIP: {
    keyId: optional('APPLE_VOIP_KEY_ID'),
    teamId: optional('APPLE_VOIP_TEAM_ID'),
    privateKey: optional('APPLE_VOIP_PRIVATE_KEY'),
    bundleId: optional('APPLE_VOIP_BUNDLE_ID'),
    production: optional('APPLE_VOIP_PRODUCTION') === 'true',
  },

  // Email verification (signup) — EMAIL_PROVIDER stays 'mock' (logs the code,
  // no real send) until a real provider is configured. 'resend' needs
  // RESEND_API_KEY; 'ses' reuses the AWS.region/accessKeyId/secretAccessKey
  // above (same account as S3) plus its own verified sending identity.
  EMAIL_PROVIDER: optional('EMAIL_PROVIDER', 'mock'),
  EMAIL_FROM: optional('EMAIL_FROM', 'DigiTag <verify@thedigitag.ai>'),
  RESEND_API_KEY: optional('RESEND_API_KEY'),
  // Comma-separated addresses that get operational alerts (e.g. the Instagram
  // verification token stopped working). Empty = alerts go to logs + Sentry only.
  ALERT_EMAILS: optional('ALERT_EMAILS', ''),
  EMAIL_OTP_LENGTH: toInt(process.env.EMAIL_OTP_LENGTH, 6),
  EMAIL_OTP_EXPIRY_MINUTES: toInt(process.env.EMAIL_OTP_EXPIRY_MINUTES, 10),
  EMAIL_OTP_MAX_ATTEMPTS: toInt(process.env.EMAIL_OTP_MAX_ATTEMPTS, 5),
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS: toInt(process.env.EMAIL_OTP_RESEND_COOLDOWN_SECONDS, 30),

  // Public website root — used to build shareable links (e.g. an event
  // ticket URL) that get embedded in a QR code / sent over WhatsApp.
  WEBSITE_URL: optional('WEBSITE_URL', 'https://thedigitag.ai'),
  // Public API root — needed separately from WEBSITE_URL because the QR
  // image itself is served by this API (GET /event-registrations/:code/qr.png),
  // not the website, and AiSensy needs a directly fetchable HTTPS URL for it.
  API_PUBLIC_URL: optional('API_PUBLIC_URL', 'https://api.thedigitag.ai/api/v1'),

  // AiSensy (WhatsApp Business Solution Provider) — event ticket sends.
  // Blank until a template is created + approved in the AiSensy dashboard;
  // whatsapp.service.js no-ops with a log line until both are set.
  AISENSY_API_KEY: optional('AISENSY_API_KEY'),
  AISENSY_CAMPAIGN_NAME: optional('AISENSY_CAMPAIGN_NAME'),
  // TeamC alerts when an Agency shortlists someone. Email goes out whenever
  // Resend is configured; WhatsApp only once an AiSensy campaign for the
  // (Meta-approved) intro template exists and its name is set here.
  TEAMC_ALERT_EMAIL: optional('TEAMC_ALERT_EMAIL', 'support@thedigitag.ai'),
  TEAMC_ALERT_WHATSAPP: optional('TEAMC_ALERT_WHATSAPP', '917680805720'),
  AISENSY_INTRO_CAMPAIGN_NAME: optional('AISENSY_INTRO_CAMPAIGN_NAME'),

  // Remote kill switch for the whole Premium surface (Upgrade button, Who
  // Viewed My Profile, Boost) — the app reads this from GET /config on
  // launch, so toggling it is just an env change + restart here, never an
  // app-store build. Defaults OFF; flip to 'true' when ready to launch.
  PREMIUM_ENABLED: optional('PREMIUM_ENABLED') === 'true',
  // Accounts that always see Premium regardless of the flag above — lets
  // Apple's App Review reviewer test the subscription (they log in with one
  // of these numbers) while it stays hidden from every real user for the
  // entire review window, however long that takes. Comma-separated, no
  // leading +91 (matches how mobileNumber is stored).
  PREMIUM_REVIEWER_PHONE_NUMBERS: optional('PREMIUM_REVIEWER_PHONE_NUMBERS', '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean),
};

env.isProduction = env.NODE_ENV === 'production';
env.isDevelopment = env.NODE_ENV === 'development';
env.isTest = env.NODE_ENV === 'test';

// Production boot guards. The JWT secrets above fall back to well-known dev
// values so local setups work with no .env — on a production server that
// fallback would let anyone mint valid access tokens, so refuse to start.
const DEV_SECRETS = new Set(['dev_access_secret', 'dev_refresh_secret']);
function assertProductionConfig(e) {
  if (!e.isProduction) return [];
  const problems = [];
  const warnings = [];
  for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    if (DEV_SECRETS.has(e[key])) problems.push(`${key} is unset (using the public dev default)`);
    else if (String(e[key]).length < 32) warnings.push(`${key} is shorter than 32 characters`);
  }
  if (e.JWT_ACCESS_SECRET === e.JWT_REFRESH_SECRET) {
    warnings.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET are identical');
  }
  if (problems.length) {
    throw new Error(`Refusing to start in production:\n- ${problems.join('\n- ')}`);
  }
  // Not fatal, but each of these silently weakens a control in production.
  if (e.RATE_LIMIT.store !== 'redis') warnings.push('RATE_LIMIT_STORE is not "redis": rate limits are counted per process, not per server fleet');
  if (e.CORS_ORIGIN === '*') warnings.push('CORS_ORIGIN is "*": any website origin is accepted');
  if (String(e.OTP_PROVIDER).toLowerCase() === 'mock') warnings.push('OTP_PROVIDER is "mock": /auth/send-otp delivers no SMS');
  return warnings;
}

env.configWarnings = assertProductionConfig(env);
env.assertProductionConfig = assertProductionConfig;

module.exports = env;
