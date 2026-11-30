// What the website's /subscription page sells, and for how much. This is the source of truth for
// charging: the website only ever sends an item key, never a price. Amounts are in paise; GST
// (18%) is added on top at checkout.
//
// Packages (plans) and single services are managed in Team Connect (Digitag Clients → Plans: prices,
// what each includes, new ones, ones no longer sold). This file reads Team Connect's public catalogue
// (TEAMC_CATALOG_URL), keeps it for a minute, and falls back to the last good copy, or to the lists
// below if Team Connect has never answered, so checkout never stops.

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

// Used only until Team Connect's catalogue has been read once. Starting prices.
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

const FALLBACK_SERVICES = Object.entries(SERVICES).map(([key, s]) => ({ key, name: s.name, pricePaise: s.price, quoteOnly: false }))
  .concat([{ key: 'cgi-advertisement', name: 'CGI Advertisement', pricePaise: 0, quoteOnly: true }]);

let cached = null; // { at, packages, services }

/** A package from Team Connect, checked before it can set a price: key, name and a sane amount. */
function validPackage(p) {
  return p && typeof p.key === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(p.key)
    && typeof p.name === 'string' && p.name.trim().length >= 2
    && Number.isInteger(p.pricePaise) && p.pricePaise >= 100 && p.pricePaise <= 100_000_000;
}

/** A single service: as a package, or quote-only (no online price). */
function validService(s) {
  return s && typeof s.key === 'string' && /^[a-z][a-z0-9-]{1,40}$/.test(s.key)
    && typeof s.name === 'string' && s.name.trim().length >= 2
    && (s.quoteOnly === true || (Number.isInteger(s.pricePaise) && s.pricePaise >= 100 && s.pricePaise <= 100_000_000));
}

const FALLBACK = { packages: FALLBACK_PACKAGES, services: FALLBACK_SERVICES };

/** Team Connect's plans and services (cached a minute); the last good copy, or the fallback, if it can't be read. */
async function loadCatalog(fetchImpl = fetch) {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached;
  const url = env.TEAM_CONNECT.catalogUrl;
  if (!url) return cached || FALLBACK;
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Team Connect answered ${res.status}`);
    const body = await res.json();
    const packages = (Array.isArray(body.packages) ? body.packages : []).filter(validPackage);
    if (!packages.length) throw new Error('No valid packages in the catalogue');
    // An older Team Connect sends no services: keep selling the ones we know.
    const services = Array.isArray(body.services) ? body.services.filter(validService) : (cached ? cached.services : FALLBACK_SERVICES);
    cached = { at: Date.now(), packages, services };
  } catch (err) {
    logger.warn('[web-store] Team Connect catalogue unavailable, using the last copy', { error: err.message });
    if (cached) cached.at = Date.now() - CACHE_MS + 10_000; // retry in 10 s, not on every request
  }
  return cached || FALLBACK;
}

const loadPackages = async (fetchImpl) => (await loadCatalog(fetchImpl)).packages;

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
  if (itemType === 'SERVICE') {
    // Quote-only services (CGI…) aren't bought online.
    const s = (await loadCatalog()).services.find((x) => x.key === itemKey && !x.quoteOnly);
    return s ? priced('SERVICE', s.key, s.name, s.pricePaise) : null;
  }
  return null;
}

/** Everything sold, for the subscription page: packages carry what they include (`details`). */
async function catalog() {
  const c = await loadCatalog();
  const packages = c.packages.map((p) => {
    const { key, name, pricePaise, ...details } = p;
    return priced('PACKAGE', key, name, pricePaise, details);
  });
  // Quote-only services are listed (shown as "Custom") with no price.
  const services = c.services.map((s) => priced('SERVICE', s.key, s.name, s.quoteOnly ? 0 : s.pricePaise, { quoteOnly: !!s.quoteOnly, sortOrder: s.sortOrder ?? 0 }));
  return { gstRate: GST_RATE, packageDays: PACKAGE_DAYS, packages, services };
}

/** For tests: forget the cached catalogue. */
const resetCache = () => { cached = null; };

module.exports = { GST_RATE, PACKAGE_DAYS, SERVICES, FALLBACK_PACKAGES, FALLBACK_SERVICES, quote, catalog, loadCatalog, loadPackages, resetCache };
