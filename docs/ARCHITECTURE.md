# Backend architecture

Express 4 + Prisma 5 + PostgreSQL, Node 22, run under PM2 cluster mode. Redis (optional) backs the cache and shared rate limits. Firebase Admin verifies phone sign-in and sends push notifications. S3 stores uploads. Razorpay and Apple StoreKit handle subscriptions.

This is a **modular monolith**. Each folder in `src/modules/` is one domain: a `*.route.js` (HTTP wiring), `*.validation.js` (Joi), `*.controller.js` (HTTP to service), and `*.service.js` (business logic and Prisma). A request flows through: `app.js` (helmet, CORS, JSON 5 MB limit, global rate limit), then `routes/index.js` under `/api/v1`, then the module router (auth, validation), then the controller, then the service, then Prisma. Errors bubble to `middlewares/errorMiddleware.js`, which returns one envelope, `{ success: false, message, details? }`, and never exposes internal messages in production.

## Module boundaries

Cross-module calls go through the other module's **service** file, never its controller or routes. There are no load-time circular imports. You can check that with a top-level `require` graph over `src/`, 161 files.

| Module | Depends on (services) |
|---|---|
| ad-requests | brands, channels |
| admin | categories, eventRegistrations, uploads |
| brand-admin | ad-requests, channels |
| brandRequirements | categories, posts |
| brands | categories, posts, users |
| collaborations | blocks, brands |
| calls, conversations | blocks |
| crm | ad-requests, channels |
| feeds, search | categories, feeds |
| follows | blocks, categories |
| posts | blocks, brands, categories, feeds, uploads |
| auth, users | categories |

## Table ownership

"Owner" is the module that should be the only writer if the module is ever extracted into its own service. **Other writers** are the coupling to remove first. Most of it is `auth` doing account deletion and role switching across every table that holds user data. That should become an `onUserDeleted` / `onRoleSwitched` call into each owning module, and later an event.

| Table | Owner | Other writers today |
|---|---|---|
| Account, RefreshToken, Otp, EmailVerification | auth | jobs (prune tokens) |
| User | users | auth, admin, middlewares (presence heartbeat) |
| CreatorProfile, FreelancerProfile | creators / freelancers | auth, instagram, social-verifications |
| BrandProfile | brands | auth, brand-admin |
| Post, SavedPost | posts | brandRequirements (via posts service), admin, auth |
| Collaboration | collaborations | none |
| Conversation, Message | conversations | none |
| Call | calls | none |
| Follow / Block / Report | follows / blocks / reports | auth, admin |
| Notification, FcmDevice | notifications | admin, auth, services/push |
| Subscription | subscriptions | auth |
| InstagramVerification, SocialVerification | instagram / social-verifications | auth |
| MediaChannel, ChannelUser, ChannelCatalogItem, ChannelShowcase, AdType, Celebrity | channels / brand-admin | crm |
| AdRequest, AdRequestEvent | ad-requests | crm |
| CelebrityApplication | celebrity-applications | none |
| EventRegistration | eventRegistrations | none |
| Broadcast, AdminUser, AdminActivityLog, Category | admin | jobs (scheduled broadcasts) |

Reads across ownership lines (for example `auth` reading posts to build a profile) are acceptable inside a monolith. Write paths are what blocks extraction.

## Auth model

- **App users:** a Firebase phone sign-in (or OTP) is exchanged at `/auth/verify-firebase` for our own JWTs: a 15-minute access token and a 30-day rotating refresh token, stored hashed in `RefreshToken`. `authenticate` verifies the access token (HS256, `type: "access"`) and loads the user on every request, so suspension takes effect immediately.
- **Admin and CRM:** separate JWTs (`role: ADMIN` / `CHANNEL`) checked by `authenticateAdmin` and `authenticateChannelUser`. Each middleware rejects the other kinds of token.
- **Token types:** access and refresh tokens are told apart by their `type` claim, not only by secret. Refresh rotation is atomic: of several concurrent refreshes with one token, exactly one succeeds.
- **Public routes:** listed in `tests/api/auth-guard.test.js` (`PUBLIC`). Adding a public route means adding it there on purpose. Every other route is asserted to return 401 for a missing, malformed, wrongly signed, expired, refresh-typed or `alg=none` token.

## Migrations

`prisma/migrations` is the source of truth. Run `npx prisma migrate deploy` on every environment. Never use `db push` against a shared database; that is how the `SavedPost` drift happened.

**Fresh database (new staging, disaster recovery, CI):** the history has one known defect. Two migrations both create `User_accountId_idx`, so the first `migrate deploy` on an empty database stops at `20260802120000_add_user_account_id_index`. Mark it applied and continue. The index already exists from the earlier migration, so nothing is skipped.

```bash
npx prisma migrate deploy        # stops with P3018 at 20260802120000
npx prisma migrate resolve --rolled-back 20260802120000_add_user_account_id_index
npx prisma migrate resolve --applied     20260802120000_add_user_account_id_index
npx prisma migrate deploy        # applies the rest
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
# → "-- This is an empty migration."  (database matches schema.prisma)
```

The migration file itself is left unedited on purpose. Changing an applied migration changes its checksum, and `prisma migrate dev` then offers to reset (wipe) developers' local databases. A squashed baseline is the long-term fix and is a team decision.

## Checks

```bash
npm run lint                  # ESLint 9 flat config
npm test                      # unit + API tests; no database needed
TEST_DATABASE_URL=postgresql://…/disposable npm run test:integration
                              # real Postgres; WIPES the tables it uses — disposable DB only
```
