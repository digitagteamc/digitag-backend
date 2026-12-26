// Smart Match scoring: pure functions, no database. Each scorer returns
// { score (0-100), reasons: short strings for "Why this match" }.
//
// Creator  ↔ campaign: category, budget vs rate card, location, Instagram quality, freshness.
// Freelancer ↔ campaign: category/skills, budget vs hourly rate, location, track record, freshness.
// Person for a person (no campaign): category, location, Instagram / track record.

const DAY = 24 * 60 * 60 * 1000;
const STOP = new Set(['and', 'the', 'for', 'with', 'content', 'creator', 'creators', 'media', 'pages', 'campaign', 'awareness', 'launch', 'brand', 'promotion', 'collab', 'new', 'our']);

/** Lower-case words of 3+ letters, minus filler words ("Lifestyle & Living" → lifestyle, living). */
function words(s) {
  return String(s || '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

/** Loose topic match: any shared word, or a shared 4-letter stem ("Editor" ~ "Video Editing"). */
function topicMatch(a, b) {
  const wa = words(a);
  const wb = words(b);
  if (!wa.length || !wb.length) return false;
  const stems = new Set(wb.map((w) => w.slice(0, 4)));
  return wa.some((w) => wb.includes(w) || (w.length >= 4 && stems.has(w.slice(0, 4))));
}

/** First part of a location, lower-cased ("Hyderabad, Telangana, India" → "hyderabad"). */
function city(loc) {
  const c = String(loc || '').split(',')[0].trim().toLowerCase();
  return c || null;
}

function compactRupees(n) {
  if (n >= 100_000) return `₹${(n / 100_000).toFixed(1).replace(/\.0$/, '')}L`;
  if (n >= 1_000) return `₹${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return `₹${n}`;
}

function compactCount(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function campaignBudget(c) {
  return c.budgetMax || c.budgetMin || null;
}

function instagramPoints(ig, reasons) {
  if (!ig || ig.followers == null) return 0;
  let pts = 10;
  if (ig.engagementRate != null && ig.engagementRate >= 3) {
    pts += 10;
    reasons.push(`${ig.engagementRate > 20 ? '20%+' : ig.engagementRate.toFixed(1) + '%'} engagement`);
  } else if (ig.engagementRate != null && ig.engagementRate >= 1) {
    pts += 5;
  }
  if (!reasons.some((r) => r.includes('engagement'))) reasons.push(`${compactCount(ig.followers)} followers`);
  return pts;
}

/**
 * How well a person fits a campaign. `person`: { role, categoryNames, skills,
 * location, startingRate, hourlyRate, preferredCollabType, instagram,
 * completedCollabs, rating }. `campaign`: { category, budgetMin, budgetMax,
 * location, collaborationType, createdAt }.
 */
function scorePersonForCampaign(person, campaign, now = new Date()) {
  const reasons = [];
  let score = 0;

  // Category / skills (35)
  // Many campaigns leave category empty and name it in the title instead.
  const topics = [...(person.categoryNames || []), ...(person.role === 'FREELANCER' ? person.skills || [] : [])];
  const campaignTopic = campaign.category || campaign.title || '';
  const hit = campaignTopic && topics.find((t) => topicMatch(t, campaignTopic));
  if (hit) {
    score += 35;
    reasons.push(campaign.category || hit);
  }

  // Budget vs price (20)
  const budget = campaignBudget(campaign);
  if (person.role === 'CREATOR') {
    if (budget && person.startingRate) {
      if (budget >= person.startingRate) {
        score += 20;
        reasons.push(`${compactRupees(budget)} budget fits`);
      } else if (budget >= person.startingRate * 0.6) {
        score += 8;
      }
    } else if (budget) {
      score += 8;
      reasons.push(`${compactRupees(budget)} budget`);
    }
    if (campaign.collaborationType === 'UNPAID' && person.preferredCollabType === 'PAID') score -= 15;
  } else if (budget) {
    score += 12;
    reasons.push(`${compactRupees(budget)} budget`);
  }

  // Location (15): same city, or open to anywhere
  if (campaign.location && person.location) {
    if (city(campaign.location) === city(person.location)) {
      score += 15;
      reasons.push(person.location.split(',')[0].trim());
    }
  } else if (!campaign.location) {
    score += 6;
  }

  // Quality (20): Instagram for creators, track record for freelancers
  if (person.role === 'CREATOR') {
    score += instagramPoints(person.instagram, reasons);
  } else {
    if ((person.completedCollabs || 0) > 0) {
      score += 10;
      reasons.push(`${person.completedCollabs} project${person.completedCollabs === 1 ? '' : 's'} done`);
    }
    if (person.rating?.count && person.rating.average >= 4) {
      score += 10;
      reasons.push(`★ ${person.rating.average.toFixed(1)}`);
    }
  }

  // Freshness (10): new campaigns first
  const age = now.getTime() - new Date(campaign.createdAt).getTime();
  if (age <= 3 * DAY) {
    score += 10;
    reasons.push('New');
  } else if (age <= 10 * DAY) {
    score += 5;
  }

  return { score: Math.max(0, Math.min(100, score)), reasons: reasons.slice(0, 4) };
}

/**
 * A person shown to someone with no campaign to match against: shared
 * category / industry (35), same city (15), Instagram or track record (20),
 * rate set (10), recently joined (10).
 */
function scorePersonForViewer(person, viewer, now = new Date()) {
  const reasons = [];
  let score = 0;
  const viewerTopics = [...(viewer.categoryNames || []), ...(viewer.industry ? [viewer.industry] : [])];
  const personTopics = [...(person.categoryNames || []), ...(person.skills || [])];
  const shared = personTopics.find((t) => viewerTopics.some((v) => topicMatch(t, v)));
  if (shared) {
    score += 35;
    reasons.push(shared);
  } else if (person.categoryNames?.[0]) {
    reasons.push(person.categoryNames[0]);
  }
  if (viewer.location && person.location && city(viewer.location) === city(person.location)) {
    score += 15;
    reasons.push(person.location.split(',')[0].trim());
  }
  if (person.role === 'CREATOR') {
    score += instagramPoints(person.instagram, reasons);
    if (person.startingRate) {
      score += 10;
      reasons.push(`From ${compactRupees(person.startingRate)}`);
    }
  } else {
    if ((person.completedCollabs || 0) > 0) {
      score += 10;
      reasons.push(`${person.completedCollabs} project${person.completedCollabs === 1 ? '' : 's'} done`);
    }
    if (person.rating?.count && person.rating.average >= 4) score += 10;
    if (person.hourlyRate) {
      score += 10;
      reasons.push(`₹${Math.round(person.hourlyRate)}/hr`);
    }
  }
  if (person.createdAt && now.getTime() - new Date(person.createdAt).getTime() <= 14 * DAY) {
    score += 10;
    reasons.push('New on Digitag');
  }
  return { score: Math.max(0, Math.min(100, score)), reasons: reasons.slice(0, 4) };
}

/** Small stable hash, so equal scores rotate day to day instead of always the same order. */
function dailyTiebreak(viewerId, targetId, now = new Date()) {
  const s = `${viewerId}:${targetId}:${now.toISOString().slice(0, 10)}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

module.exports = { topicMatch, city, scorePersonForCampaign, scorePersonForViewer, dailyTiebreak, words };
