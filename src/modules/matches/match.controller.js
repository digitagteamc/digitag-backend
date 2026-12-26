const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const service = require('./match.service');

const list = asyncHandler(async (req, res) => {
  const data = await service.getMatches(req.user.id, { limit: Number(req.query.limit) || 5 });
  return success(res, { message: 'Matches fetched', data });
});

const dismiss = asyncHandler(async (req, res) => {
  const data = await service.dismiss(req.user.id, req.body.kind, req.body.targetId);
  return success(res, { message: 'Match hidden', data });
});

module.exports = { list, dismiss };
