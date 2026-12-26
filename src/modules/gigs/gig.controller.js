const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const STATUS = require('../../constants/statusCodes');
const service = require('./gig.service');
const { GIG_SKILLS } = require('./gig.validation');

const create = asyncHandler(async (req, res) => {
  const data = await service.createGig(req.user, req.body);
  return success(res, { statusCode: STATUS.CREATED, message: 'Gig posted', data });
});

const list = asyncHandler(async (req, res) => {
  const data = await service.listGigs(req.user, req.query);
  return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
});

const mine = asyncHandler(async (req, res) => {
  const data = await service.listMyGigs(req.user);
  return success(res, { message: 'Fetched successfully', data });
});

const detail = asyncHandler(async (req, res) => {
  const data = await service.getGig(req.user, req.params.id);
  return success(res, { message: 'Fetched successfully', data });
});

const setStatus = asyncHandler(async (req, res) => {
  const data = await service.setGigStatus(req.user, req.params.id, req.body.status);
  return success(res, { message: 'Gig updated', data });
});

const skills = asyncHandler(async (_req, res) => success(res, { message: 'Fetched successfully', data: GIG_SKILLS }));

module.exports = { create, list, mine, detail, setStatus, skills };
