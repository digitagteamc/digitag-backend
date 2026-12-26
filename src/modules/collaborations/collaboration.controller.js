const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const STATUS = require('../../constants/statusCodes');
const service = require('./collaboration.service');
const { explicitPaging } = require('../../utils/pagination');

const create = asyncHandler(async (req, res) => {
  const data = await service.createCollaboration(req.user.id, req.body, req.user.role);
  return success(res, { statusCode: STATUS.CREATED, message: 'Collaboration request sent', data });
});

const list = asyncHandler(async (req, res) => {
  const paging = explicitPaging(req);
  const data = await service.listCollaborations(req.user.id, req.query, paging);
  if (paging) return success(res, { message: 'Fetched successfully', data: data.items, meta: data.meta });
  return success(res, { message: 'Fetched successfully', data });
});

const respond = asyncHandler(async (req, res) => {
  const data = await service.respondToCollaboration(req.user.id, req.params.id, req.body.action, { note: req.body.note, contentLink: req.body.contentLink });
  return success(res, { message: req.body.action === 'SUBMIT_CONTENT' ? 'Content marked as sent' : `Request ${data.status.toLowerCase()}`, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancelCollaboration(req.user.id, req.params.id);
  return success(res, { message: 'Request cancelled', data });
});

const withUser = asyncHandler(async (req, res) => {
  const data = await service.getCollaborationWith(req.user.id, req.params.userId, req.query.postId || null);
  return success(res, { message: 'Fetched successfully', data });
});

const withUserByPost = asyncHandler(async (req, res) => {
  const data = await service.getCollaborationsWithByPost(req.user.id, req.params.userId);
  return success(res, { message: 'Fetched successfully', data });
});

const postResults = asyncHandler(async (req, res) => {
  const data = await service.getPostResults(req.user.id, req.params.id);
  return success(res, { message: 'Fetched successfully', data });
});

const quota = asyncHandler(async (req, res) => {
  const data = await service.getCollabRequestQuota(req.user.id);
  return success(res, { message: 'Fetched successfully', data });
});

module.exports = {
  postResults, create, list, respond, cancel, withUser, withUserByPost, quota };
