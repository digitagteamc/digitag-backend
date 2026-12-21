const { prisma } = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { ApiError } = require('../../utils/apiResponse');
const { displayName } = require('../../utils/userHelpers');
const { parsePagination, buildPaginationMeta } = require('../../utils/pagination');

/*
 * Agency intros — TeamC's queue. An Agency never contacts anyone in the app;
 * when it shortlists a response to its campaign, an AgencyIntro row is created
 * and TeamC is alerted (email now, WhatsApp once the AiSensy template exists).
 * TeamC then works the queue on the website admin: NEW → CONTACTED → CONNECTED
 * (or CLOSED), with a note.
 */

const personSelect = {
  id: true,
  role: true,
  mobileNumber: true,
  countryCode: true,
  creatorProfile: { select: { name: true, profilePicture: true, location: true, instagramHandle: true } },
  freelancerProfile: { select: { name: true, profilePicture: true, location: true, instagramHandle: true } },
  brandProfile: { select: { name: true, profilePicture: true, city: true, email: true } },
};

const introInclude = {
  collaboration: {
    select: {
      id: true,
      message: true,
      quoteAmount: true,
      sampleLinks: true,
      createdAt: true,
      respondedAt: true,
      sender: { select: personSelect },
      receiver: { select: personSelect },
      post: { select: { id: true, title: true, category: true, budget: true } },
    },
  },
};

const phoneOf = (u) => (u?.mobileNumber ? `${u.countryCode || '+91'} ${u.mobileNumber}` : null);

function shapePerson(u) {
  if (!u) return null;
  const p = u.creatorProfile || u.freelancerProfile || u.brandProfile || {};
  return {
    id: u.id,
    role: u.role,
    name: displayName(u),
    phone: phoneOf(u),
    email: u.brandProfile?.email || null,
    picture: p.profilePicture || null,
    location: p.location || p.city || null,
    instagram: p.instagramHandle || null,
  };
}

function shapeIntro(row) {
  const c = row.collaboration || {};
  return {
    id: row.id,
    status: row.status,
    adminNote: row.adminNote,
    handledBy: row.handledBy,
    handledAt: row.handledAt,
    createdAt: row.createdAt,
    // The agency is the receiver of the response; the talent sent it.
    agency: shapePerson(c.receiver),
    talent: shapePerson(c.sender),
    campaign: c.post ? { id: c.post.id, title: c.post.title, category: c.post.category, budget: c.post.budget } : null,
    pitch: { message: c.message || null, quoteAmount: c.quoteAmount ?? null, sampleLinks: c.sampleLinks || [] },
  };
}

// ---------- alerts ----------

async function emailTeamC(intro) {
  if ((env.EMAIL_PROVIDER || '').toLowerCase() !== 'resend' || !env.RESEND_API_KEY || !env.TEAMC_ALERT_EMAIL) return 'skipped';
  // Lazy-required so environments without Resend never load it.
  const { Resend } = require('resend');
  const { agency, talent, campaign, pitch } = intro;
  const lines = [
    `${agency?.name || 'An agency'} shortlisted ${talent?.name || 'someone'} (${(talent?.role || '').toLowerCase()}).`,
    '',
    `Campaign: ${campaign?.title || '—'}${campaign?.category ? ` · ${campaign.category}` : ''}${campaign?.budget ? ` · ${campaign.budget}` : ''}`,
    `Agency: ${agency?.name || '—'} · ${agency?.phone || 'no phone'}${agency?.email ? ` · ${agency.email}` : ''}`,
    `Talent: ${talent?.name || '—'} · ${talent?.phone || 'no phone'}${talent?.instagram ? ` · @${talent.instagram}` : ''}`,
    pitch?.quoteAmount != null ? `Quote: ₹${pitch.quoteAmount}` : null,
    pitch?.message ? `Pitch: ${pitch.message}` : null,
    '',
    'Open the Agency intros queue in the admin panel to mark it contacted / connected.',
  ].filter((l) => l !== null);
  const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
    from: env.EMAIL_FROM,
    to: [env.TEAMC_ALERT_EMAIL],
    subject: `New agency intro: ${agency?.name || 'Agency'} → ${talent?.name || 'talent'}`,
    text: lines.join('\n'),
  });
  if (error) throw new Error(error.message || 'Resend send failed');
  return 'sent';
}

async function whatsappTeamC(intro) {
  if (!env.AISENSY_API_KEY || !env.AISENSY_INTRO_CAMPAIGN_NAME || !env.TEAMC_ALERT_WHATSAPP) return 'skipped';
  const res = await fetch('https://backend.aisensy.com/campaign/t1/api/v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apiKey: env.AISENSY_API_KEY,
      campaignName: env.AISENSY_INTRO_CAMPAIGN_NAME,
      destination: env.TEAMC_ALERT_WHATSAPP.replace(/\D/g, ''),
      userName: 'TeamC',
      // Template body must have {{1}} agency, {{2}} talent, {{3}} campaign.
      templateParams: [intro.agency?.name || 'Agency', intro.talent?.name || 'Talent', intro.campaign?.title || 'campaign'],
    }),
  });
  if (!res.ok) throw new Error(`AiSensy ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
  return 'sent';
}

/**
 * Called after an Agency shortlists a response. Creates (or keeps) the intro and
 * alerts TeamC. Never throws — the shortlist itself has already succeeded.
 */
async function recordShortlist(collaborationId) {
  try {
    const row = await prisma.agencyIntro.upsert({
      where: { collaborationId },
      create: { collaborationId },
      update: {},
      include: introInclude,
    });
    const intro = shapeIntro(row);
    const [email, whatsapp] = await Promise.allSettled([emailTeamC(intro), whatsappTeamC(intro)]);
    logger.info('[AgencyIntro] shortlisted', {
      introId: row.id,
      email: email.status === 'fulfilled' ? email.value : `failed: ${email.reason?.message}`,
      whatsapp: whatsapp.status === 'fulfilled' ? whatsapp.value : `failed: ${whatsapp.reason?.message}`,
    });
  } catch (err) {
    logger.error('[AgencyIntro] record failed', { collaborationId, err: err.message });
  }
}

// ---------- admin queue ----------

async function listIntros(query = {}) {
  const { skip, take, page, limit } = parsePagination(query);
  const where = {};
  if (query.status) where.status = query.status;
  if (query.search) {
    const q = { contains: query.search, mode: 'insensitive' };
    const named = (rel) => ({
      OR: [
        { creatorProfile: { name: q } },
        { freelancerProfile: { name: q } },
        { brandProfile: { name: q } },
        { mobileNumber: q },
      ],
      ...rel,
    });
    where.collaboration = {
      OR: [{ sender: named() }, { receiver: named() }, { post: { title: q } }],
    };
  }
  const [rows, total, grouped] = await Promise.all([
    // Open work first: NEW, then CONTACTED; oldest first inside the open queue.
    prisma.agencyIntro.findMany({
      where,
      include: introInclude,
      orderBy: query.status && ['CONNECTED', 'CLOSED'].includes(query.status) ? { updatedAt: 'desc' } : { createdAt: 'asc' },
      skip,
      take,
    }),
    prisma.agencyIntro.count({ where }),
    prisma.agencyIntro.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const counts = { NEW: 0, CONTACTED: 0, CONNECTED: 0, CLOSED: 0 };
  for (const g of grouped) counts[g.status] = g._count._all;
  return { items: rows.map(shapeIntro), meta: { ...buildPaginationMeta({ total, page, limit }), counts } };
}

async function updateIntro(admin, id, { status, adminNote }) {
  const existing = await prisma.agencyIntro.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw ApiError.notFound('Intro not found');
  const data = {};
  if (status) Object.assign(data, { status, handledBy: admin?.name || admin?.email || 'admin', handledAt: new Date() });
  if (adminNote !== undefined) data.adminNote = adminNote || null;
  const row = await prisma.agencyIntro.update({ where: { id }, data, include: introInclude });
  await prisma.adminActivityLog
    .create({ data: { adminId: admin.id, adminName: admin.name, action: `Agency intro → ${row.status}`, target: id } })
    .catch(() => {});
  return shapeIntro(row);
}

module.exports = { recordShortlist, listIntros, updateIntro, shapeIntro };
