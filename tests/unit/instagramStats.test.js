process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const test = require('node:test');
const assert = require('node:assert');
const { computeStats, fetchInstagramStats } = require('../../src/modules/instagram/instagramStats');
const env = require('../../src/config/env');

const NOW = new Date('2026-12-25T12:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000).toISOString();

test('engagement rate uses the median post over settled posts, in percent', () => {
  const s = computeStats({
    followers_count: 1000,
    media: { data: [
      { media_product_type: 'FEED', like_count: 500, comments_count: 0, timestamp: daysAgo(0.2) }, // too new
      { media_product_type: 'FEED', like_count: 40, comments_count: 10, timestamp: daysAgo(2) },
      { media_product_type: 'FEED', comments_count: 3, timestamp: daysAgo(3) }, // likes hidden
      { media_product_type: 'REELS', like_count: 20, comments_count: 30, view_count: 900, timestamp: daysAgo(4) },
    ] },
  }, NOW);
  assert.strictEqual(s.engagementRate, 5); // (50 + 50) / 2 / 1000 * 100
  assert.strictEqual(s.postsAnalyzed, 2);
  assert.strictEqual(s.avgReelViews, 900);
  assert.strictEqual(s.reelsAnalyzed, 1);
  assert.strictEqual(s.followers, 1000);
});

test('only the last 12 posts and 12 reels count', () => {
  const data = [];
  for (let i = 0; i < 20; i += 1) {
    data.push({ media_product_type: 'REELS', like_count: i < 12 ? 10 : 1000, comments_count: 0, view_count: i < 12 ? 100 : 99999, timestamp: daysAgo(2 + i) });
  }
  const s = computeStats({ followers_count: 100, media: { data } }, NOW);
  assert.strictEqual(s.engagementRate, 10);
  assert.strictEqual(s.avgReelViews, 100);
});

test('one viral post does not inflate the engagement rate', () => {
  const data = [10, 12, 8, 11, 900].map((likes, i) => ({ media_product_type: 'FEED', like_count: likes, comments_count: 0, timestamp: daysAgo(2 + i) }));
  assert.strictEqual(computeStats({ followers_count: 100, media: { data } }, NOW).engagementRate, 11);
});

test('no posts, no reels or no followers give null, not zero', () => {
  assert.deepStrictEqual(computeStats({ followers_count: 0, media: { data: [] } }, NOW),
    { followers: 0, engagementRate: null, avgReelViews: null, postsAnalyzed: 0, reelsAnalyzed: 0 });
  const s = computeStats({ followers_count: 50, media: { data: [{ media_product_type: 'FEED', like_count: 5, timestamp: daysAgo(2) }] } }, NOW);
  assert.strictEqual(s.avgReelViews, null);
  assert.strictEqual(s.engagementRate, 10);
});

test('fetch maps Meta errors to reasons and builds the right query', async () => {
  env.INSTAGRAM_PAGE_TOKEN = 'tok';
  env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '178';
  let url;
  const reply = (body) => async (u) => { url = u; return { json: async () => body }; };

  const ok = await fetchInstagramStats('@Some.Creator', { fetchImpl: reply({ business_discovery: { followers_count: 10, media: { data: [] } } }), now: NOW });
  assert.strictEqual(ok.ok, true);
  assert.ok(decodeURIComponent(url).includes('business_discovery.username(Some.Creator){followers_count'));

  assert.strictEqual((await fetchInstagramStats('x', { fetchImpl: reply({ error: { code: 110, error_subcode: 2207013, message: 'Invalid user id' } }) })).reason, 'not_business');
  assert.strictEqual((await fetchInstagramStats('x', { fetchImpl: reply({ error: { code: 4, message: 'limit' } }) })).reason, 'rate_limited');
  assert.strictEqual((await fetchInstagramStats('bad handle!', { fetchImpl: reply({}) })).reason, 'bad_handle');

  env.INSTAGRAM_PAGE_TOKEN = undefined;
  assert.strictEqual((await fetchInstagramStats('x', { fetchImpl: reply({}) })).reason, 'not_configured');
});
