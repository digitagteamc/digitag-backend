const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const MESSAGES = require('../../constants/messages');
const STATUS = require('../../constants/statusCodes');
const service = require('./brandRequirement.service');
const invites = require('./campaignInvite.service');
const responses = require('./campaignResponses.service');

const create = asyncHandler(async (req, res) => {
  const data = await service.createRequirement(req.user, req.body);
  return success(res, { statusCode: STATUS.CREATED, message: MESSAGES.GENERIC.CREATED, data });
});

const listMine = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listMyRequirements(req.user, req.query);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
});

const listOpen = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listOpenRequirements(req.user, req.query);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
});

const getById = asyncHandler(async (req, res) => {
  const data = await service.getRequirementById(req.user, req.params.id);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data });
});

const listResponses = asyncHandler(async (req, res) => {
  const data = await responses.listResponses(req.user, req.params.id, req.query);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data });
});

const saveResponse = asyncHandler(async (req, res) => {
  const data = await responses.setSaved(req.user, req.params.id, req.params.collabId, req.body.saved);
  return success(res, { message: req.body.saved ? 'Saved for later' : 'Removed from saved', data });
});

const declineRemaining = asyncHandler(async (req, res) => {
  const data = await responses.declineRemaining(req.user, req.params.id, req.body);
  return success(res, { message: 'Remaining responses declined', data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.updateRequirement(req.user, req.params.id, req.body);
  return success(res, { message: 'Campaign updated', data });
});

const inviteOptions = asyncHandler(async (req, res) => {
  const data = await invites.inviteOptions(req.user, req.query.userId);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data });
});

const invite = asyncHandler(async (req, res) => {
  const data = await invites.inviteToCampaign(req.user, req.params.id, req.body.userId);
  return success(res, { statusCode: STATUS.CREATED, message: 'Invite sent', data });
});

module.exports = { listResponses, saveResponse, declineRemaining, update, create, listMine, listOpen, getById, inviteOptions, invite };
