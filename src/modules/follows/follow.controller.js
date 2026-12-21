const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const STATUS = require('../../constants/statusCodes');
const service = require('./follow.service');
const { explicitPaging } = require('../../utils/pagination');

const follow = asyncHandler(async (req, res) => {
  const data = await service.follow(req.user.id, req.params.userId, req.user.role);
  return success(res, { statusCode: STATUS.CREATED, message: 'Now following', data });
});

const unfollow = asyncHandler(async (req, res) => {
  const data = await service.unfollow(req.user.id, req.params.userId);
  return success(res, { message: 'Unfollowed', data });
});

const status = asyncHandler(async (req, res) => {
  const data = await service.status(req.user.id, req.params.userId);
  return success(res, { message: 'Fetched successfully', data });
});

const following = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.listFollowing(req.user.id, undefined, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});

const followers = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.listFollowers(req.user.id, undefined, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});

// Another user's public follow lists — same shape as the self variants,
// hidden entirely if either side has blocked the other (see service).
const userFollowing = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.listFollowing(req.params.userId, req.user.id, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});

const userFollowers = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.listFollowers(req.params.userId, req.user.id, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});

const suggestions = asyncHandler(async (req, res) => {
  const { data, meta } = await service.listSuggestions(req.user.id, req.query);
  return success(res, { message: 'Fetched successfully', data, meta });
});

const byCategory = asyncHandler(async (req, res) => {
  const { data, meta } = await service.listByCategory(req.user, req.query);
  return success(res, { message: 'Fetched successfully', data, meta });
});

const top = asyncHandler(async (req, res) => {
  const data = await service.listTop(req.user, req.query);
  return success(res, { message: 'Fetched successfully', data });
});

const similar = asyncHandler(async (req, res) => {
  const data = await service.listSimilar(req.user, req.params.userId, req.query);
  return success(res, { message: 'Fetched successfully', data });
});

const cities = asyncHandler(async (req, res) => {
  const data = await service.listCities(req.user, req.query);
  return success(res, { message: 'Fetched successfully', data });
});

module.exports = { follow, unfollow, status, following, followers, suggestions, byCategory, top, similar, cities, userFollowing, userFollowers };
