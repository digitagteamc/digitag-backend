const ROLES = Object.freeze({
  CREATOR: 'CREATOR',
  FREELANCER: 'FREELANCER',
  BRAND: 'BRAND',
  AGENCY: 'AGENCY',
  ADMIN: 'ADMIN',
});

const ROLE_VALUES = Object.values(ROLES);

const PUBLIC_SIGNUP_ROLES = [ROLES.CREATOR, ROLES.FREELANCER, ROLES.BRAND, ROLES.AGENCY];

// Company accounts: Brands and Agencies. Both register a company profile (the
// BrandProfile table), wait for admin approval, and post requirement
// campaigns that Creators / Freelancers respond to.
const COMPANY_ROLES = Object.freeze([ROLES.BRAND, ROLES.AGENCY]);
const isCompanyRole = (role) => COMPANY_ROLES.includes(role);

const OPPOSITE_FEED_ROLE = Object.freeze({
  [ROLES.CREATOR]: [ROLES.FREELANCER],
  [ROLES.FREELANCER]: [ROLES.CREATOR],
  [ROLES.BRAND]: [ROLES.CREATOR, ROLES.FREELANCER],
  [ROLES.AGENCY]: [ROLES.CREATOR, ROLES.FREELANCER],
});

// Who a collaboration request may be sent to. Same as OPPOSITE_FEED_ROLE plus
// Brands: Creators/Freelancers reach a Brand only by tapping "Collab" on one of
// its requirement posts (enforced in collaboration.service.js). Kept separate
// from OPPOSITE_FEED_ROLE so brand posts don't leak into the regular Home feed.
const COLLAB_TARGET_ROLES = Object.freeze({
  [ROLES.CREATOR]: [ROLES.FREELANCER, ROLES.BRAND, ROLES.AGENCY],
  [ROLES.FREELANCER]: [ROLES.CREATOR, ROLES.BRAND, ROLES.AGENCY],
  [ROLES.BRAND]: [ROLES.CREATOR, ROLES.FREELANCER],
  // Agencies never contact anyone in the app: they go through the TeamC team.
  // Creators / Freelancers can still respond ("Interested") to an agency's
  // campaign, which the agency sees but cannot turn into a chat or call.
  [ROLES.AGENCY]: [],
});

module.exports = { ROLES, ROLE_VALUES, PUBLIC_SIGNUP_ROLES, COMPANY_ROLES, isCompanyRole, OPPOSITE_FEED_ROLE, COLLAB_TARGET_ROLES };
