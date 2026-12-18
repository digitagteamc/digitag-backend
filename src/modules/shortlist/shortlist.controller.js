const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const service = require('./shortlist.service');
const { explicitPaging } = require('../../utils/pagination');

const list = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.list(req.user, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});
const ids = asyncHandler(async (req, res) => success(res, { message: 'Fetched successfully', data: await service.ids(req.user) }));
const add = asyncHandler(async (req, res) => success(res, { message: 'Added to shortlist', data: await service.add(req.user, req.params.userId) }));
const remove = asyncHandler(async (req, res) => success(res, { message: 'Removed from shortlist', data: await service.remove(req.user, req.params.userId) }));

module.exports = { list, ids, add, remove };
