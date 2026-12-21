/* global Buffer */
const crypto = require('crypto');
const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');

/*
 * Team Connect runs the work for creators who buy a package or a single service on the website.
 * Digitag stays the shop (money and identity); Team Connect is told about each paid purchase and
 * can read purchases back to catch up. Neither side touches the other's database.
 *
 *  - purchase.paid: POSTed to TEAMC_WEBHOOK_URL once a purchase is first marked paid, signed with
 *    X-Digitag-Signature = hex HMAC-SHA256(raw body, TEAMC_WEBHOOK_SECRET). Retried with backoff;
 *    anything still missed is picked up by Team Connect's read-back sync.
 *  - Read-back API (X-Server-Key: TEAMC_SERVER_KEY): paid purchases since a time, and one user.
 * Amounts are paise. Prices stay only here.
 */

const RETRY_DELAYS_MS = [0, 10_000, 60_000, 5 * 60_000, 30 * 60_000];

const configured = () => Boolean(env.TEAM_CONNECT.webhookUrl && env.TEAM_CONNECT.webhookSecret);

/** The event body for one paid purchase (the shape Team Connect expects). */
function toEvent(p) {
  return {
    event: 'purchase.paid',
    purchaseId: p.id,
    userId: p.userId,
    itemType: p.itemType,
    itemKey: p.itemKey,
    itemName: p.itemName,
    baseAmount: p.baseAmount,
    gstAmount: p.gstAmount,
    totalAmount: p.totalAmount,
    currency: p.currency,
    periodStart: p.periodStart ? p.periodStart.toISOString() : null,
    periodEnd: p.periodEnd ? p.periodEnd.toISOString() : null,
    paidAt: (p.paidAt || p.updatedAt).toISOString(),
    customer: { name: p.customerName, phone: p.customerPhone, email: p.customerEmail },
    gstin: p.gstin,
    businessName: p.businessName,
    razorpayPaymentId: p.razorpayPaymentId,
  };
}

const sign = (raw, secret) => crypto.createHmac('sha256', secret).update(raw).digest('hex');

async function send(body) {
  const res = await fetch(env.TEAM_CONNECT.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Digitag-Signature': sign(body, env.TEAM_CONNECT.webhookSecret) },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Team Connect answered ${res.status}`);
}

/**
 * Tells Team Connect a purchase was paid. Never throws and never delays the buyer: it runs in the
 * background and retries (Team Connect ignores repeats, so a retry can never open a second period).
 */
function notifyPurchasePaid(purchase, attempt = 0) {
  if (!configured() || !purchase || purchase.status !== 'PAID') return;
  const body = JSON.stringify(toEvent(purchase));
  const timer = setTimeout(async () => {
    try {
      await send(body);
      logger.info('[team-connect] purchase.paid delivered', { id: purchase.id, attempt });
    } catch (err) {
      const next = attempt + 1;
      if (next < RETRY_DELAYS_MS.length) {
        logger.warn('[team-connect] purchase.paid failed, will retry', { id: purchase.id, attempt, error: err.message });
        notifyPurchasePaid(purchase, next);
      } else {
        logger.error('[team-connect] purchase.paid gave up (Team Connect will catch up by sync)', { id: purchase.id, error: err.message });
      }
    }
  }, RETRY_DELAYS_MS[attempt]);
  timer.unref?.();
}

/** X-Server-Key check for the read-back API (constant time). */
function validServerKey(given) {
  const key = env.TEAM_CONNECT.serverKey;
  if (!key || !given) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const PAGE = 200;

/** Paid purchases at or after `since` (oldest first), a page at a time; nextSince continues. */
async function purchasesSince(since) {
  const from = since ? new Date(since) : new Date(0);
  if (Number.isNaN(from.getTime())) return { items: [], nextSince: null };
  const rows = await prisma.webPurchase.findMany({
    where: { status: 'PAID', paidAt: { gte: from } },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
    take: PAGE,
  });
  const last = rows[rows.length - 1];
  return {
    items: rows.map(toEvent),
    nextSince: rows.length === PAGE && last.paidAt.getTime() > from.getTime() ? last.paidAt.toISOString() : null,
  };
}

/** One user's name, phone, email and channels (for the client profile in Team Connect). */
async function userForTeamConnect(id) {
  const u = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true, role: true, mobileNumber: true, countryCode: true,
      creatorProfile: {
        select: {
          name: true, email: true, location: true, languages: true, categories: true,
          instagramHandle: true, instagramFollowers: true, youtubeHandle: true, youtubeFollowers: true,
          facebookHandle: true, facebookFollowers: true,
        },
      },
      freelancerProfile: { select: { name: true, email: true } },
    },
  });
  if (!u) return null;
  const c = u.creatorProfile || {};
  const f = u.freelancerProfile || {};
  const channel = (handle, followers) => (handle ? { handle, followers: followers ?? null } : undefined);
  return {
    id: u.id,
    // Packages are for every Digitag user: CREATOR, FREELANCER, …
    role: u.role,
    name: c.name || f.name || null,
    phone: `${u.countryCode || '+91'}${u.mobileNumber}`,
    email: c.email || f.email || null,
    city: c.location || null,
    languages: c.languages || [],
    niche: (c.categories || []).join(', ') || null,
    channels: {
      instagram: channel(c.instagramHandle, c.instagramFollowers),
      youtube: channel(c.youtubeHandle, c.youtubeFollowers),
      facebook: channel(c.facebookHandle, c.facebookFollowers),
    },
  };
}

/**
 * Users matching a name, phone or email (at least 3 characters), for Team Connect's "Add client":
 * a client who pays outside Digitag is linked to their Digitag account when they have one.
 */
async function searchUsersForTeamConnect(q) {
  const term = String(q || '').trim().slice(0, 100);
  if (term.length < 3) return [];
  const digits = term.replace(/\D/g, '');
  const named = { contains: term, mode: 'insensitive' };
  const rows = await prisma.user.findMany({
    where: {
      status: 'ACTIVE',
      OR: [
        // Phone: the last 10 digits, so "+91 98765 43210" finds 9876543210.
        ...(digits.length >= 3 ? [{ mobileNumber: { contains: digits.slice(-10) } }] : []),
        { creatorProfile: { is: { OR: [{ name: named }, { email: named }] } } },
        { freelancerProfile: { is: { OR: [{ name: named }, { email: named }] } } },
      ],
    },
    select: {
      id: true, role: true, mobileNumber: true, countryCode: true,
      creatorProfile: { select: { name: true, email: true, location: true } },
      freelancerProfile: { select: { name: true, email: true, location: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return rows.map((u) => ({
    id: u.id,
    role: u.role,
    name: u.creatorProfile?.name || u.freelancerProfile?.name || null,
    phone: `${u.countryCode || '+91'}${u.mobileNumber}`,
    email: u.creatorProfile?.email || u.freelancerProfile?.email || null,
    city: u.creatorProfile?.location || u.freelancerProfile?.location || null,
  }));
}

module.exports = { notifyPurchasePaid, validServerKey, purchasesSince, userForTeamConnect, searchUsersForTeamConnect, toEvent, sign };
