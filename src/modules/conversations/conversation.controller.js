const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const STATUS = require('../../constants/statusCodes');
const service = require('./conversation.service');
const { explicitPaging, pageOfArray } = require('../../utils/pagination');

const list = asyncHandler(async (req, res) => {
  const data = await service.listConversations(req.user.id);
  // Built + cached as one list (unread counts, presence); paged by slicing.
  const paging = explicitPaging(req);
  if (paging) {
    const { items, meta } = pageOfArray(data, paging);
    return success(res, { message: 'Fetched successfully', data: items, meta });
  }
  return success(res, { message: 'Fetched successfully', data });
});

const getById = asyncHandler(async (req, res) => {
  const data = await service.getConversationById(req.user.id, req.params.id);
  return success(res, { message: 'Fetched successfully', data });
});

const listMessages = asyncHandler(async (req, res) => {
  const data = await service.listMessages(req.user.id, req.params.id, req.query);
  return success(res, { message: 'Fetched successfully', data: data.items, meta: { nextCursor: data.nextCursor } });
});

const sendMessage = asyncHandler(async (req, res) => {
  const data = await service.sendMessage(req.user.id, req.params.id, req.body.content, req.body.imageUrl, req.body.replyToId, req.body.locationLat, req.body.locationLng);
  return success(res, { statusCode: STATUS.CREATED, message: 'Message sent', data });
});

const editMessage = asyncHandler(async (req, res) => {
  const data = await service.editMessage(req.user.id, req.params.id, req.params.msgId, req.body.content);
  return success(res, { message: 'Message updated', data });
});

const reactToMessage = asyncHandler(async (req, res) => {
  const data = await service.toggleReaction(req.user.id, req.params.id, req.params.msgId, req.body.emoji);
  return success(res, { message: 'Reaction updated', data });
});

const deleteMessage = asyncHandler(async (req, res) => {
  const data = await service.deleteMessage(req.user.id, req.params.id, req.params.msgId);
  return success(res, { message: 'Message deleted', data });
});

const openWith = asyncHandler(async (req, res) => {
  const data = await service.openConversationWith(req.user.id, req.body.userId);
  return success(res, { message: 'Conversation ready', data });
});

const getCallHistory = asyncHandler(async (req, res) => {
  const data = await service.getCallHistory(req.user.id, req.params.id);
  return success(res, { message: 'Fetched successfully', data });
});

module.exports = { list, getById, listMessages, sendMessage, editMessage, reactToMessage, deleteMessage, openWith, getCallHistory };
