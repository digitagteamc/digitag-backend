// Runs only when TEST_DATABASE_URL points at a disposable database that has
// the tables it touches — never point it at a shared database.
const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && 'set TEST_DATABASE_URL to a disposable, migrated database to run';
if (DB) process.env.DATABASE_URL = DB;
process.env.NODE_ENV = 'test';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

describe('home sections: /follows/top and /follows/cities', { skip }, () => {
  let prisma;
  let service;
  const ids = {};

  async function makeUser(key, { role = 'CREATOR', location = null, isPremium = false, isVerified = false, completed = true } = {}) {
    const mobileNumber = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const user = await prisma.user.create({
      data: { mobileNumber, role, isPremium, isVerified, isProfileCompleted: completed, status: 'ACTIVE' },
    });
    const profile = { userId: user.id, name: key, location };
    if (role === 'CREATOR') await prisma.creatorProfile.create({ data: profile });
    if (role === 'FREELANCER') await prisma.freelancerProfile.create({ data: profile });
    ids[key] = user.id;
    return user;
  }

  before(async () => {
    ({ prisma } = require('../../src/config/db'));
    service = require('../../src/modules/follows/follow.service');
    await prisma.follow.deleteMany({});
    await prisma.creatorProfile.deleteMany({});
    await prisma.freelancerProfile.deleteMany({});
    await prisma.brandProfile.deleteMany({});
    await prisma.user.deleteMany({});

    await makeUser('popular', { location: 'Hyderabad, Telangana' });
    await makeUser('star', { location: 'hyderabad', isPremium: true });
    await makeUser('quiet', { location: 'Mumbai' });
    await makeUser('incomplete', { location: 'Mumbai', completed: false });
    await makeUser('fan1', { role: 'FREELANCER', location: 'Pune' });
    await makeUser('fan2', { role: 'FREELANCER', location: 'Pune' });
    for (const fan of ['fan1', 'fan2']) {
      await prisma.follow.create({ data: { followerId: ids[fan], followingId: ids.popular } });
    }
    await prisma.follow.create({ data: { followerId: ids.fan1, followingId: ids.star } });
  });

  after(async () => { await prisma?.$disconnect(); });

  test('top creators are ordered by follower count and skip incomplete profiles', async () => {
    const top = await service.listTop(null, { role: 'CREATOR' });
    assert.deepEqual(top.map((u) => u.name), ['popular', 'star', 'quiet']);
    assert.equal(top[0].followerCount, 2);
    assert.equal(typeof top[0].postCount, 'number');
  });

  test('featured puts premium / verified first, then fills with the rest', async () => {
    const stars = await service.listTop(null, { role: 'CREATOR', featured: 'true' });
    assert.deepEqual(stars.map((u) => u.name), ['star', 'popular', 'quiet']);
  });

  test('the viewer is never listed', async () => {
    const top = await service.listTop({ id: ids.popular }, { role: 'CREATOR' });
    assert.ok(!top.some((u) => u.id === ids.popular));
  });

  test('cities group free-text locations and give the viewer their own city', async () => {
    const guest = await service.listCities(null, { role: 'CREATOR' });
    assert.equal(guest.near, null);
    assert.equal(guest.total, 3); // popular, star, quiet (the incomplete profile isn't listable)
    assert.deepEqual(guest.cities.map((c) => [c.city, c.count]), [['Hyderabad', 2], ['Mumbai', 1]]);

    const viewer = await service.listCities({ id: ids.fan1 }, { role: 'CREATOR' });
    assert.deepEqual(viewer.near, { city: 'Pune', count: 0, categoryCount: 0 });
    const fromMumbai = await service.listCities({ id: ids.quiet }, { role: 'CREATOR' });
    assert.equal(fromMumbai.near.city, 'Mumbai');
    assert.deepEqual(fromMumbai.cities.map((c) => c.city), ['Hyderabad']);
  });

  test('suggestions honour the location filter a city card sends', async () => {
    // A viewer who follows nobody (fan1/fan2 already follow some creators, and
    // suggestions leave out people you follow).
    await makeUser('browser', { role: 'FREELANCER', location: 'Chennai' });
    const all = await service.listSuggestions(ids.browser, {});
    assert.equal(all.data.length, 3);
    const hyd = await service.listSuggestions(ids.browser, { location: 'Hyderabad', role: 'CREATOR' });
    assert.deepEqual(hyd.data.map((u) => u.name).sort(), ['popular', 'star']);
  });
});
