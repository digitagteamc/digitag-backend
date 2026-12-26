// Gig ↔ freelancer fit (pure): skill words against the freelancer's skills
// and categories, same city, pay vs their hourly rate.
const { topicMatch, city } = require('../matches/match.scoring');

/** How well a gig fits a freelancer, 0-100, with short reasons. */
function scoreGigForFreelancer(gig, f) {
  let score = 0;
  const reasons = [];
  const topic = `${gig.gigSkill || ''} ${gig.title || ''}`;
  const theirs = [...(f.skills || []), ...(f.categoryNames || [])].join(' ');
  if (theirs && topicMatch(topic, theirs)) {
    score += 60;
    reasons.push('Matches your skills');
  }
  const gc = city(gig.location);
  if (gc && gc === city(f.location)) {
    score += 25;
    reasons.push('In your city');
  } else if (gig.remoteOk) {
    score += 10;
    reasons.push('Remote OK');
  }
  if (f.hourlyRate && gig.budgetMin && gig.budgetMin >= Number(f.hourlyRate) * 2) {
    score += 15;
    reasons.push('Good pay');
  }
  return { score: Math.min(score, 100), reasons };
}

module.exports = { scoreGigForFreelancer };
