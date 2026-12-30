const { prisma } = require('../../config/db');
const otpService = require('../../services/otp/otp.service');
const tokenService = require('../../services/token/token.service');
const { ApiError } = require('../../utils/apiResponse');
const MESSAGES = require('../../constants/messages');
const env = require('../../config/env');
const { ROLES } = require('../../constants/roles');
const admin = require('../../config/firebase');
const categoryService = require('../categories/category.service');
const razorpay = require('../../config/razorpay');
const logger = require('../../utils/logger');
const { roleProfile } = require('../../utils/userHelpers');

/**
 * One phone number = one account. The User row's `role` field represents the
 * currently-active session role (Creator, Freelancer or Brand), not a one-time choice.
 * A single account can own both `creatorProfile` and `freelancerProfile` rows
 * and can freely switch between them via the /auth/switch-role endpoint.
 */

async function buildProfileMap(user) {
    if (!user) return { CREATOR: false, FREELANCER: false, BRAND: false, AGENCY: false };
    const query = user.accountId
        ? { accountId: user.accountId }
        : { mobileNumber: user.mobileNumber };
    const allUsers = await prisma.user.findMany({
        where: query,
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true }
    });
    return {
        CREATOR: Boolean(allUsers.find(u => u.role === 'CREATOR' && u.creatorProfile && u.creatorProfile.name)),
        FREELANCER: Boolean(allUsers.find(u => u.role === 'FREELANCER' && u.freelancerProfile && u.freelancerProfile.name)),
        BRAND: Boolean(allUsers.find(u => u.role === 'BRAND' && u.brandProfile && u.brandProfile.name)),
        // Agencies keep their company profile in the same BrandProfile table.
        AGENCY: Boolean(allUsers.find(u => u.role === 'AGENCY' && u.brandProfile && u.brandProfile.name)),
    };
}

/**
 * Finds the User row for (accountId, role), or creates one — atomically
 * safe against two concurrent requests racing to create the same one (a
 * double-tap on login, a network retry hitting the server twice, etc).
 *
 * Previously each call site here did a plain find-then-create: load the
 * account's users, check if one matches the role, create one if not. Two
 * requests arriving milliseconds apart could both see "not found" and both
 * create a row — two real User rows for the same (account, role), one of
 * which silently never gets a profile attached to it. Login would then
 * non-deterministically resolve to either one on any given day, since
 * nothing ordered which duplicate `.find()`/`findFirst()` returned. That's
 * exactly what happened to several real accounts (incident: 2026-08-06) —
 * a completed profile with a same-role "ghost" duplicate sitting next to it,
 * silently swapped in on login with no warning.
 *
 * The fix: create() first, and if a concurrent request already won the race,
 * the partial unique index on (accountId, role) for non-deleted rows (see
 * migration 20260806100000_add_user_account_role_unique) turns the loser's
 * insert into a unique-constraint error (Prisma code P2002) instead of a
 * second row — caught here and re-fetches the winner instead of duplicating.
 */
async function findOrCreateRoleUser(accountId, role, createData) {
    const existing = await prisma.user.findFirst({
        where: { accountId, role, status: { not: 'DELETED' } },
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
    });
    if (existing) return { user: existing, isNewUser: false };

    try {
        const created = await prisma.user.create({
            data: { accountId, role, ...createData },
            include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
        });
        return { user: created, isNewUser: true };
    } catch (err) {
        if (err.code === 'P2002') {
            const winner = await prisma.user.findFirst({
                where: { accountId, role, status: { not: 'DELETED' } },
                include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
            });
            if (winner) return { user: winner, isNewUser: false };
        }
        throw err;
    }
}

async function initiateOtp({ mobileNumber, countryCode = '+91', role, categoryId }) {
    let account = await prisma.account.findUnique({
        where: { mobileNumber },
        include: { users: true }
    });

    let user = null;
    if (account && account.users.length > 0) {
        // Prefer a live (non-deleted) user, matching role if possible — a
        // DELETED row must not be picked as "the" user here, or a since-
        // deleted role would wrongly gate a fresh signup attempt below.
        const liveUsers = account.users.filter(u => u.status !== 'DELETED');
        user = liveUsers.find(u => u.role === role) || liveUsers[0] || null;
    } else {
        user = await prisma.user.findFirst({ where: { mobileNumber } });
    }

    if (user) {
        if (user.status === 'SUSPENDED') {
            throw ApiError.forbidden(MESSAGES.AUTH.ACCOUNT_SUSPENDED, { code: 'ACCOUNT_SUSPENDED' });
        }
        // NOTE: we intentionally no longer reject when the stored `role` differs
        // from the requested one. The role parameter is an intent for the
        // current session — it is applied on successful verify.
        if (categoryId && user.categoryId !== categoryId) {
            user = await prisma.user.update({
                where: { id: user.id },
                data: { categoryId },
            });
        }
    }

    const result = await otpService.sendOtp({
        mobileNumber,
        countryCode,
        userId: user ? user.id : null,
        purpose: 'LOGIN',
    });

    return {
        otpId: result.otpId,
        expiresAt: result.expiresAt,
        // Seconds the UI should keep the resend button disabled.
        resendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
        // How long the code is valid for — UI can show an expiry countdown.
        expirySeconds: env.OTP_EXPIRY_MINUTES * 60,
        codeLength: env.OTP_LENGTH,
        isNewUser: !user,
        devCode: result.devCode,
    };
}

async function completeOtp({
    mobileNumber,
    countryCode = '+91',
    code,
    role,
    categoryId,
    context = {},
}) {
    await otpService.verifyOtp({ mobileNumber, code, purpose: 'LOGIN' });

    let account = await prisma.account.findUnique({
        where: { mobileNumber },
        include: { users: { include: { creatorProfile: true, freelancerProfile: true, brandProfile: true } } },
    });

    if (!account) {
        const legacyUser = await prisma.user.findFirst({
            where: { mobileNumber, accountId: null },
            include: { creatorProfile: true, freelancerProfile: true, brandProfile: true }
        });

        // upsert instead of create — two concurrent verify calls for the same
        // brand-new number (e.g. a slow response causing a retry while the
        // first request is still in flight) can both reach here having seen
        // no existing account. upsert makes the write atomic instead of
        // racing two creates against the unique Account.mobileNumber
        // constraint, whose loser previously surfaced as an uncaught 500.
        account = await prisma.account.upsert({
            where: { mobileNumber },
            create: { mobileNumber, countryCode },
            update: {},
        });

        if (legacyUser && !legacyUser.accountId) {
            await prisma.user.update({
                where: { id: legacyUser.id },
                data: { accountId: account.id }
            });
        }

        account = await prisma.account.findUnique({
            where: { id: account.id },
            include: { users: { include: { creatorProfile: true, freelancerProfile: true, brandProfile: true } } }
        });
    }

    const { user: foundOrCreated, isNewUser } = await findOrCreateRoleUser(account.id, role, {
        mobileNumber,
        countryCode,
        categoryId: categoryId || null,
        isVerified: true,
        lastLoginAt: new Date(),
    });
    // findOrCreateRoleUser already excludes DELETED when resolving an
    // existing row, but never filters SUSPENDED — unlike verifyFirebaseToken/
    // initiateOtp, this path had no suspension check at all before now.
    if (!isNewUser && foundOrCreated.status === 'SUSPENDED') {
        throw ApiError.forbidden(MESSAGES.AUTH.ACCOUNT_SUSPENDED, { code: 'ACCOUNT_SUSPENDED' });
    }
    const user = isNewUser ? foundOrCreated : await prisma.user.update({
        where: { id: foundOrCreated.id },
        data: {
            isVerified: true,
            lastLoginAt: new Date(),
            categoryId: categoryId || foundOrCreated.categoryId,
        },
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
    });

    const { accessToken, refreshToken } = await tokenService.issueTokens(user, context);
    const profiles = await buildProfileMap(user);

    return {
        user: sanitizeUser(user),
        tokens: { accessToken, refreshToken },
        isNewUser,
        activeRole: user.role,
        profiles,
        availableRoles: Object.keys(profiles).filter((r) => profiles[r]),
        // Convenience: true when the current active role has a complete profile.
        isProfileCompleted: profiles[user.role] === true,
    };
}

async function verifyFirebaseToken({ idToken, role, categoryId, context = {} }) {
    if (!admin.apps.length) {
        throw ApiError.internal('Firebase Admin is not configured');
    }
    
    let decodedToken;
    try {
        decodedToken = await admin.auth().verifyIdToken(idToken);
    } catch (error) {
        console.error('[verifyFirebaseToken] Firebase verifyIdToken failed:', error.code, error.message);
        throw ApiError.unauthorized('Invalid Firebase token');
    }

    const firebaseMobileNumber = decodedToken.phone_number;
    if (!firebaseMobileNumber) {
        throw ApiError.badRequest('Firebase token does not contain a phone number');
    }

    let number = firebaseMobileNumber;
    let countryCode = '+91';
    if (number.startsWith('+91')) {
        number = number.slice(3);
    }

    let account = await prisma.account.findUnique({
        where: { mobileNumber: number },
        include: { users: { include: { creatorProfile: true, freelancerProfile: true, brandProfile: true } } },
    });

    if (account) {
        // DELETED is not a ban — admins delete accounts (e.g. clearing test
        // data) via a separate action from suspendUser, and that number must
        // still be able to sign up fresh afterward. Only an active SUSPENDED
        // row blocks login.
        const suspendedUser = account.users.find(u => u.status === 'SUSPENDED');
        if (suspendedUser) {
            throw ApiError.forbidden(MESSAGES.AUTH.ACCOUNT_SUSPENDED, { code: 'ACCOUNT_SUSPENDED' });
        }
    } else {
        const legacyUser = await prisma.user.findFirst({
            where: { mobileNumber: number, accountId: null },
            include: { creatorProfile: true, freelancerProfile: true, brandProfile: true }
        });

        if (legacyUser && legacyUser.status === 'SUSPENDED') {
            throw ApiError.forbidden(MESSAGES.AUTH.ACCOUNT_SUSPENDED, { code: 'ACCOUNT_SUSPENDED' });
        }

        // upsert instead of create — same race as completeOtp above.
        account = await prisma.account.upsert({
            where: { mobileNumber: number },
            create: { mobileNumber: number, countryCode },
            update: {},
        });

        if (legacyUser && !legacyUser.accountId) {
            await prisma.user.update({
                where: { id: legacyUser.id },
                data: { accountId: account.id }
            });
        }

        account = await prisma.account.findUnique({
            where: { id: account.id },
            include: { users: { include: { creatorProfile: true, freelancerProfile: true, brandProfile: true } } }
        });
    }

    const targetRole = role || ROLES.CREATOR;
    const { user: foundOrCreated, isNewUser } = await findOrCreateRoleUser(account.id, targetRole, {
        mobileNumber: number,
        countryCode,
        categoryId: categoryId || null,
        isVerified: true,
        lastLoginAt: new Date(),
    });
    const user = isNewUser ? foundOrCreated : await prisma.user.update({
        where: { id: foundOrCreated.id },
        data: {
            isVerified: true,
            lastLoginAt: new Date(),
            categoryId: categoryId || foundOrCreated.categoryId,
        },
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true },
    });

    const { accessToken, refreshToken } = await tokenService.issueTokens(user, context);
    const profiles = await buildProfileMap(user);

    return {
        user: sanitizeUser(user),
        tokens: { accessToken, refreshToken },
        isNewUser,
        activeRole: user.role,
        profiles,
        availableRoles: Object.keys(profiles).filter((r) => profiles[r]),
        isProfileCompleted: profiles[user.role] === true,
    };
}

// ─── Website (checkout) sign-in and sign-up ─────────────────────────────────

const WEB_ROLES = [ROLES.CREATOR, ROLES.FREELANCER, ROLES.BRAND, ROLES.AGENCY];
const webInclude = { creatorProfile: true, freelancerProfile: true, webSignup: true };

/** Verified phone number (without +91) from a Firebase phone-auth ID token. */
async function phoneFromFirebase(idToken) {
    if (!admin.apps.length) {
        throw ApiError.internal('Firebase Admin is not configured');
    }
    let decodedToken;
    try {
        decodedToken = await admin.auth().verifyIdToken(idToken);
    } catch {
        throw ApiError.unauthorized('Invalid Firebase token');
    }
    const phone = decodedToken.phone_number;
    if (!phone) throw ApiError.badRequest('Firebase token does not contain a phone number');
    return phone.startsWith('+91') ? phone.slice(3) : phone;
}

/** Live (non-deleted) users for a number; refuses suspended accounts. */
async function liveWebUsers(number) {
    const account = await prisma.account.findUnique({
        where: { mobileNumber: number },
        include: { users: { include: webInclude } },
    });
    const candidates = account
        ? account.users
        : await prisma.user.findMany({ where: { mobileNumber: number }, include: webInclude });
    if (candidates.some((u) => u.status === 'SUSPENDED')) {
        throw ApiError.forbidden(MESSAGES.AUTH.ACCOUNT_SUSPENDED, { code: 'ACCOUNT_SUSPENDED' });
    }
    return candidates.filter((u) => u.status !== 'DELETED');
}

async function webSession(user, context) {
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const { accessToken, refreshToken } = await tokenService.issueTokens(user, context);
    const profile = user.creatorProfile || user.freelancerProfile || user.webSignup;
    return {
        user: { id: user.id, role: user.role, mobileNumber: user.mobileNumber, name: profile?.name || null, email: profile?.email || null },
        tokens: { accessToken, refreshToken },
    };
}

/**
 * Website sign-in (buying on /subscription): same Firebase phone verification
 * as the app, for numbers that already have a Digitag account. Never creates
 * one — a new number gets NO_ACCOUNT and the website shows its sign-up step.
 */
async function webLoginWithFirebase({ idToken, context = {} }) {
    const number = await phoneFromFirebase(idToken);
    const live = await liveWebUsers(number);
    if (!live.length) {
        throw ApiError.badRequest('No Digitag account for this number yet.', { code: 'NO_ACCOUNT' });
    }
    // Packages are for creators, so prefer the creator profile when there is one.
    const user = live.find((u) => u.role === ROLES.CREATOR) || live[0];
    return webSession(user, context);
}

/**
 * Website sign-up at checkout: creates the Digitag account (Account + User
 * with the chosen role) for a number Firebase has just verified, so the same
 * number logs straight into the app later. Deliberately no Creator/Freelancer
 * profile: the app treats a profile with a name as complete and would skip
 * its own signup steps. The typed details go to WebSignup instead. If the
 * number already has an account (signed up in the app meanwhile), this just
 * logs in.
 */
async function webSignupWithFirebase({ idToken, role, name, email, companyName, context = {} }) {
    if (!WEB_ROLES.includes(role)) throw ApiError.badRequest('Choose Creator, Freelancer, Brand or Agency');
    const number = await phoneFromFirebase(idToken);

    const live = await liveWebUsers(number);
    if (live.length) {
        const user = live.find((u) => u.role === role) || live.find((u) => u.role === ROLES.CREATOR) || live[0];
        return { ...(await webSession(user, context)), created: false };
    }

    const account = await prisma.account.upsert({
        where: { mobileNumber: number },
        create: { mobileNumber: number, countryCode: '+91' },
        update: {},
    });
    const { user: created } = await findOrCreateRoleUser(account.id, role, {
        mobileNumber: number,
        countryCode: '+91',
        isVerified: true,
        lastLoginAt: new Date(),
    });
    const details = { name: name.trim(), email: email.trim().toLowerCase(), companyName: companyName?.trim() || null };
    await prisma.webSignup.upsert({
        where: { userId: created.id },
        create: { userId: created.id, role, ...details },
        update: details,
    });
    const user = await prisma.user.findUnique({ where: { id: created.id }, include: webInclude });
    logger.info('[web-signup] account created on website', { userId: user.id, role });
    return { ...(await webSession(user, context)), created: true };
}

async function refreshTokens(refreshToken, context = {}) {
    try {
        return await tokenService.rotateRefreshToken(refreshToken, context);
    } catch {
        throw ApiError.unauthorized(MESSAGES.AUTH.TOKEN_INVALID);
    }
}

async function logout(refreshToken) {
    if (refreshToken) await tokenService.revokeRefreshToken(refreshToken);
}

async function getMe(userId) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        include: {
            category: { select: { id: true, name: true, slug: true } },
            creatorProfile: { include: { category: { select: { id: true, name: true, slug: true } } } },
            freelancerProfile: { include: { category: { select: { id: true, name: true, slug: true } } } },
            brandProfile: true,
        },
    });
    if (!user) throw ApiError.notFound();

    // Profiles store `categories` as raw Category-table UUIDs — resolve them to
    // slugs/names so the app can actually display them instead of raw ids.
    const categoryMap = await categoryService.resolveCategoryMap([
        ...(user.creatorProfile?.categories || []),
        ...(user.freelancerProfile?.categories || []),
    ]);
    const attachResolvedCategories = (profile) => {
        if (!profile) return profile;
        const resolved = (profile.categories || []).map((id) => categoryMap.get(id)).filter(Boolean);
        return { ...profile, categorySlugs: resolved.map((c) => c.slug), categoryNames: resolved.map((c) => c.name) };
    };
    user.creatorProfile = attachResolvedCategories(user.creatorProfile);
    user.freelancerProfile = attachResolvedCategories(user.freelancerProfile);

    const sanitized = sanitizeUser(user);
    const profiles = await buildProfileMap(user);
    return {
        ...sanitized,
        activeRole: user.role,
        profiles,
        availableRoles: Object.keys(profiles).filter((r) => profiles[r]),
    };
}

/**
 * Switch the active role on the account. Find or create a separate User row
 * for that role under the same Account, and issue tokens for it.
 */
async function switchRole(userId, role) {
    if (role !== ROLES.CREATOR && role !== ROLES.FREELANCER && role !== ROLES.BRAND && role !== ROLES.AGENCY) {
        throw ApiError.badRequest('Role must be CREATOR, FREELANCER, BRAND or AGENCY');
    }
    
    const currentUser = await prisma.user.findUnique({
        where: { id: userId },
    });
    if (!currentUser) throw ApiError.notFound('User not found');
    
    let accountId = currentUser.accountId;
    if (!accountId) {
        // upsert instead of find-then-create — same race as completeOtp/
        // verifyFirebaseToken above.
        const account = await prisma.account.upsert({
            where: { mobileNumber: currentUser.mobileNumber },
            create: {
                mobileNumber: currentUser.mobileNumber,
                countryCode: currentUser.countryCode,
            },
            update: {},
        });
        accountId = account.id;
        await prisma.user.update({
            where: { id: userId },
            data: { accountId }
        });
    }

    const { user: foundOrCreated, isNewUser: targetIsNew } = await findOrCreateRoleUser(accountId, role, {
        mobileNumber: currentUser.mobileNumber,
        countryCode: currentUser.countryCode,
        isVerified: true,
        lastLoginAt: new Date(),
    });
    const targetUser = targetIsNew ? foundOrCreated : await prisma.user.update({
        where: { id: foundOrCreated.id },
        data: { lastLoginAt: new Date() },
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true }
    });

    const { accessToken, refreshToken } = await tokenService.issueTokens(targetUser);
    const profiles = await buildProfileMap(targetUser);

    return {
        user: sanitizeUser(targetUser),
        tokens: { accessToken, refreshToken },
        activeRole: targetUser.role,
        profiles,
        availableRoles: Object.keys(profiles).filter((r) => profiles[r]),
        isProfileCompleted: profiles[targetUser.role] === true,
    };
}

// Subscription states where Razorpay could still charge — must be cancelled
// at Razorpay before the account row is tombstoned, or billing outlives the account.
const BILLABLE_SUBSCRIPTION_STATES = new Set(['CREATED', 'AUTHENTICATED', 'ACTIVE', 'PENDING', 'HALTED']);

/**
 * Deletes the user's account — soft-delete + anonymize the whole account and all profiles:
 */
async function deleteAccount(userId) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        include: {
            account: {
                include: {
                    users: {
                        include: {
                            subscription: true,
                            creatorProfile: { select: { tagId: true, email: true } },
                            freelancerProfile: { select: { tagId: true, email: true } },
                            brandProfile: { select: { tagId: true, email: true } },
                        }
                    }
                }
            },
            subscription: true,
            creatorProfile: { select: { tagId: true } },
            freelancerProfile: { select: { tagId: true } },
            brandProfile: { select: { tagId: true } },
        },
    });
    if (!user) throw ApiError.notFound('Account not found');
    if (user.status === 'DELETED') return; // idempotent

    const profilesToDelete = user.account?.users || [user];
    
    for (const profile of profilesToDelete) {
        if (profile.subscription && BILLABLE_SUBSCRIPTION_STATES.has(profile.subscription.status)) {
            try {
                await razorpay.subscriptions.cancel(profile.subscription.razorpaySubscriptionId);
            } catch (err) {
                const desc = String(err?.error?.description || err?.message || '');
                if (!/not cancellable|already cancelled|completed|expired/i.test(desc)) {
                    logger.error('[deleteAccount] Razorpay cancel failed', { userId: profile.id, err: desc });
                    throw ApiError.internal('Could not cancel your subscription. Please try again or contact support.');
                }
            }
            await prisma.subscription.update({ where: { userId: profile.id }, data: { status: 'CANCELLED' } });
        }
    }

    const stamp = Date.now();
    const tombstone = (value) => `deleted:${stamp}:${value}`;

    const transactionQueries = [];
    
    if (user.accountId) {
        transactionQueries.push(
            prisma.account.update({
                where: { id: user.accountId },
                data: {
                    mobileNumber: tombstone(user.mobileNumber),
                }
            })
        );
    }

    for (const profile of profilesToDelete) {
        transactionQueries.push(
            prisma.user.update({
                where: { id: profile.id },
                data: {
                    status: 'DELETED',
                    mobileNumber: tombstone(profile.mobileNumber),
                    fcmToken: null,
                    isPremium: false,
                },
            }),
            // email carries its own @unique constraint same as tagId — left
            // untouched here, a deleted user's own old profile row kept
            // claiming their email forever, so signing up again with the
            // same email failed at "complete profile" with a duplicate-value
            // error the new signup had no way to explain or work around.
            ...(profile.creatorProfile
                ? [prisma.creatorProfile.update({
                    where: { userId: profile.id },
                    data: {
                        ...(profile.creatorProfile.tagId ? { tagId: tombstone(profile.creatorProfile.tagId) } : {}),
                        ...(profile.creatorProfile.email ? { email: tombstone(profile.creatorProfile.email) } : {}),
                    },
                })]
                : []),
            ...(profile.freelancerProfile
                ? [prisma.freelancerProfile.update({
                    where: { userId: profile.id },
                    data: {
                        ...(profile.freelancerProfile.tagId ? { tagId: tombstone(profile.freelancerProfile.tagId) } : {}),
                        ...(profile.freelancerProfile.email ? { email: tombstone(profile.freelancerProfile.email) } : {}),
                    },
                })]
                : []),
            ...(profile.brandProfile
                ? [prisma.brandProfile.update({
                    where: { userId: profile.id },
                    data: {
                        ...(profile.brandProfile.tagId ? { tagId: tombstone(profile.brandProfile.tagId) } : {}),
                        ...(profile.brandProfile.email ? { email: tombstone(profile.brandProfile.email) } : {}),
                    },
                })]
                : []),
            prisma.refreshToken.updateMany({ where: { userId: profile.id, revokedAt: null }, data: { revokedAt: new Date() } }),
            prisma.fcmDevice.deleteMany({ where: { userId: profile.id } }),
            prisma.post.updateMany({ where: { userId: profile.id }, data: { isActive: false } }),
            prisma.follow.deleteMany({ where: { OR: [{ followerId: profile.id }, { followingId: profile.id }] } }),
            prisma.block.deleteMany({ where: { OR: [{ blockerId: profile.id }, { blockedId: profile.id }] } }),
            prisma.savedPost.deleteMany({ where: { userId: profile.id } }),
            // Open requests die with the account: a creator could still see a deleted
            // freelancer in their gig applicants, hire them, and land in a chat with "Deleted User".
            prisma.collaboration.updateMany({
                where: { status: 'PENDING', OR: [{ senderId: profile.id }, { receiverId: profile.id }] },
                data: { status: 'CANCELLED' },
            }),
            prisma.notification.deleteMany({ where: { userId: profile.id } }),
            prisma.socialVerification.deleteMany({ where: { userId: profile.id } }),
            prisma.instagramVerification.deleteMany({ where: { userId: profile.id } }),
        );
    }

    await prisma.$transaction(transactionQueries);
}

async function getProfiles(userId) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { accountId: true, mobileNumber: true }
    });
    if (!user) throw ApiError.notFound('User not found');

    const query = user.accountId ? { accountId: user.accountId } : { mobileNumber: user.mobileNumber };
    const users = await prisma.user.findMany({
        where: query,
        include: {
            creatorProfile: { select: { name: true, profilePicture: true } },
            freelancerProfile: { select: { name: true, profilePicture: true } },
            brandProfile: { select: { name: true, profilePicture: true } },
        }
    });

    return users.map(u => ({
        id: u.id,
        role: u.role,
        name: roleProfile(u)?.name,
        profilePicture: roleProfile(u)?.profilePicture,
        isProfileCompleted: u.isProfileCompleted,
    }));
}

async function selectProfile(userId, targetProfileId) {
    const currentUser = await prisma.user.findUnique({
        where: { id: userId },
        select: { accountId: true, mobileNumber: true }
    });
    if (!currentUser) throw ApiError.notFound('User not found');

    const targetUser = await prisma.user.findUnique({
        where: { id: targetProfileId },
        include: { creatorProfile: true, freelancerProfile: true, brandProfile: true }
    });
    if (!targetUser) throw ApiError.notFound('Profile not found');

    const isSameAccount = currentUser.accountId
        ? targetUser.accountId === currentUser.accountId
        : targetUser.mobileNumber === currentUser.mobileNumber;

    if (!isSameAccount) {
        throw ApiError.forbidden('Profile does not belong to this account');
    }

    const { accessToken, refreshToken } = await tokenService.issueTokens(targetUser);
    const profiles = await buildProfileMap(targetUser);

    return {
        user: sanitizeUser(targetUser),
        tokens: { accessToken, refreshToken },
        activeRole: targetUser.role,
        profiles,
        availableRoles: Object.keys(profiles).filter((r) => profiles[r]),
        isProfileCompleted: profiles[targetUser.role] === true,
    };
}

function sanitizeUser(user) {
    if (!user) return null;
    const { id, mobileNumber, countryCode, role, categoryId, isVerified, isProfileCompleted, isPremium, status, createdAt, creatorProfile, freelancerProfile, brandProfile } = user;
    return { id, mobileNumber, countryCode, role, categoryId, isVerified, isProfileCompleted, isPremium, status, createdAt, creatorProfile, freelancerProfile, brandProfile };
}

module.exports = { initiateOtp, completeOtp, verifyFirebaseToken, webLoginWithFirebase, webSignupWithFirebase, refreshTokens, logout, getMe, switchRole, deleteAccount, getProfiles, selectProfile };
