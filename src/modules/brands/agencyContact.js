const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');
const { ROLES } = require('../../constants/roles');

// Agencies never talk to anyone directly in the app: no chat, no calls, no
// collaboration requests. They reach Creators / Freelancers / Brands only
// through the TeamC team. Creators / Freelancers can still respond to an
// agency's campaign ("Interested"), and the agency can shortlist or decline
// those responses, but a shortlist never opens a chat.
//
// Standalone (prisma-only) so the collaboration, conversation and call
// services can all use it without a require cycle.

const TEAMC_CONTACT = Object.freeze({
  phone: '+917680805720',
  whatsapp: '917680805720',
  email: 'support@thedigitag.ai',
});

const AGENCY_CONTACT_CODE = 'AGENCY_CONTACT_VIA_TEAMC';

function agencyContactError() {
  return ApiError.forbidden('Agencies connect with people through the TeamC team. Please contact TeamC.', {
    code: AGENCY_CONTACT_CODE,
    teamc: TEAMC_CONTACT,
  });
}

/** True when either user is an Agency account. */
async function involvesAgency(...userIds) {
  const ids = userIds.filter(Boolean);
  if (!ids.length) return false;
  const count = await prisma.user.count({ where: { id: { in: ids }, role: ROLES.AGENCY } });
  return count > 0;
}

/** Throws AGENCY_CONTACT_VIA_TEAMC when either user is an Agency account. */
async function assertNoAgencyContact(...userIds) {
  if (await involvesAgency(...userIds)) throw agencyContactError();
}

module.exports = { TEAMC_CONTACT, AGENCY_CONTACT_CODE, agencyContactError, involvesAgency, assertNoAgencyContact };
