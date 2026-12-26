process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const test = require('node:test');
const assert = require('node:assert');
const { pickTopMedia, instagramShortcode } = require('../../src/modules/instagram/instagramStats');
const { buildTopMedia } = require('../../src/modules/instagram/instagram.service');
const { dueCheckpoint, isDue, findMedia, resultsText } = require('../../src/jobs/collabResults');
const { scoreGigForFreelancer } = require('../../src/modules/gigs/gig.scoring');

const NOW = new Date('2026-12-26T06:00:00Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600000);
const daysAgo = (d) => hoursAgo(d * 24);

test('shortcode from post, reel and handle-prefixed links', () => {
  assert.strictEqual(instagramShortcode('https://www.instagram.com/reel/DhX7DuWq-7v/'), 'DhX7DuWq-7v');
  assert.strictEqual(instagramShortcode('instagram.com/p/ABCdef123/?igsh=xyz'), 'ABCdef123');
  assert.strictEqual(instagramShortcode('https://instagram.com/someone/reel/Zz_99abc/'), 'Zz_99abc');
  assert.strictEqual(instagramShortcode('https://drive.google.com/file/d/123'), null);
  assert.strictEqual(instagramShortcode(null), null);
});

test('top media: reels by views first, then posts by likes, needs a picture', () => {
  const bd = { media: { data: [
    { id: '1', media_product_type: 'REELS', media_type: 'VIDEO', permalink: 'p1', thumbnail_url: 't1', view_count: 100 },
    { id: '2', media_product_type: 'FEED', media_type: 'IMAGE', permalink: 'p2', media_url: 'm2', like_count: 900 },
    { id: '3', media_product_type: 'REELS', media_type: 'VIDEO', permalink: 'p3', thumbnail_url: 't3', view_count: 5000 },
    { id: '4', media_product_type: 'REELS', media_type: 'VIDEO', permalink: 'p4', view_count: 9999 }, // no picture
    { id: '5', media_product_type: 'FEED', media_type: 'CAROUSEL_ALBUM', permalink: 'p5', media_url: 'm5', like_count: 50 },
  ] } };
  const top = pickTopMedia(bd);
  assert.deepStrictEqual(top.map((m) => m.id), ['3', '1', '2', '5']);
  assert.strictEqual(top[0].type, 'REEL');
  assert.strictEqual(top[2].pictureUrl, 'm2');
  assert.strictEqual(pickTopMedia(bd, 2).length, 2);
  assert.deepStrictEqual(pickTopMedia({}), []);
});

test('top media storage keeps existing S3 pictures and lists unused ones', async () => {
  const copied = [];
  const copy = async (url) => { copied.push(url); return url === 'bad' ? null : { url: `s3/${url}`, key: `k/${url}` }; };
  const previous = [
    { id: 'a', thumbUrl: 's3/old-a', thumbKey: 'k/old-a' },
    { id: 'gone', thumbUrl: 's3/gone', thumbKey: 'k/gone' },
  ];
  const picked = [
    { id: 'a', permalink: 'pa', pictureUrl: 'new-a', type: 'REEL', views: 10 },
    { id: 'b', permalink: 'pb', pictureUrl: 'new-b', type: 'POST', likes: 3 },
    { id: 'c', permalink: 'pc', pictureUrl: 'bad', type: 'POST' },
  ];
  const { topMedia, unusedKeys } = await buildTopMedia(previous, picked, copy);
  assert.deepStrictEqual(copied, ['new-b', 'bad']);
  assert.deepStrictEqual(topMedia.map((m) => [m.id, m.thumbUrl]), [['a', 's3/old-a'], ['b', 's3/new-b']]);
  assert.deepStrictEqual(unusedKeys, ['k/gone']);
});

test('results checkpoints: day 0 at once, then 1, 3, 7, latest only', () => {
  assert.strictEqual(dueCheckpoint(hoursAgo(1), [], NOW), 0);
  assert.strictEqual(dueCheckpoint(hoursAgo(5), [{ day: 0 }], NOW), null);
  assert.strictEqual(dueCheckpoint(daysAgo(1.2), [{ day: 0 }], NOW), 1);
  assert.strictEqual(dueCheckpoint(daysAgo(4), [{ day: 0 }], NOW), 3); // missed day 1 → take day 3 only
  assert.strictEqual(dueCheckpoint(daysAgo(8), [{ day: 0 }, { day: 1 }, { day: 3 }], NOW), 7);
  assert.strictEqual(dueCheckpoint(daysAgo(8), [{ day: 7 }], NOW), null);
  assert.strictEqual(dueCheckpoint(null, [], NOW), null);
});

test('results: a missing post is retried after 3 hours; past day 9 it is finished', () => {
  const base = { contentSubmittedAt: daysAgo(1.5), resultHistory: [{ day: 0 }] };
  assert.strictEqual(isDue({ ...base, resultCheckedAt: hoursAgo(1) }, NOW), false);
  assert.strictEqual(isDue({ ...base, resultCheckedAt: hoursAgo(4) }, NOW), true);
  assert.strictEqual(isDue({ contentSubmittedAt: daysAgo(10), resultHistory: [{ day: 7 }], resultCheckedAt: hoursAgo(5) }, NOW), true);
  assert.strictEqual(isDue({ contentSubmittedAt: daysAgo(2), resultHistory: [{ day: 1 }], resultCheckedAt: null }, NOW), false);
});

test('results: finds the delivered post among recent media', () => {
  const media = [{ id: '1', permalink: 'https://www.instagram.com/reel/AAA111/' }, { id: '2', permalink: 'https://www.instagram.com/p/BBB222/' }];
  assert.strictEqual(findMedia(media, 'BBB222').id, '2');
  assert.strictEqual(findMedia(media, 'CCC333'), null);
  assert.match(resultsText(52000, 3100), /52K views and 3\.1K likes in 7 days/);
  assert.match(resultsText(null, 250), /250 likes/);
});

test('gig fit: skills, city, remote, pay', () => {
  const gig = { gigSkill: 'Reel Editing', title: 'Edit 3 travel reels', location: 'Hyderabad, Telangana', remoteOk: true, budgetMin: 3000 };
  const editor = { skills: ['Video editing', 'Premiere Pro'], categoryNames: [], location: 'Hyderabad', hourlyRate: 500 };
  const r = scoreGigForFreelancer(gig, editor);
  assert.strictEqual(r.score, 100);
  assert.deepStrictEqual(r.reasons, ['Matches your skills', 'In your city', 'Good pay']);
  const far = scoreGigForFreelancer(gig, { skills: ['Photography'], location: 'Pune' });
  assert.deepStrictEqual(far.reasons, ['Remote OK']);
  assert.strictEqual(scoreGigForFreelancer({ ...gig, remoteOk: false }, { skills: [], location: 'Pune' }).score, 0);
});
