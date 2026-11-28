// Boots the Express app for HTTP tests without a database or third-party keys.
// Requests that are rejected before any query (auth, validation, 404) never
// touch the DB, so a placeholder DATABASE_URL is enough for those tests.
process.env.NODE_ENV = 'test';
// The suite sends thousands of requests from one IP; production limits stay untouched.
process.env.RATE_LIMIT_MAX = '1000000';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_access_secret_test_access_secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_test_refresh_secret';

const http = require('node:http');
const app = require('../../src/app');

/** Starts the app on an ephemeral port; returns { url, close }. */
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const AUTH_MIDDLEWARE = new Set(['authenticate', 'authenticateAdmin', 'authenticateChannelUser']);

/** Every registered route with whether an auth middleware guards it (route- or router-level). */
function listRoutes() {
  const rows = [];
  const prefixOf = (layer) => {
    if (layer.regexp.fast_slash) return '';
    return layer.regexp.source
      .replace('^\\/', '/')
      .replace('\\/?(?=\\/|$)', '')
      .replace(/\\\//g, '/')
      .replace(/^\^/, '');
  };
  (function walk(stack, prefix, guarded) {
    let isGuarded = guarded;
    for (const layer of stack) {
      if (layer.route) {
        const routeGuarded = isGuarded || layer.route.stack.some((s) => AUTH_MIDDLEWARE.has(s.name));
        for (const method of Object.keys(layer.route.methods)) {
          rows.push({ method: method.toUpperCase(), path: prefix + layer.route.path, guarded: routeGuarded });
        }
      } else if (layer.name === 'router' && layer.handle.stack) {
        walk(layer.handle.stack, prefix + prefixOf(layer), isGuarded);
      } else if (AUTH_MIDDLEWARE.has(layer.name)) {
        isGuarded = true; // router.use(authenticate) guards every route registered after it
      }
    }
  })(app._router.stack, '', false);
  return rows;
}

module.exports = { app, startServer, listRoutes };
