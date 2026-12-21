// Every route behind an auth middleware must reject requests with no token, a
// garbage token, a refresh token presented as an access token, or a token
// signed with the wrong secret — with 401, before any validation or DB work.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startServer, listRoutes } = require('../helpers/app');

const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';
const fill = (path) => path.replace(/:[A-Za-z_]+/g, SAMPLE_ID);

let server;
before(async () => { server = await startServer(); });
after(async () => {
  await server.close();
  await require('../../src/services/cache/cache.service').disconnect();
});

const guarded = listRoutes().filter((r) => r.guarded);

// The intentionally public surface. Adding a public route means adding it here
// on purpose — a route that silently loses its auth middleware fails this test.
const PUBLIC = new Set([
  'GET /',
  'GET /api/v1/health',
  'GET /api/v1/health/ready',
  'POST /api/v1/auth/send-otp',
  'POST /api/v1/auth/verify-otp',
  'POST /api/v1/auth/verify-firebase',
  'POST /api/v1/auth/refresh-token',
  'POST /api/v1/auth/logout',
  'POST /api/v1/admin/login',
  'POST /api/v1/admin/2fa/verify-login',
  'GET /api/v1/categories/',
  'GET /api/v1/categories/:id',
  'GET /api/v1/users/public/:tagId',
  'GET /api/v1/instagram/webhook',
  'POST /api/v1/instagram/webhook',
  'GET /api/v1/social-verifications/callback/:platform',
  'POST /api/v1/webhooks/razorpay',
  'POST /api/v1/webhooks/apple',
  'GET /api/v1/event-registrations/:ticketCode',
  'GET /api/v1/event-registrations/:ticketCode/qr.png',
  'POST /api/v1/event-registrations/:ticketCode/resend-whatsapp',
  'POST /api/v1/crm/login',
  'POST /api/v1/crm/signup', // public "List your channel" form; channel stays hidden until TeamC approves
  'POST /api/v1/celebrity-applications/',
  // Website (merged from main): Firebase-token login/signup, public rate-limited forms, store catalog
  'POST /api/v1/auth/web-login',
  'POST /api/v1/auth/web-signup',
  'POST /api/v1/creator-onboarding/',
  'POST /api/v1/ad-surveys/',
  'GET /api/v1/web-store/catalog',
  // Team Connect server-to-server API: guarded by the X-Server-Key header, not a user token
  'GET /api/v1/integrations/purchases',
  'GET /api/v1/integrations/users',
  'GET /api/v1/integrations/users/:id',
]);

test('route inventory is non-trivial', () => {
  assert.ok(listRoutes().length > 200, 'expected the full route table to load');
  assert.ok(guarded.length > 150, `expected most routes to be guarded, got ${guarded.length}`);
});

test('only the known public routes lack authentication (or optional auth)', () => {
  const { app } = require('../helpers/app');
  const optional = new Set();
  // Routes using optionalAuth serve guests on purpose; collect them so they are not reported.
  (function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) {
        if (layer.route.stack.some((s) => s.name === 'optionalAuth')) {
          for (const m of Object.keys(layer.route.methods)) optional.add(`${m.toUpperCase()} ${prefix}${layer.route.path}`);
        }
      } else if (layer.name === 'router' && layer.handle.stack) {
        const p = layer.regexp.fast_slash ? '' : layer.regexp.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/').replace(/^\^/, '');
        walk(layer.handle.stack, prefix + p);
      }
    }
  })(app._router.stack, '');
  const unexpected = listRoutes()
    .filter((r) => !r.guarded)
    .map((r) => `${r.method} ${r.path}`)
    .filter((k) => !PUBLIC.has(k) && !optional.has(k));
  assert.deepEqual(unexpected, [], `unauthenticated routes not on the public allowlist:\n${unexpected.join('\n')}`);
});

const badTokens = {
  'no token': null,
  'malformed token': 'not-a-jwt',
  'wrong secret': jwt.sign({ sub: SAMPLE_ID, type: 'access', role: 'CREATOR' }, 'some-other-secret'),
  'expired token': jwt.sign({ sub: SAMPLE_ID, type: 'access', role: 'CREATOR', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_ACCESS_SECRET),
  'refresh token used as access token': jwt.sign({ sub: SAMPLE_ID, type: 'refresh', jti: SAMPLE_ID }, process.env.JWT_ACCESS_SECRET),
  'alg=none token': `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: SAMPLE_ID, type: 'access' })).toString('base64url')}.`,
};

for (const [label, token] of Object.entries(badTokens)) {
  test(`every guarded route returns 401 for: ${label}`, async () => {
    const failures = [];
    for (const r of guarded) {
      const headers = { 'content-type': 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(server.url + fill(r.path), {
        method: r.method,
        headers,
        body: ['GET', 'HEAD'].includes(r.method) ? undefined : '{}',
      });
      if (res.status !== 401) failures.push(`${r.method} ${r.path} → ${res.status}`);
      await res.arrayBuffer();
    }
    assert.deepEqual(failures, [], `routes that did not reject (${label}):\n${failures.join('\n')}`);
  });
}

test('unknown route returns the standard 404 envelope', async () => {
  const res = await fetch(`${server.url}/api/v1/does-not-exist`);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(typeof body.message, 'string');
});
