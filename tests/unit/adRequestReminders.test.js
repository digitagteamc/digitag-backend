process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@127.0.0.1:1/test';

const test = require('node:test');
const assert = require('node:assert');
const { pickDue, inWorkingHours } = require('../../src/jobs/adRequestReminders');

const H = 60 * 60 * 1000;
const now = new Date('2026-12-17T07:00:00Z'); // 12:30 IST
const ago = (h) => new Date(now.getTime() - h * H);

test('reminds after 24h, once a day, and stops after a week', () => {
  const { remind } = pickDue([
    { id: 'fresh', createdAt: ago(10) },
    { id: 'day', createdAt: ago(25) },
    { id: 'justReminded', createdAt: ago(30), channelRemindedAt: ago(2) },
    { id: 'remindedYesterday', createdAt: ago(50), channelRemindedAt: ago(24) },
    { id: 'old', createdAt: ago(8 * 24) },
  ], now);
  assert.deepStrictEqual(remind, ['day', 'remindedYesterday']);
});

test('escalates to TeamC once after 48h', () => {
  const { escalate } = pickDue([
    { id: 'a', createdAt: ago(47) },
    { id: 'b', createdAt: ago(49) },
    { id: 'c', createdAt: ago(80), escalatedAt: ago(30) },
  ], now);
  assert.deepStrictEqual(escalate, ['b']);
});

test('only runs in Indian working hours', () => {
  assert.strictEqual(inWorkingHours(new Date('2026-12-17T07:00:00Z')), true); // 12:30 IST
  assert.strictEqual(inWorkingHours(new Date('2026-12-17T20:00:00Z')), false); // 01:30 IST
});
