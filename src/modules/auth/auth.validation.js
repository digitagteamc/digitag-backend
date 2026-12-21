const Joi = require('joi');
const { mobileNumber, countryCode, uuid } = require('../../validations/common.validation');
const { PUBLIC_SIGNUP_ROLES } = require('../../constants/roles');

const sendOtpSchema = Joi.object({
  mobileNumber: mobileNumber.required(),
  countryCode: countryCode.optional(),
  role: Joi.string().valid(...PUBLIC_SIGNUP_ROLES).required(),
  categoryId: uuid.optional(),
});

const verifyOtpSchema = Joi.object({
  mobileNumber: mobileNumber.required(),
  countryCode: countryCode.optional(),
  code: Joi.string().pattern(/^\d{4,10}$/).required(),
  role: Joi.string().valid(...PUBLIC_SIGNUP_ROLES).required(),
  categoryId: uuid.optional(),
});

const refreshTokenSchema = Joi.object({
  refreshToken: Joi.string().required(),
});

const logoutSchema = Joi.object({
  refreshToken: Joi.string().optional(),
});

const switchRoleSchema = Joi.object({
  role: Joi.string().valid(...PUBLIC_SIGNUP_ROLES).required(),
});

const verifyFirebaseSchema = Joi.object({
  idToken: Joi.string().required(),
  role: Joi.string().valid(...PUBLIC_SIGNUP_ROLES).required(),
  categoryId: uuid.optional(),
});

const webLoginSchema = Joi.object({
  idToken: Joi.string().max(5000).required(),
});

const webSignupSchema = Joi.object({
  idToken: Joi.string().max(5000).required(),
  role: Joi.string().valid('CREATOR', 'FREELANCER', 'BRAND', 'AGENCY').required(),
  name: Joi.string().trim().min(2).max(100).required(),
  email: Joi.string().trim().email({ tlds: { allow: false } }).max(150).required(),
  companyName: Joi.when('role', {
    is: Joi.valid('BRAND', 'AGENCY'),
    then: Joi.string().trim().min(2).max(150).required(),
    otherwise: Joi.string().trim().max(150).allow('', null).optional(),
  }),
});

const selectProfileSchema = Joi.object({
  profileId: uuid.required(),
});

module.exports = { webLoginSchema, webSignupSchema, sendOtpSchema, verifyOtpSchema, verifyFirebaseSchema, refreshTokenSchema, logoutSchema, switchRoleSchema, selectProfileSchema };
