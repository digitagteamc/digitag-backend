// What the website's /subscription page sells, and for how much. This is the source of truth for
// charging: the website only ever sends an item key, never a price. Amounts are in paise; GST
// (18%) is added on top at checkout.
//
// Packages (plans) are managed in Team Connect (Creators → Plans: price, what each includes, new
// plans, plans no longer sold). This file reads Team Connect's public catalogue (TEAMC_CATALOG_URL),
// keeps it for a minute, and falls back to the last good copy, or to the plans below if Team Connect
// has never answered, so checkout never stops. Single services are still priced here.

const env = require('../../config/env');
const logger = require('../../utils/logger');

const GST_RATE = 0.18;
const PACKAGE_DAYS = 30;
const CACHE_MS = 60 * 1000;

/** Used only until Team Connect's catalogue has been read once. */
const FALLBACK_PACKAGES = [
  { key: 'start', name: 'Digi Start', pricePaise: 7999_00, tagline: 'Your first step to creation.' },
  { key: 'rise', name: 'Digi Rise', pricePaise: 14999_00, tagline: 'Create more. Grow more.' },
  { key: 'pro', name: 'Digi Pro', pricePaise: 29999_00, tagline: 'Turn passion into a profession.', featured: true },
  { key: 'max', name: 'Digi Max', pricePaise: 49999_00, tagline: 'Create. Influence. Earn.' },
];

// Starting prices. "CGI Advertisement" is custom-quoted, so it isn't sold here.
const SERVICES = {
  'basic-reel-editing': { name: 'Basic Reel Editing', price: 599_00 },
  'advanced-reel-editing': { name: 'Advanced Reel Editing', price: 1499_00 },
  'long-format-video-editing': { name: 'Long-Format Video Editing', price: 2499_00 },
  scriptwriting: { name: 'Scriptwriting', price: 399_00 },
  'concept-creation': { name: 'Concept Creation', price: 499_00 },
  'voice-over': { name: 'Voice-Over', price: 699_00 },
  'reel-cover-design': { name: 'Reel Cover Design', price: 299_00 },
  'video-shooting-day': { name: 'Video Shooting (Per Day)', price: 5999_00 },
  'ai-video-creation': { name: 'AI Video Creation', price: 2499_00 },
  'podcast-editing': { name: 'Podcast Editing', price: 4999_00 },
};

let cached = null; // { at, packages }

/** A package from Team Connect, checked before it can set a price: key, name and a sane amount. */
function validPackage(p) {
  return p && typeof p.key === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(p.key)
    && typeof p.name === 'string' && p.name.trim().length >= 2
    && Number.isInteger(p.pricePaise) && p.pricePaise >= 100 && p.pricePaise <= 100_000_000;
}

/** Team Connect's plans (cached a minute); the last good copy, or the fallback, if it can't be read. */
async function loadPackages(fetchImpl = fetch) {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.packages;
  const url = env.TEAM_CONNECT.catalogUrl;
  if (!url) return cached ? cached.packages : FALLBACK_PACKAGES;
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Team Connect answered ${res.status}`);
    const body = await res.json();
    const packages = (Array.isArray(body.packages) ? body.packages : []).filter(validPackage);
    if (!packages.length) throw new Error('No valid packages in the catalogue');
    cached = { at: Date.now(), packages };
  } catch (err) {
    logger.warn('[web-store] Team Connect catalogue unavailable, using the last copy', { error: err.message });
    if (cached) cached.at = Date.now() - CACHE_MS + 10_000; // retry in 10 s, not on every request
  }
  return cached ? cached.packages : FALLBACK_PACKAGES;
}

function priced(itemType, itemKey, name, price, details) {
  const gstAmount = Math.round(price * GST_RATE);
  return {
    itemType,
    itemKey,
    itemName: name,
    baseAmount: price,
    gstAmount,
    totalAmount: price + gstAmount,
    currency: 'INR',
    ...(details ? { details } : {}),
  };
}

/** Price breakdown for one item, or null if the key isn't sold. */
async function quote(itemType, itemKey) {
  if (itemType === 'PACKAGE') {
    const p = (await loadPackages()).find((x) => x.key === itemKey);
    return p ? priced('PACKAGE', p.key, p.name, p.pricePaise) : null;
  }
  if (itemType === 'SERVICE' && Object.prototype.hasOwnProperty.call(SERVICES, itemKey)) {
    return priced('SERVICE', itemKey, SERVICES[itemKey].name, SERVICES[itemKey].price);
  }
  return null;
}

/** Everything sold, for the subscription page: packages carry what they include (`details`). */
async function catalog() {
  const packages = (await loadPackages()).map((p) => {
    const { key, name, pricePaise, ...details } = p;
    return priced('PACKAGE', key, name, pricePaise, details);
  });
  const services = Object.keys(SERVICES).map((k) => priced('SERVICE', k, SERVICES[k].name, SERVICES[k].price));
  return { gstRate: GST_RATE, packageDays: PACKAGE_DAYS, packages, services };
}

/** For tests: forget the cached catalogue. */
const resetCache = () => { cached = null; };

module.exports = { GST_RATE, PACKAGE_DAYS, SERVICES, FALLBACK_PACKAGES, quote, catalog, loadPackages, resetCache };
