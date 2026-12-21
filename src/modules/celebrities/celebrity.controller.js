const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const STATUS = require('../../constants/statusCodes');
const service = require('./celebrity.service');

const followStatus = asyncHandler(async (req, res) =>
  success(res, { message: 'Fetched successfully', data: await service.followStatus(req.user.id, req.params.id) }));

const follow = asyncHandler(async (req, res) =>
  success(res, { message: 'Now following', data: await service.follow(req.user, req.params.id) }));

const unfollow = asyncHandler(async (req, res) =>
  success(res, { message: 'Unfollowed', data: await service.unfollow(req.user.id, req.params.id) }));

const createRequest = asyncHandler(async (req, res) =>
  success(res, {
    statusCode: STATUS.CREATED,
    message: 'Request sent to the Digitag team',
    data: await service.createRequest(req.user, req.params.id, req.body),
  }));

const myRequests = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listMyRequests(req.user.id, req.query);
  return success(res, { message: 'Fetched successfully', data: items, meta });
});

const cancelRequest = asyncHandler(async (req, res) =>
  success(res, { message: 'Request cancelled', data: await service.cancelRequest(req.user.id, req.params.requestId) }));

const adminList = asyncHandler(async (req, res) => {
  const { items, meta } = await service.adminList(req.query);
  return success(res, { message: 'Fetched successfully', data: items, meta });
});

const adminUpdate = asyncHandler(async (req, res) =>
  success(res, { message: 'Updated', data: await service.adminUpdate(req.params.requestId, req.body) }));

module.exports = { followStatus, follow, unfollow, createRequest, myRequests, cancelRequest, adminList, adminUpdate };
