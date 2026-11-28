const Razorpay = require('razorpay');
const env = require('./env');

// Created on first use, not at import: the Razorpay SDK throws synchronously
// when key_id is missing, which used to crash the whole API at boot on any
// machine without payment keys (local dev, CI, tests). Without keys only the
// payment calls fail, with a clear message.
let client = null;

function getClient() {
  if (client) return client;
  if (!env.RAZORPAY.keyId || !env.RAZORPAY.keySecret) {
    const err = new Error('Payments are not configured on this server (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing)');
    err.statusCode = 503;
    err.isOperational = true;
    throw err;
  }
  client = new Razorpay({ key_id: env.RAZORPAY.keyId, key_secret: env.RAZORPAY.keySecret });
  return client;
}

// Same `razorpay.plans.fetch(...)` / `razorpay.subscriptions.create(...)` shape callers already use.
module.exports = new Proxy({}, { get: (_target, prop) => getClient()[prop] });
