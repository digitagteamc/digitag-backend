const { Router } = require('express');

const controller = require('./brandRequirement.controller');
const schemas = require('./brandRequirement.validation');
const { authenticate } = require('../../middlewares/authMiddleware');
const { authorize } = require('../../middlewares/roleMiddleware');
const { validateRequest } = require('../../middlewares/validateMiddleware');
const { idParam } = require('../../validations/common.validation');
const { ROLES, COMPANY_ROLES } = require('../../constants/roles');

const router = Router();

// "Invite to campaign" from a profile: my live campaigns marked for that person, then send.
router.get('/invite-options', authenticate, authorize(...COMPANY_ROLES), validateRequest({ query: schemas.inviteOptionsQuery }), controller.inviteOptions);
router.post('/:id/invites', authenticate, authorize(...COMPANY_ROLES), validateRequest({ params: idParam, body: schemas.inviteBody }), controller.invite);

// Owner's responses screen: tabs + sort, save for later, decline the rest.
router.get('/:id/responses', authenticate, authorize(...COMPANY_ROLES), validateRequest({ params: idParam, query: schemas.responsesQuery }), controller.listResponses);
router.patch('/:id/responses/:collabId/save', authenticate, authorize(...COMPANY_ROLES), validateRequest({ params: schemas.responseParams, body: schemas.saveBody }), controller.saveResponse);
router.post('/:id/responses/decline-remaining', authenticate, authorize(...COMPANY_ROLES), validateRequest({ params: idParam, body: schemas.declineRemainingBody }), controller.declineRemaining);

router.get('/mine', authenticate, authorize(...COMPANY_ROLES), validateRequest({ query: schemas.listQuery }), controller.listMine);

// "Opportunities For You" — Creator/Freelancer browsing open brand requirements.
router.get(
  '/open',
  authenticate,
  authorize(ROLES.CREATOR, ROLES.FREELANCER),
  validateRequest({ query: schemas.listQuery }),
  controller.listOpen,
);

router.get(
  '/:id',
  authenticate,
  authorize(ROLES.CREATOR, ROLES.FREELANCER, ...COMPANY_ROLES),
  validateRequest({ params: idParam }),
  controller.getById,
);

router.post(
  '/',
  authenticate,
  authorize(...COMPANY_ROLES),
  validateRequest({ body: schemas.createRequirementSchema }),
  controller.create,
);

// Owner edits budget / spots / deadline / audience / brief after launch.
router.patch(
  '/:id',
  authenticate,
  authorize(...COMPANY_ROLES),
  validateRequest({ params: idParam, body: schemas.updateRequirementSchema }),
  controller.update,
);

module.exports = router;
