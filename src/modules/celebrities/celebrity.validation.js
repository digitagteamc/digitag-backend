const Joi = require('joi');
const { uuid, pagination } = require('../../validations/common.validation');

const celebrityIdParam = Joi.object({ id: uuid.required() });
const requestIdParam = Joi.object({ requestId: uuid.required() });

const createRequest = Joi.object({
  kind: Joi.string().valid('COLLAB', 'MESSAGE').default('COLLAB'),
  message: Joi.string().trim().min(10).max(1000).required(),
  campaignName: Joi.string().trim().max(120).allow('', null).optional(),
  budget: Joi.number().min(0).max(1e10).precision(2).allow(null).optional(),
});

const myRequestsQuery = pagination.keys({
  celebrityId: uuid.optional(),
});

const STATUSES = ['PENDING', 'CONTACTED', 'ACCEPTED', 'DECLINED', 'CANCELLED'];

const adminListQuery = pagination.keys({
  status: Joi.string().valid(...STATUSES).optional(),
  celebrityId: uuid.optional(),
  search: Joi.string().trim().max(120).allow('').optional(),
});

const adminUpdate = Joi.object({
  status: Joi.string().valid('PENDING', 'CONTACTED', 'ACCEPTED', 'DECLINED').optional(),
  adminNote: Joi.string().trim().max(1000).allow('', null).optional(),
}).or('status', 'adminNote');

module.exports = { celebrityIdParam, requestIdParam, createRequest, myRequestsQuery, adminListQuery, adminUpdate };
