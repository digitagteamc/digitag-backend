process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

describe('parseBudget', () => {
  const { parseBudget } = require('../../src/utils/budget');
  const cases = [
    ['₹10,000 - ₹25,000', 10000, 25000],
    ['₹1,00,000 - ₹2,50,000', 100000, 250000],
    ['₹5,00,000+', 500000, null],
    ['15K–25K', 15000, 25000],
    ['1.5L', 150000, 150000],
    ['2 Cr', 20000000, 20000000],
    ['10000 to 20000', 10000, 20000],
    ['negotiable', null, null],
    ['', null, null],
    [null, null, null],
    ['₹99,99,99,99,999', null, null], // beyond INTEGER — never stored as a wrong number
  ];
  for (const [input, min, max] of cases) {
    test(JSON.stringify(input), () => assert.deepEqual(parseBudget(input), { budgetMin: min, budgetMax: max }));
  }
});

describe('production config guard', () => {
  const env = require('../../src/config/env');
  const base = {
    isProduction: true,
    JWT_ACCESS_SECRET: 'a'.repeat(40),
    JWT_REFRESH_SECRET: 'b'.repeat(40),
    RATE_LIMIT: { store: 'redis' },
    CORS_ORIGIN: 'https://admin.example.com',
    OTP_PROVIDER: 'msg91',
  };

  test('refuses to boot with the public dev JWT secret', () => {
    assert.throws(() => env.assertProductionConfig({ ...base, JWT_ACCESS_SECRET: 'dev_access_secret' }), /JWT_ACCESS_SECRET/);
    assert.throws(() => env.assertProductionConfig({ ...base, JWT_REFRESH_SECRET: 'dev_refresh_secret' }), /JWT_REFRESH_SECRET/);
  });
  test('a sound production config boots with no warnings', () => {
    assert.deepEqual(env.assertProductionConfig(base), []);
  });
  test('weak-but-working settings warn instead of blocking boot', () => {
    const warnings = env.assertProductionConfig({
      ...base, JWT_ACCESS_SECRET: 'short', JWT_REFRESH_SECRET: 'short', RATE_LIMIT: { store: 'memory' }, CORS_ORIGIN: '*', OTP_PROVIDER: 'mock',
    });
    assert.equal(warnings.length, 6);
  });
  test('no checks outside production', () => {
    assert.deepEqual(env.assertProductionConfig({ ...base, isProduction: false, JWT_ACCESS_SECRET: 'dev_access_secret' }), []);
  });
});

describe('token type separation', () => {
  const env = require('../../src/config/env');
  const tokens = require('../../src/services/token/token.service');

  test('access tokens verify as access only', () => {
    const t = jwt.sign({ sub: 'u1', type: 'access' }, env.JWT_ACCESS_SECRET);
    assert.equal(tokens.verifyAccessToken(t).sub, 'u1');
  });
  test('a refresh-typed token is rejected as an access token even when signed with the access secret', () => {
    const t = jwt.sign({ sub: 'u1', type: 'refresh', jti: 'x' }, env.JWT_ACCESS_SECRET);
    assert.throws(() => tokens.verifyAccessToken(t));
  });
  test('an access-typed token is rejected as a refresh token', () => {
    const t = jwt.sign({ sub: 'u1', type: 'access' }, env.JWT_REFRESH_SECRET);
    assert.throws(() => tokens.verifyRefreshToken(t));
  });
  test('a token with no type claim is rejected', () => {
    assert.throws(() => tokens.verifyAccessToken(jwt.sign({ sub: 'u1' }, env.JWT_ACCESS_SECRET)));
  });
});

describe('collaboration create validation', () => {
  const { createSchema } = require('../../src/modules/collaborations/collaboration.validation');
  const opts = { abortEarly: false, stripUnknown: true, convert: true };
  const id = '00000000-0000-4000-8000-000000000000';

  test('keeps quoteAmount and sampleLinks (regression: they were stripped as unknown)', () => {
    const { value, error } = createSchema.validate(
      { receiverId: id, requirementId: id, quoteAmount: 18000, sampleLinks: ['https://instagram.com/reel/a'] }, opts,
    );
    assert.equal(error, undefined);
    assert.equal(value.quoteAmount, 18000);
    assert.deepEqual(value.sampleLinks, ['https://instagram.com/reel/a']);
  });
  test('rejects more than 6 links, duplicates, non-http links and negative quotes', () => {
    const links = (n) => Array.from({ length: n }, (_, i) => `https://x.com/${i}`);
    assert.ok(createSchema.validate({ receiverId: id, sampleLinks: links(7) }, opts).error);
    assert.ok(createSchema.validate({ receiverId: id, sampleLinks: ['https://a.com', 'https://a.com'] }, opts).error);
    assert.ok(createSchema.validate({ receiverId: id, sampleLinks: ['javascript:alert(1)'] }, opts).error);
    assert.ok(createSchema.validate({ receiverId: id, quoteAmount: -5 }, opts).error);
  });
});

describe('error handler', () => {
  const env = require('../../src/config/env');
  const { errorHandler } = require('../../src/middlewares/errorMiddleware');
  const run = (err) => {
    const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    errorHandler(err, { path: '/x', method: 'GET' }, res, () => {});
    return res;
  };

  test('unexpected errors never leak their message in production', () => {
    const prev = env.isProduction;
    env.isProduction = true;
    try {
      const res = run(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'));
      assert.equal(res.statusCode, 500);
      assert.doesNotMatch(JSON.stringify(res.body), /ECONNREFUSED|hunter2/);
    } finally {
      env.isProduction = prev;
    }
  });
  test('Prisma unique violations map to 409', () => {
    assert.equal(run(Object.assign(new Error('dup'), { code: 'P2002', meta: { target: ['email'] } })).statusCode, 409);
  });
  test('operational errors keep their status', () => {
    const { ApiError } = require('../../src/utils/apiResponse');
    assert.equal(run(ApiError.forbidden('no')).statusCode, 403);
  });
  test('payments without keys fail as 503, not a crash', () => {
    const razorpay = require('../../src/config/razorpay');
    let thrown;
    try { razorpay.plans; } catch (e) { thrown = e; }
    if (process.env.RAZORPAY_KEY_ID) return; // configured machine: nothing to assert
    assert.equal(run(thrown).statusCode, 503);
  });
});

describe('cityOf (Creators by location)', () => {
  const { cityOf } = require('../../src/modules/follows/follow.service');
  test('takes the city before the first comma, trimmed and title-cased', () => {
    assert.equal(cityOf('Hyderabad, Telangana'), 'Hyderabad');
    assert.equal(cityOf('  hyderabad  '), 'Hyderabad');
    assert.equal(cityOf('new   delhi, India'), 'New Delhi');
  });
  test('returns null for empty locations', () => {
    assert.equal(cityOf(''), null);
    assert.equal(cityOf(null), null);
    assert.equal(cityOf(' , Telangana'), null);
  });
});

describe('opt-in paging (explicitPaging / pageOfArray)', () => {
  const { explicitPaging, pageOfArray } = require('../../src/utils/pagination');
  test('returns null when the client sent no page/limit (old app builds get the full list)', () => {
    assert.equal(explicitPaging({ originalUrl: '/api/v1/follows/followers' }), null);
    assert.equal(explicitPaging({ originalUrl: '/api/v1/collaborations?direction=all' }), null);
  });
  test('reads page/limit from the raw URL and caps the limit', () => {
    assert.deepEqual(explicitPaging({ originalUrl: '/x?page=3&limit=10' }), { page: 3, limit: 10, skip: 20, take: 10 });
    assert.equal(explicitPaging({ originalUrl: '/x?limit=5000' }).limit, 100);
    assert.equal(explicitPaging({ originalUrl: '/x?page=2' }).limit, 20);
  });
  test('slices an array into a page with correct meta', () => {
    const { items, meta } = pageOfArray([1, 2, 3, 4, 5], { page: 2, limit: 2, skip: 2, take: 2 });
    assert.deepEqual(items, [3, 4]);
    assert.equal(meta.total, 5);
    assert.equal(meta.hasNextPage, true);
  });
});
