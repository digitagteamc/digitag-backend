# Changelog

All notable changes to the DigiTag backend are documented here, one line per notable fix or feature. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## Unreleased

### Fixed
- Security: a refresh token (or any HS256 token without `type: "access"`) was accepted as an access token whenever the two JWT secrets matched; token type is now enforced on both verify paths. Production now refuses to boot on the public dev JWT secrets, and logs warnings for in-memory rate limits, `CORS_ORIGIN=*`, mock OTP, and short or identical secrets.
- Refresh-token rotation was a read-then-write race: concurrent refreshes with one token could all succeed. Revocation is now atomic, so exactly one wins.
- The API crashed at boot on any machine without Razorpay keys (the SDK throws at import). The client is now created lazily; payment calls fail with 503 instead.
- Public `POST /event-registrations/:ticketCode/resend-whatsapp` (a paid WhatsApp send) had no rate limit; now 3 per ticket and IP per 10 minutes.
- Schema drift: `SavedPost` and `Message(conversationId, senderId, isRead)` existed in schema.prisma but in no migration, so databases built from migrations lacked them. Reconciled by conditional migration `20261128110000` (a no-op where they already exist).
- Graceful shutdown now closes the Redis connection.
- Apply to Collab dropped the applicant's quote and sample links: `POST /collaborations` stripped `quoteAmount` / `sampleLinks` as unknown fields. Now stored on `Collaboration` and returned to the brand in View Responses. A concurrent double submit now returns 409 instead of a 500 or a second notification.
- `GET /brand-requirements/open` ignored the Paid Collabs `niche` and `sort` (`best` / `newest` / `pay`) params; now applied in SQL and the first page carries `meta.summary` (`liveCount`, `weekBudget`). Items carry `matchScore`, `filledCount` and `spotsLeft`.
- `GET /brand-requirements/:id` lacked what the Apply to Collab screen reads: `myApplication` (prefill), `myInterestStatus`, the `requirements` checklist, `filledCount` / `spotsLeft`, and the brand's industry and city.
- Celebrity ad types never reached the mobile profile: approving an application didn't copy `brandIntegrations` to the `Celebrity` row, and `GET /celebrities` didn't return it. Run `scripts/backfill-approved-celebrities.js` once to fill in celebrities approved before this fix.
- Duplicate-profile race condition: concurrent login/switch-role requests could each create a separate `User` row for the same `(accountId, role)`, leaving one real profile and one silent empty duplicate. Now atomic (create-then-catch-P2002), backed by a partial unique index on non-deleted rows.
- Email, YouTube, and Facebook verification uniqueness was scoped per-role `userId` instead of per-account, so the same person switching between Creator/Freelancer roles was incorrectly blocked from reusing their own already-verified email/account under their other role.
- Cross-role shared-field sync (name/email/profile picture) in `updateProfile` looked up the sibling profile using the wrong `userId`, so it silently never ran.
- A `DELETED` user was treated identically to a `SUSPENDED` one for login purposes, permanently locking out any phone number an admin had ever deleted (e.g. cleaning up test data) — split into two distinct login checks.
- The custom OTP login path (`/send-otp` + `/verify-otp`) had no suspension check at all, unlike the Firebase login path — a suspended user with a still-valid OTP code could log in and bypass the suspension entirely.
- Instagram verification getting permanently stuck on a resumed signup: reopening the app after verifying Instagram but not finishing the rest of signup always reset to unverified client-side, and re-attempting bounced off the backend's own duplicate check with no way forward.

### Added
- `npm test` (unit + API, no DB) and `npm run test:integration` (real Postgres): an auth-guard suite asserting every non-public route rejects missing, malformed, foreign-signed, expired, refresh-typed and `alg=none` tokens with 401; regression tests for the fixes above.
- ESLint 9 flat config (`npm run lint` could not run since the ESLint 9 upgrade). `docs/ARCHITECTURE.md`: module map, table ownership, auth model, fresh-database migration recovery.
- `Post.budgetMin` / `budgetMax`, parsed from the free-text budget on every write (`src/utils/budget.js`) and backfilled by migration `20261128120000`. Indexes for open-requirement listing (incl. a GIN index on `targetRoles`) and per-requirement collaboration lookups.
- Email OTP verification (`/email-verifications/start`, `/verify`) with a pluggable provider (mock/SES/Resend), currently wired to Resend.
- Daily job pruning expired `RefreshToken` rows (grows unbounded otherwise — rows are only ever marked revoked, never deleted).
