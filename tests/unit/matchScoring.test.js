process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const test = require('node:test');
const assert = require('node:assert');
const { topicMatch, scorePersonForCampaign, scorePersonForViewer, dailyTiebreak } = require('../../src/modules/matches/match.scoring');

const NOW = new Date('2026-12-26T06:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86400000);

test('topic match is loose but not random', () => {
  assert.ok(topicMatch('Food', 'Food & Beverages'));
  assert.ok(topicMatch('Video Editing', 'Editor'));
  assert.ok(topicMatch('Lifestyle & Living', 'Lifestyle'));
  assert.ok(!topicMatch('Fashion', 'Gaming & Anime'));
  assert.ok(!topicMatch('Content creator', 'Content pages'));
});

const creator = {
  role: 'CREATOR',
  categoryNames: ['Food'],
  location: 'Hyderabad',
  startingRate: 5000,
  preferredCollabType: 'PAID',
  instagram: { followers: 52000, engagementRate: 4.2 },
};

test('a fitting campaign scores high with readable reasons', () => {
  const s = scorePersonForCampaign(creator, { category: 'Food', budgetMax: 10000, location: 'Hyderabad', collaborationType: 'PAID', createdAt: daysAgo(1) }, NOW);
  assert.ok(s.score >= 90, `score ${s.score}`);
  assert.deepStrictEqual(s.reasons, ['Food', '₹10K budget fits', 'Hyderabad', '4.2% engagement']);
});

test('wrong category, low budget, unpaid for a paid creator scores low', () => {
  const s = scorePersonForCampaign(creator, { category: 'Gaming', budgetMax: 1000, location: 'Delhi', collaborationType: 'UNPAID', createdAt: daysAgo(20) }, NOW);
  assert.ok(s.score < 15, `score ${s.score}`);
});

test('freelancer matched on skills and track record', () => {
  const f = { role: 'FREELANCER', categoryNames: ['Video Editing'], skills: ['Color Grading'], location: 'Hyderabad, Telangana', completedCollabs: 3, rating: { count: 2, average: 4.5 } };
  const s = scorePersonForCampaign(f, { category: 'Editor', budgetMax: 8000, location: null, createdAt: daysAgo(2) }, NOW);
  assert.ok(s.reasons.includes('Editor'));
  assert.ok(s.reasons.includes('3 projects done'));
  assert.ok(s.score >= 70, `score ${s.score}`);
});

test('brand without campaigns: industry and city drive person matches', () => {
  const s = scorePersonForViewer(creator, { categoryNames: [], industry: 'Food & Beverages', location: 'Hyderabad' }, NOW);
  assert.ok(s.reasons[0] === 'Food' && s.reasons.includes('Hyderabad'));
  assert.ok(s.score >= 70, `score ${s.score}`);
});

test('tie-break is stable within a day and changes across days', () => {
  assert.strictEqual(dailyTiebreak('u', 't', NOW), dailyTiebreak('u', 't', new Date('2026-12-26T20:00:00Z')));
  assert.notStrictEqual(dailyTiebreak('u', 't', NOW), dailyTiebreak('u', 't', daysAgo(1)));
});

test('campaign with no category matches on its title', () => {
  const s = scorePersonForCampaign({ ...creator, categoryNames: ['Fashion & Lifestyle'] }, { category: null, title: 'Awareness campaign · Fashion & Lifestyle', budgetMax: 100000, createdAt: daysAgo(30) }, NOW);
  assert.strictEqual(s.reasons[0], 'Fashion & Lifestyle');
  const miss = scorePersonForCampaign(creator, { category: null, title: 'Awareness campaign', budgetMax: 100000, createdAt: daysAgo(30) }, NOW);
  assert.ok(!miss.reasons.includes('Food'));
});

const { alertText, startOfIstDay } = require('../../src/jobs/smartMatchAlert');

test('daily match push text and IST day start', () => {
  const t = alertText([
    { kind: 'CAMPAIGN', reasons: ['Food', '₹10K budget fits', 'Hyderabad'], campaign: { title: 'Diwali menu launch', owner: { name: 'Glow Co' } } },
    { kind: 'PERSON', reasons: [], person: { name: 'Ravi' } },
  ]);
  assert.deepStrictEqual(t, { title: '2 new matches for you', body: '"Diwali menu launch" by Glow Co fits you: Food · ₹10K budget fits.' });
  const b = alertText([{ kind: 'PERSON', reasons: ['9.6% engagement'], person: { name: 'Ramya' }, forCampaign: { title: 'Awareness' } }]);
  assert.strictEqual(b.body, 'Ramya fits "Awareness": 9.6% engagement.');
  assert.strictEqual(startOfIstDay(new Date('2026-12-26T20:00:00Z')).toISOString(), '2026-12-26T18:30:00.000Z');
});
