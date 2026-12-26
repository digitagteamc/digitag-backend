process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const test = require('node:test');
const assert = require('node:assert');
const { pickReminder } = require('../../src/jobs/collabTrackerReminders');
const { trackerSides } = require('../../src/modules/collaborations/collaboration.service');

const NOW = new Date('2026-12-26T06:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000);
const brand = { id: 'b', role: 'BRAND', brandProfile: { name: 'Glow Co' } };
const creator = { id: 'c', role: 'CREATOR', creatorProfile: { name: 'Asha' } };
const freelancer = { id: 'f', role: 'FREELANCER', freelancerProfile: { name: 'Ravi' } };
const base = { sender: creator, receiver: brand, contentRemindedAt: null, completeRemindedAt: null, contentSubmittedAt: null };

test('brand signs off, the other side delivers; creator signs off a freelancer', () => {
  assert.deepStrictEqual(trackerSides([creator, brand]), { completerId: 'b', doerId: 'c' });
  assert.deepStrictEqual(trackerSides([freelancer, creator]), { completerId: 'c', doerId: 'f' });
  assert.strictEqual(trackerSides([freelancer, { id: 'f2', role: 'FREELANCER' }]), null);
});

test('no content 7 days after accepting → remind the delivering side once', () => {
  assert.strictEqual(pickReminder({ ...base, respondedAt: daysAgo(5) }, NOW), null);
  assert.deepStrictEqual(pickReminder({ ...base, respondedAt: daysAgo(8) }, NOW), { kind: 'content', to: 'c', otherName: 'Glow Co' });
  assert.strictEqual(pickReminder({ ...base, respondedAt: daysAgo(8), contentRemindedAt: daysAgo(1) }, NOW), null);
});

test('content sent 3 days ago, not complete → remind the hiring side once', () => {
  const c = { ...base, respondedAt: daysAgo(10), contentSubmittedAt: daysAgo(4) };
  assert.deepStrictEqual(pickReminder(c, NOW), { kind: 'complete', to: 'b', otherName: 'Asha' });
  assert.strictEqual(pickReminder({ ...c, contentSubmittedAt: daysAgo(1) }, NOW), null);
  assert.strictEqual(pickReminder({ ...c, completeRemindedAt: daysAgo(0.5) }, NOW), null);
});

test('collabs older than 60 days are left alone', () => {
  assert.strictEqual(pickReminder({ ...base, respondedAt: daysAgo(61) }, NOW), null);
});

const { alertText, inSendWindow } = require('../../src/jobs/newCreatorsAlert');

test('new creators alert text and Monday IST window', () => {
  assert.deepStrictEqual(alertText({ total: 12, topCategory: { name: 'Food', count: 4 } }), {
    title: '12 new verified creators this week',
    body: "12 Instagram-verified creators have joined Digitag, 4 in Food. See who's new.",
  });
  assert.strictEqual(alertText({ total: 1, topCategory: { name: 'Food', count: 1 } }).body, "1 Instagram-verified creator has joined Digitag. See who's new.");
  assert.strictEqual(inSendWindow(new Date('2026-12-28T06:00:00Z')), true); // Mon 11:30 IST
  assert.strictEqual(inSendWindow(new Date('2026-12-28T04:00:00Z')), false); // Mon 9:30 IST
  assert.strictEqual(inSendWindow(new Date('2026-12-29T06:00:00Z')), false); // Tue
});
