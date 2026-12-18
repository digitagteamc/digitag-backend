// Malformed / oversized JSON bodies are client errors (4xx), never a 500.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../helpers/app');

let server;
before(async () => { server = await startServer(); });
after(async () => {
  await server.close();
  await require('../../src/services/cache/cache.service').disconnect();
});

test('malformed JSON body returns 400', async () => {
  const res = await fetch(`${server.url}/api/v1/auth/send-otp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.success, false);
});

test('oversized JSON body returns 413', async () => {
  const res = await fetch(`${server.url}/api/v1/auth/send-otp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(6 * 1024 * 1024) }),
  });
  assert.equal(res.status, 413);
});
