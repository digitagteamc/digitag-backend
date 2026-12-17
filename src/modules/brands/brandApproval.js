const { prisma } = require('../../config/db');
const { ApiError } = require('../../utils/apiResponse');

// Standalone (prisma-only) so post / collaboration / ad-request services can
// use it without a require cycle through brand.service.js.

/** Throws unless this user is a brand (or agency — same company profile table)
 *  whose KYC an admin has approved. Gates posting requirements, collaborating
 *  and sending ad / celebrity requests. */
async function assertApprovedBrand(userId) {
  const profile = await prisma.brandProfile.findUnique({ where: { userId }, select: { approvalStatus: true } });
  if (!profile) throw ApiError.forbidden('Complete your company registration first', { code: 'BRAND_PROFILE_MISSING' });
  if (profile.approvalStatus === 'PENDING') {
    throw ApiError.forbidden('Your account is awaiting admin approval', { code: 'BRAND_PENDING_APPROVAL' });
  }
  if (profile.approvalStatus === 'REJECTED') {
    throw ApiError.forbidden('Your registration was not approved', { code: 'BRAND_REJECTED' });
  }
}

module.exports = { assertApprovedBrand };
