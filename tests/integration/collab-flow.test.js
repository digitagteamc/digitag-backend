// Integration: Paid Collabs → Apply to Collab → brand responses, and refresh
// token rotation, against a real PostgreSQL.
//
// Runs only when TEST_DATABASE_URL points at a disposable database that has
// the migrations applied (npx prisma migrate deploy). It DELETES all rows in
// the tables it touches — never point it at a shared database.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && 'set TEST_DATABASE_URL to a disposable, migrated database to run';

if (DB) {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = DB;
}

describe('apply-to-collab flow', { skip }, () => {
  let prisma; let reqSvc; let collabSvc; let tokens;
  let brand; let c1; let c2; let r1; let r2; let r3;
  const brandU = () => ({ id: brand.id, role: 'BRAND' });
  const u = (c) => ({ id: c.id, role: 'CREATOR' });

  before(async () => {
    ({ prisma } = require('../../src/config/db'));
    reqSvc = require('../../src/modules/brandRequirements/brandRequirement.service');
    collabSvc = require('../../src/modules/collaborations/collaboration.service');
    tokens = require('../../src/services/token/token.service');

    for (const t of ['notification', 'refreshToken', 'collaboration', 'post', 'creatorProfile', 'brandProfile', 'user', 'category']) {
      await prisma[t].deleteMany({});
    }
    const photo = await prisma.category.create({ data: { name: 'Photography', slug: 'photography' } });
    brand = await prisma.user.create({ data: { mobileNumber: '9100000001', role: 'BRAND',
      brandProfile: { create: { name: 'Glow Co', industry: 'Beauty', city: 'Hyderabad', approvalStatus: 'APPROVED' } } } });
    const mk = (n, extra) => prisma.user.create({ data: { mobileNumber: `92000000${n}`, role: 'CREATOR',
      creatorProfile: { create: { name: `C${n}`, categories: [photo.id], bio: 'hi', profilePicture: 'x', ...extra } } } });
    c1 = await mk('01', { instagramHandle: 'c1' });
    c2 = await mk('02', {});

    r1 = await reqSvc.createRequirement(brandU(), { title: 'Summer skincare reel', category: 'Photography', budget: '₹10,000 - ₹25,000', creatorCountMax: 1 });
    r2 = await reqSvc.createRequirement(brandU(), { title: 'Gadget unboxing', category: 'Tech Reviews', budget: '₹5,00,000+', creatorCountMax: 5 });
    r3 = await reqSvc.createRequirement(brandU(), { title: 'Food stall shoot', category: 'Videography', budget: '₹50,000 - ₹1,00,000' });
  });
  after(async () => {
    await prisma?.$disconnect();
    await require('../../src/services/cache/cache.service').disconnect();
  });

  test('budget bounds are parsed on write', () => {
    assert.deepEqual([r1.budgetMin, r1.budgetMax, r2.budgetMin, r2.budgetMax], [10000, 25000, 500000, null]);
  });

  test('sort=pay orders by budget; summary totals the week', async () => {
    const list = await reqSvc.listOpenRequirements(u(c1), { sort: 'pay' });
    assert.deepEqual(list.items.map((i) => i.id), [r2.id, r3.id, r1.id]);
    assert.deepEqual(list.meta.summary, { liveCount: 3, weekBudget: 25000 + 500000 + 100000 });
  });

  test('sort=best puts the viewer category first and pages without gaps', async () => {
    const p1 = await reqSvc.listOpenRequirements(u(c1), { sort: 'best', page: 1, limit: 2 });
    const p2 = await reqSvc.listOpenRequirements(u(c1), { sort: 'best', page: 2, limit: 2 });
    assert.equal(p1.items[0].id, r1.id);
    const ids = [...p1.items, ...p2.items].map((i) => i.id);
    assert.equal(new Set(ids).size, 3);
    assert.equal(p2.meta.summary, undefined);
  });

  test('niche matches brand industry and title', async () => {
    assert.equal((await reqSvc.listOpenRequirements(u(c1), { niche: 'beauty' })).items.length, 3);
    assert.deepEqual((await reqSvc.listOpenRequirements(u(c1), { niche: 'food' })).items.map((i) => i.id), [r3.id]);
  });

  test('detail before applying has the checklist and brand info', async () => {
    const d = await reqSvc.getRequirementById(u(c1), r1.id);
    assert.equal(d.myApplication, null);
    assert.equal(d.brandUser.brandProfile.city, 'Hyderabad');
    assert.ok(d.requirements.length >= 3);
    const d2 = await reqSvc.getRequirementById(u(c2), r1.id);
    assert.equal(d2.requirements.find((r) => r.label === 'Instagram linked').met, false);
  });

  test('applying stores quote and samples; detail prefills them', async () => {
    const created = await collabSvc.createCollaboration(c1.id,
      { receiverId: brand.id, requirementId: r1.id, message: 'I shoot skincare', quoteAmount: 18000, sampleLinks: ['https://instagram.com/reel/a'] }, 'CREATOR');
    assert.equal(created.quoteAmount, 18000);
    const d = await reqSvc.getRequirementById(u(c1), r1.id);
    assert.equal(d.myInterestStatus, 'PENDING');
    assert.equal(d.myApplication.quoteAmount, 18000);
    assert.deepEqual(d.myApplication.sampleLinks, ['https://instagram.com/reel/a']);
  });

  test('a concurrent double submit saves exactly one application', async () => {
    const body = { receiverId: brand.id, requirementId: r1.id, message: 'hello there', quoteAmount: 1 };
    const results = await Promise.allSettled([
      collabSvc.createCollaboration(c2.id, body, 'CREATOR'),
      collabSvc.createCollaboration(c2.id, body, 'CREATOR'),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.statusCode === 409).length, 1);
    assert.equal(await prisma.collaboration.count({ where: { senderId: c2.id, postId: r1.id } }), 1);
  });

  test('brand sees quotes; accepting fills the spot', async () => {
    const responses = await collabSvc.listCollaborations(brand.id, { direction: 'incoming', requirementId: r1.id });
    assert.equal(responses.length, 2);
    const mine = responses.find((r) => r.senderId === c1.id);
    assert.equal(mine.quoteAmount, 18000);
    await collabSvc.respondToCollaboration(brand.id, mine.id, 'ACCEPT');
    const d = await reqSvc.getRequirementById(u(c2), r1.id);
    assert.deepEqual([d.filledCount, d.spotsLeft], [1, 0]);
    assert.equal((await reqSvc.getRequirementById(u(c1), r1.id)).myInterestStatus, 'ACCEPTED');
  });

  test('concurrent refreshes with one token: exactly one wins', async () => {
    const user = await prisma.user.findUnique({ where: { id: c1.id } });
    const { refreshToken } = await tokens.issueTokens(user);
    const results = await Promise.allSettled([
      tokens.rotateRefreshToken(refreshToken),
      tokens.rotateRefreshToken(refreshToken),
      tokens.rotateRefreshToken(refreshToken),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    await assert.rejects(tokens.rotateRefreshToken(refreshToken), /invalid/i);
  });
});
