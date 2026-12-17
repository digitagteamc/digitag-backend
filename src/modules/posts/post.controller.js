const asyncHandler = require('../../utils/asyncHandler');
const { success } = require('../../utils/apiResponse');
const MESSAGES = require('../../constants/messages');
const STATUS = require('../../constants/statusCodes');
const service = require('./post.service');
const uploadService = require('../uploads/upload.service');
const { isCompanyRole } = require('../../constants/roles');
const { assertApprovedBrand } = require('../brands/brandApproval');

async function attachUploadedImage(req) {
  if (!req.file) return;
  const { key, url } = await uploadService.handleImageUpload(req.file, {
    prefix: `posts/${req.user.id}`,
  });
  req.body.imageKey = key;
  req.body.imageUrl = url;
}

// Create uses .array('images', 3) — up to 3 work-sample images for
// portfolio-category posts, everything else still just sends one.
async function attachUploadedImages(req) {
  if (!req.files || !req.files.length) return;
  const uploaded = await Promise.all(
    req.files.map((f) => uploadService.handleImageUpload(f, { prefix: `posts/${req.user.id}` })),
  );
  req.body.imageUrls = uploaded.map((u) => u.url);
  req.body.imageKeys = uploaded.map((u) => u.key);
  // Legacy singular fields mirror the first image, for any consumer still
  // reading them directly.
  req.body.imageUrl = uploaded[0].url;
  req.body.imageKey = uploaded[0].key;
}

const create = asyncHandler(async (req, res) => {
  // Check before uploading so an unapproved brand doesn't leave orphaned images in S3.
  if (isCompanyRole(req.user.role)) await assertApprovedBrand(req.user.id);
  await attachUploadedImages(req);
  const data = await service.createPost(req.user, req.body);
  return success(res, { statusCode: STATUS.CREATED, message: MESSAGES.POST.CREATED, data });
});

const update = asyncHandler(async (req, res) => {
  await attachUploadedImage(req);
  const data = await service.updatePost(req.user, req.params.id, req.body);
  return success(res, { message: MESSAGES.POST.UPDATED, data });
});

const remove = asyncHandler(async (req, res) => {
  await service.deletePost(req.user, req.params.id);
  return success(res, { message: MESSAGES.POST.DELETED });
});

const getById = asyncHandler(async (req, res) => {
  const data = await service.getPostById(req.params.id, req.user?.id);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data });
});

const myPosts = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listMyPosts(req.user, req.query);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
});

const userPosts = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listUserPosts(req.params.userId, req.query, req.user?.id);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
});

const save = asyncHandler(async (req, res) => {
  const data = await service.savePost(req.user.id, req.params.id);
  return success(res, { message: 'Post saved', data });
});

const unsave = asyncHandler(async (req, res) => {
  const data = await service.unsavePost(req.user.id, req.params.id);
  return success(res, { message: 'Post unsaved', data });
});

const savedPosts = asyncHandler(async (req, res) => {
  const { items, meta } = await service.listSavedPosts(req.user.id, req.query);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: items, meta });
});

const savedPostIds = asyncHandler(async (req, res) => {
  const ids = await service.getSavedPostIds(req.user.id);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data: ids });
});

const boost = asyncHandler(async (req, res) => {
  const data = await service.boostPost(req.user, req.params.id);
  return success(res, { message: 'Post boosted for 24 hours', data });
});

const boostQuota = asyncHandler(async (req, res) => {
  const data = await service.getBoostQuota(req.user.id);
  return success(res, { message: MESSAGES.GENERIC.FETCHED, data });
});

const updateStatus = asyncHandler(async (req, res) => {
  const data = await service.updatePostStatus(req.user, req.params.id, req.body.status, { declinePending: req.body.declinePending === true });
  return success(res, { message: 'Post status updated', data });
});

module.exports = { create, update, remove, getById, myPosts, userPosts, save, unsave, savedPosts, savedPostIds, boost, boostQuota, updateStatus };
