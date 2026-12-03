# MindCraft Security Audit Report

## Phase 1: Authentication, Identity & Data Protection

**Audit Date:** 2026-12-03  
**Scope:** Authorized local MindCraft repository (`backend/`, `frontend-react/`, `.github/`, `backend/prisma/schema.prisma`)  
**Verification Scope:** Static code review + automated Jest (`backend`) and Vitest + ESLint (`frontend-react`) test suites executed against mocked/in-memory stores (external cloud services—Clerk, Neon PostgreSQL, Upstash Redis, Render, Vercel—were **not** tested live and require manual dashboard verification listed below).

---

## 1. Delegated Identity Architecture (Clerk)

Password hashing (`bcrypt`/`Argon2`), password complexity/breached-password policies, MFA enrollment/enforcement, and account recovery flows are **delegated entirely to Clerk** (`@clerk/react` v6 on frontend, `@clerk/express` on backend). No custom password storage or password-hashing logic exists in MindCraft's database schema or auth routes (`bcryptjs` remains an unused dependency in `backend/package.json:37` and should be removed in cleanup).

---

## 2. Phase 1 Findings Summary

| ID | Severity | Title | Location | Status |
|---|---|---|---|---|
| **P1-01** | **Critical** | Account Takeover via Unverified `req.body.email` in Onboarding/Sync & `autoProvisionUser` | `backend/src/routes/user.js:376,476`, `backend/src/utils/userResolver.js:89-125`, `backend/src/services/clerkUserSync.js:13-22` | **Fixed & Verified** |
| **P1-02** | **High** | Deactivated Account Auth Bypass via URL/Query Substring & Same-ID Reactivation | `backend/src/middleware/auth.js:18-76,99`, `backend/src/services/authUserCache.js:32-43,75-115` | **Fixed & Verified** |
| **P1-03** | **High** | Silent PII Retention on `user.deleted` & `DELETE /api/user/:uid` + Missing `DELETE /api/user/me` | `backend/src/services/accountDeletion.js:18-101`, `backend/src/routes/user.js:740,1054`, `backend/src/services/clerkUserSync.js:150-163` | **Fixed & Verified** |
| **P1-04** | **High** | Peer & Public Endpoint PII Exposure (Email, GPS Coordinates, Token History, Deleted Author Data) | `backend/src/routes/user.js:303,691,867,1048`, `backend/src/services/matchingEngine.js:14-39,92-108`, `backend/src/routes/chat.js:287-409`, `backend/src/routes/doubt.js:164-206` | **Fixed & Verified** |
| **P1-05** | **Medium** | Production TLS Not Enforced on `DATABASE_URL` & `REDIS_URL`; Webhook JSON Fallback | `backend/src/config/prisma.js:5-26`, `backend/src/config/redis.js:5-29`, `backend/src/routes/clerkWebhook.js:24-31` | **Fixed & Verified** |
| **P1-06** | **Medium** | Historical Credential/Env Commits in Git History & Persistent Logout Local Cache | Git history (`5dc0331`, `20bf3b1`, `6f23467`), `frontend-react/src/utils/cache.js:24-37`, `frontend-react/src/context/AuthContext.jsx:209-217` | **Partially Fixed (Client) / Action Required (History Rotation)** |
| **P1-07** | **Low** | User Search Allows Partial Email Query Matching (`GET /api/user/search`) | `backend/src/routes/user.js:675` | **Documented (Accepted for Compatibility)** |

---

## 3. Detailed Findings, Fixes & Test Proof

### P1-01 — [Critical] Account Takeover via Unverified `req.body.email` & Unverified Clerk Emails
- **Affected Files:**
  - `backend/src/routes/user.js:259-299, 376, 476`
  - `backend/src/utils/userResolver.js:89-125`
  - `backend/src/services/clerkUserSync.js:13-22, 41-61, 120-148`
- **Root Cause:**
  1. `POST /api/user/register` and `POST /api/user/sync` previously fell back to `req.body.email` when `req.user.email` was empty (which occurs on default Clerk session JWTs unless custom email claims are configured). `findUserByIdentity()` matched any existing `User` row by `email` and overwrote its `clerkUserId` with the caller's `clerkUserId`, allowing an authenticated attacker to hijack any victim's account.
  2. `autoProvisionUser()` prioritized `profileData.email` over server-verified Clerk user data and overwrote `clerkUserId` on email match.
  3. `clerkUserSync.js` (`getPrimaryEmail`) did not check `verification.status === 'verified'` when present, and `syncUpdatedUser` unconditionally cleared `deletedAt: null`, which could resurrect deactivated accounts on out-of-order webhooks.
- **Fix Applied:**
  - Added `resolveVerifiedEmail(req, clerkUserId)` in `backend/src/routes/user.js:259-278` to obtain email exclusively from verified JWT claims or server-side `clerkClient.users.getUser(clerkUserId)` (never `req.body.email`).
  - Hardened `findUserByIdentity` and `/register`/`/sync` transactions (`backend/src/routes/user.js:280-299, 397-402, 497-502`) to ignore internal `@clerk.internal` placeholders for email matching, reject deactivated rows (`403`), and return `409 Conflict` rather than overwriting an active user's different `clerkUserId`.
  - Updated `autoProvisionUser()` in `backend/src/utils/userResolver.js:89-125` to prefer verified Clerk API email / JWT claims over `profileData.email` and refuse hijacking active users.
  - Updated `clerkUserSync.js:13-22, 41-70, 120-148` to require `verification.status === 'verified'` when verification metadata is present and ignore `user.updated` for deactivated users.
- **Test Proof:** `backend/tests/securityPhase1.test.js` (`2. Account Takeover Prevention`, `3. Clerk Webhook Signature, Replay & Lifecycle Security`).

### P1-02 — [High] Deactivated Account Auth Bypass via URL/Query Substring & Cache Safety
- **Affected Files:**
  - `backend/src/middleware/auth.js:12-76, 99`
  - `backend/src/middleware/socketAuth.js:4-25`
  - `backend/src/services/authUserCache.js:32-43, 75-115`
- **Root Cause:**
  1. `auth.js` previously checked `req.originalUrl?.includes('/register')` and `req.url?.includes('/sync')`, which matched query strings (e.g., `GET /api/user/search?q=/register`). A deactivated user (`deletedAt !== null`) could bypass the `403` deactivation check on **any** `requireAuth` route via a crafted query parameter.
  2. `allowReactivation` permitted a deactivated `clerkUserId` to pass auth on `/register` or `/sync` with a stale JWT.
  3. `authUserCache.js` cached records even when `deletedAt` was set and did not filter out cached deactivated records on read; `invalidateAuthUserCache` had no retry on transient Redis errors.
  4. `getBearerToken` used `header.split(' ')` instead of strict whitespace matching, and `auth.js`/`socketAuth.js` did not explicitly reject requests if `CLERK_SECRET_KEY` was missing in production.
- **Fix Applied:**
  - Replaced substring checks with `isOnboardingRoute(req, suffix)` (`backend/src/middleware/auth.js:18-22`), matching only `POST` requests whose normalized pathname (without query string) matches the onboarding route.
  - Removed `allowReactivation` for deactivated `clerkUserId` records (`backend/src/middleware/auth.js:68-72`).
  - Hardened `getBearerToken` (`/^Bearer\s+(\S+)$/i`), added production `CLERK_SECRET_KEY` fail-closed guards in `auth.js:32-36` and `socketAuth.js:13-17`, and prevented `authUserCache.js` from caching or returning `deletedAt` users (with single retry on `del`).
- **Test Proof:** `backend/tests/securityJwtReal.test.js` (real `@clerk/express` `verifyToken` rejection of forged RS256 JWTs and malformed headers) and `backend/tests/securityPhase1.test.js` (`1. Auth Bypass & Redis Cache Hardening`).

### P1-03 — [High] Silent PII Retention on Account Deletion & Missing `DELETE /api/user/me`
- **Affected Files:**
  - `backend/src/services/accountDeletion.js:18-101` (new)
  - `backend/src/routes/user.js:740-754, 1054-1069`
  - `backend/src/services/clerkUserSync.js:150-163`
- **Root Cause:**
  - `DELETE /api/user/me` did not exist (`DELETE /api/user/me` fell through to `DELETE /api/user/:uid` with `uid = 'me'` and returned `403`).
  - `DELETE /api/user/:uid` and `user.deleted` webhook only set `deletedAt` (and `profileComplete: false` in webhook), leaving `email`, `name`, `photoUrl`, `bannerUrl`, `gender`, `collegeLocation`, `latitude`, `longitude`, skills, follows, match requests, badges, activity days, votes, and chat messages permanently stored in PostgreSQL, and leaving the Clerk account/session active.
- **Fix Applied:**
  - Implemented `permanentlyDeleteUser(user, { deleteClerkUser })` in `backend/src/services/accountDeletion.js:18-101` running inside `prisma.$transaction` to delete `UserSkill`, `UserFollow`, `MatchRequest`, `ActivityDay`, `UserBadge`, `DoubtVote`, `ChatMessage`, and `ChatParticipant`, clear `ChatThread` `lastSenderId`/`lastMessage`, irreversibly anonymize the `User` row (`deleted_<uuid>@deleted.mindcraft.invalid`, `name: 'Deleted User'`, nulling all PII/location/media fields), invalidate matching & auth caches, and call `clerkClient.users.deleteUser()` for self-service deletion.
  - Added `DELETE /api/user/me` (`backend/src/routes/user.js:740-754`) before `/:uid` routes and wired `DELETE /api/user/:uid` and `user.deleted` webhook to `permanentlyDeleteUser`.
- **Test Proof:** `backend/tests/securityPhase1.test.js` (`4. Permanent Self-Service Deletion & PII Anonymization`).

### P1-04 — [High] Peer & Public Endpoint PII Exposure
- **Affected Files:**
  - `backend/src/routes/user.js:303-348, 691, 867-870, 990, 1042-1048`
  - `backend/src/services/matchingEngine.js:14-39, 92-108, 258-348`
  - `backend/src/routes/chat.js:287-297, 345-355, 399-409`
  - `backend/src/routes/doubt.js:164-206`
- **Root Cause:**
  - `normalizeUser()` returned `email`, `latitude`, and `longitude` for all users on peer endpoints (`/search`, `/:uid`, `/:uid/profile`, `/:uid/following`).
  - `GET /api/user/:uid/profile` exposed `recentTransactions` (private token ledger) to any authenticated peer.
  - `matchingEngine.js` returned peer `email`, `latitude`, and `longitude` in match feeds.
  - `chat.js` returned `partner.email` in thread lists, thread details, and thread creation.
  - `doubt.js` (`formatDoubt`) did not mask author names/photos if `author.deletedAt` was set.
- **Fix Applied:**
  - Parameterized `normalizeUser(u, { includePrivate })` (`backend/src/routes/user.js:303`) so `email`, `latitude`, and `longitude` are only returned to the profile owner (`isOwner`).
  - Restricted `recentTransactions` on `GET /api/user/:uid/profile` (`backend/src/routes/user.js:785, 869`) to `isOwner`.
  - Removed `email`, `latitude`, and `longitude` from `matchingEngine.js` SQL queries and `normalizeMatch()`.
  - Removed `partner.email` from `chat.js` responses and masked deleted partner names/photos.
  - Masked `authorName`, `authorPhoto`, `authorAvatar`, `authorCollege`, and `authorDepartment` in `doubt.js:164-206` when `author.deletedAt` is set.
  - Note: `GET /api/session/:id/calendar` (`backend/src/routes/session.js:787`) intentionally includes `peer.email` in the Google Calendar template `add` query parameter for active session participants per existing Gate #7 contract (`backend/tests/sessionRouter.test.js:483`).
- **Test Proof:** `backend/tests/securityPhase1.test.js` (`5. PII Minimization Across Peer & Public Endpoints`).

### P1-05 — [Medium] Production TLS Enforcement & Webhook Raw-Payload Guard
- **Affected Files:**
  - `backend/src/config/prisma.js:5-26`
  - `backend/src/config/redis.js:5-29`
  - `backend/src/routes/clerkWebhook.js:24-31`
- **Root Cause:**
  - `prisma.js` did not validate `sslmode` on `DATABASE_URL` in production.
  - `redis.js` did not enforce `rediss://` in production or explicitly set `tls: { rejectUnauthorized: true }`.
  - `clerkWebhook.js` fell back to `JSON.stringify(req.body)` when `req.body` was not a `Buffer` or `string`.
- **Fix Applied:**
  - Added `validateDatabaseTls()` in `prisma.js:5-26` enforcing `sslmode=require|verify-ca|verify-full` when `NODE_ENV === 'production'`.
  - Added `buildRedisOptions()` in `redis.js:5-29` requiring `rediss://` in production (unless `REDIS_ALLOW_INSECURE=true`) and configuring `tls: { rejectUnauthorized: true }`.
  - Hardened `clerkWebhook.js:26-31` to reject non-`Buffer`/non-`string` payloads with HTTP `400`.
- **Test Proof:** `backend/tests/securityPhase1.test.js` (`6. Production TLS Enforcement`, `3. Clerk Webhook Signature, Replay & Lifecycle Security`).

### P1-06 — [Medium] Git History Credential Exposure & Client Logout Cache Persistence
- **Affected Files:**
  - Git history commits `5dc0331`, `20bf3b1`, `6f23467` (subsequently removed from working tree in `c746ed1` and `3dd822d`)
  - `frontend-react/src/utils/cache.js:24-37`
  - `frontend-react/src/context/AuthContext.jsx:209-217`
- **Findings & Fix Applied:**
  - Current `HEAD` has **zero** tracked `.env` or credential files (only `.env.example` templates are tracked; `backend/.env`, `frontend-react/.env`, `frontend-react/mobile/.env`, and `app/google-services.json` are gitignored).
  - However, git history previously tracked `frontend-react/.env`, `frontend-react/mobile/.env`, and `app/google-services.json`. **All credentials that ever appeared in those historical commits must be rotated, and git history scrubbed (`git filter-repo`) if the repository was pushed to any remote.**
  - Added `clearCache()` in `frontend-react/src/utils/cache.js` and invoked it inside `AuthContext.jsx` `logout()` so cached chat histories (`mindcraft-cache:*`) are wiped from `localStorage` on sign-out.
- **Test Proof:** `frontend-react/src/test/AuthLogoutCache.test.jsx`.

### P1-07 — [Low] Partial Email Matching in User Search
- **Location:** `backend/src/routes/user.js:675` (`{ email: { contains: q, mode: 'insensitive' } }`)
- **Note:** While `email` is now redacted from search results (`P1-04`), matching against `email` in the `WHERE` clause allows an authenticated user to probe whether a specific email address is registered. Retained for compatibility with `backend/tests/userSearch.test.js:83`; recommend removing email from `GET /api/user/search` `OR` criteria if email discoverability is undesirable.

---

## 4. Verification Results (Post-Final-Edit)

- **Backend (`cd backend && pnpm prisma validate && pnpm test`):**
  - `prisma validate`: **PASS** (`schema.prisma` valid)
  - `jest --runInBand`: **24 passed / 24 total suites**, **168 passed / 168 total tests** (using mocked/in-memory Prisma & Redis; live Neon/Upstash/Clerk endpoints were not called).
- **Frontend (`cd frontend-react && pnpm lint && pnpm test`):**
  - `eslint .`: **PASS** (0 errors)
  - `vitest run`: **16 passed / 16 total files**, **45 passed / 45 total tests**.

---

## 5. Manual Production Verification Checklist (Cannot Be Verified Locally)

The repository owner must verify the following settings directly in each cloud dashboard before/after production deployment:

1. **Clerk Dashboard (`dashboard.clerk.com`):**
   - **Production Keys:** Confirm Vercel `VITE_CLERK_PUBLISHABLE_KEY` uses `pk_live_...` and Render `CLERK_SECRET_KEY` uses `sk_live_...` (never `pk_test_` / `sk_test_`).
   - **MFA & Password Policy:** Verify MFA options (TOTP/SMS/passkeys), minimum password length/strength, and **Compromised Password Protection (HaveIBeenPwned)** are enabled under *User & Authentication → Email, Phone, Username / Attack Protection*.
   - **Session Lifetime & JWT Claims:** Verify session token lifetime, inactivity timeout, and custom JWT claims (if `email` is included, or rely on backend Clerk API fallback).
   - **Minimum ClerkJS / SDK Version & Webhook Secret:** Confirm `@clerk/react` (`^6.19.6`) and `@clerk/express` (`^2.1.88`) remain up to date, and `CLERK_WEBHOOK_SIGNING_SECRET` (`whsec_...`) in Render matches the active production webhook endpoint (`user.created`, `user.updated`, `user.deleted`).
2. **Neon PostgreSQL:**
   - Confirm `DATABASE_URL` in Render includes `?sslmode=require` (or `verify-full`).
   - Verify Neon encryption-at-rest, project KMS/backup retention policies, and IP/access controls in the Neon Console.
3. **Upstash Redis:**
   - Confirm `REDIS_URL` in Render uses `rediss://` (TLS enabled).
   - Verify Upstash TLS enforcement, eviction policy (`noeviction` recommended for BullMQ), and access tokens in the Upstash Console.
4. **Git History & Key Rotation:**
   - Rotate any API keys, Firebase/Google OAuth configs, or Clerk test/live keys previously committed in git history (`5dc0331`, `20bf3b1`, `6f23467`), and rewrite git history with `git filter-repo` if exposed on a remote.

---

## Phase 2: Injection, Broken Access Control, IDOR, XSS, SSRF & Uploads

**Audit Date:** 2026-12-03  
**Scope:** Backend SQL/query layer, all REST route modules (`user.js`, `match.js`, `session.js`, `doubt.js`, `gamification.js`, `chat.js`, `voiceSearch.js`), services (`matchingEngine.js`, `tokenEconomy.js`, `sessionRouter.js`, `calendarExport.js`, `sarvamAI.js`), and frontend pages (`DoubtForum.jsx`, `Chat.jsx`, `Profile.jsx`, `SignUp.jsx`, `FindMate.jsx`, `SessionsDetail.jsx`).

---

### 1. Phase 2 Findings Summary

| ID | Severity | Title | Location | Status |
|---|---|---|---|---|
| **P2-01** | **High** | Session Booking IDOR (`learnerUid`/`matchId` Spoofing) & Enum Filter | `backend/src/routes/session.js:16,101,138-212,316-318` | **Fixed & Verified** |
| **P2-02** | **High** | Stored SVG/HTML XSS & SSRF via Unvalidated Media URLs | `backend/src/routes/user.js:53-122` | **Fixed & Verified** |
| **P2-03** | **Medium** | Match State Transition Race, Self-Chat Creation & Left-Participant Leak | `backend/src/routes/match.js:355-379,430-437`, `backend/src/routes/chat.js:119,334,375-377`, `backend/src/routes/doubt.js:656-658,763-769` | **Fixed & Verified** |
| **P2-04** | **Medium** | CRLF / Property Injection in RFC 5545 `.ics` Calendar Export | `backend/src/services/calendarExport.js:258-346` | **Fixed & Verified** |
| **P2-05** | **Medium** | Frontend Markdown HTML Injection, Weak Social Domain Check & Unsafe Links | `frontend-react/src/utils/urlSafety.js:1-60`, `frontend-react/src/pages/DoubtForum.jsx:20-41`, `SignUp.jsx:95`, `Profile.jsx:33,179,642`, `Chat.jsx:731`, `SessionsDetail.jsx:72,131` | **Fixed & Verified** |
| **P2-06** | **Medium** | Audio Upload Content Signature, Filename Sanitization & Sarvam Endpoint Validation | `backend/src/routes/voiceSearch.js:49-133,211-231`, `backend/src/services/sarvamAI.js:36-47` | **Fixed & Verified** |
| **P2-07** | **Low** | Unbounded Pagination Offsets & Non-UUID Cursor Error in Matching Query | `backend/src/services/matchingEngine.js:9-19,59,139`, `backend/src/utils/pagination.js:3,11` | **Fixed & Verified** |

---

### 2. Detailed Phase 2 Findings, Fixes & Verification

#### P2-01 — [High] IDOR in Session Booking (`POST /api/session/book`) & Enum/Auth Gaps
- **Affected Files:** `backend/src/routes/session.js:16, 101, 138-212, 316-318`
- **Root Cause:**
  - `POST /api/session/book` allowed any authenticated user to supply another user's `learnerUid`/`learnerId` in `req.body` and book a session between two unrelated users.
  - `matchId` was not checked for participant membership against `ChatThread`, allowing a caller to link a session to another pair's thread.
  - `GET /api/session/user/:uid?status=...` passed arbitrary strings directly to the Prisma `SessionStatus` enum filter; `GET /api/session/auth/google` lacked `requireAuth`.
- **Fix Applied:**
  - Rejected mismatched `req.body.learnerUid`/`learnerId` with `403` and bound `learner` strictly to `req.user`.
  - When `prisma.chatThread?.findUnique` resolves an existing thread for `matchId`, enforced active membership (`leftAt: null`) for both `learner.id` and `teacher.id` (`403` otherwise).
  - Whitelisted `status` against `VALID_SESSION_STATUSES` (`400` on invalid value) and added `requireAuth` to `GET /api/session/auth/google`.
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`1. IDOR & Broken Access Control`).

#### P2-02 — [High] Stored SVG/HTML XSS & SSRF via Profile `photoUrl` / `bannerUrl`
- **Affected Files:** `backend/src/routes/user.js:53-122`
- **Root Cause:** `validateMediaUrl` previously checked only byte size (`<= 2 MB`), allowing `data:image/svg+xml`, `data:text/html`, `javascript:`, `http://`, and private/metadata IPs (`127.0.0.1`, `169.254.169.254`, `10.0.0.0/8`, `192.168.0.0/16`, `localhost`).
- **Fix Applied:** Restricted `validateMediaUrl` to `''`, `data:image/(png|jpeg|jpg|webp);base64,...`, or public `https://` URLs via `isPrivateOrReservedHostname()` checks (blocking loopback, link-local, RFC1918, CGNAT, and `.local`/`.internal` hostnames).
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`2. Media URL Stored XSS / SSRF & Audio Upload Hardening`).

#### P2-03 — [Medium] Match State Transition Race, Self-Chat & Left-Participant Access
- **Affected Files:** `backend/src/routes/match.js:355-379, 430-437`, `backend/src/routes/chat.js:119, 334, 375-377`, `backend/src/routes/doubt.js:656-658, 763-769`
- **Root Cause & Fixes:**
  - `POST /api/match/decline` allowed overwriting an already `ACCEPTED` request to `DECLINED`; added `request.status !== 'PENDING'` guard and atomic `updateMany` inside `$transaction` for `/accept`.
  - `POST /api/chat/thread` allowed creating a thread with oneself (`me.id === partner.id`), and `GET /:matchId/detail` / `POST /:matchId/send` did not exclude participants with `leftAt !== null`. Added self-chat rejection (`400`) and `!p.leftAt` checks.
  - Added self-answer acceptance guard (`403`) and `doubt.deletedAt` / `doubt.authorId` checks on `DELETE /api/doubt/:id`.
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`1. IDOR & Broken Access Control`).

#### P2-04 — [Medium] CRLF / Property Injection in RFC 5545 `.ics` Calendar Export
- **Affected Files:** `backend/src/services/calendarExport.js:258-346`
- **Root Cause:** `generateIcsCalendar` interpolated `skill`, `peerName`, `uid`, and `meetLink` into `DESCRIPTION` and `UID` without stripping/escaping `\r\n`, permitting arbitrary iCalendar line/property injection (`ATTENDEE:`, `BEGIN:VALARM`, etc.).
- **Fix Applied:** Added `sanitizeIcsSingleLine`, `sanitizeIcsDescription`, and `sanitizeIcsUid` to escape `\`, `;`, `,`, convert newlines safely, and enforce `https://` on `meetLink`.
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`3. Calendar ICS CRLF Injection & SQL Pagination Hardening`).

#### P2-05 — [Medium] Frontend XSS, Weak Domain Validation & CSRF Posture
- **Affected Files:**
  - `frontend-react/src/utils/urlSafety.js:1-60` (new)
  - `frontend-react/src/pages/DoubtForum.jsx:20-41`
  - `frontend-react/src/pages/SignUp.jsx:95`, `Profile.jsx:33, 179, 642`, `Chat.jsx:731`, `SessionsDetail.jsx:72, 131`
- **Root Cause & Fixes:**
  - `DoubtForum.jsx` `sanitizeAndFormatMarkdown` ran `DOMPurify` after regex formatting without escaping raw HTML first, allowing injected `<a>` / `<h1>`–`<h4>` / `class` markup. Now escapes all HTML entities before markdown formatting and limits `DOMPurify` to `['em', 'strong', 'code', 'pre', 'br']` with `ALLOWED_ATTR: ['class']`.
  - `SignUp.jsx` previously checked `hostname.includes(domain)` (bypassable via `https://github.com.evil.com`), and `Profile.jsx` `getSocialUrl` returned any `http(s)://` URL verbatim. Replaced with `isAllowedDomainUrl` / `getSafeSocialUrl` / `getSafeMediaUrl` / `getSafeHttpsUrl` enforcing `https:` and exact/subdomain matching.
  - Updated external links in `Chat.jsx` and `SessionsDetail.jsx` to `rel="noopener noreferrer"` and validated `https://` for meeting links.
  - **CSRF Posture:** Backend API uses stateless `Authorization: Bearer <Clerk JWT>` headers (zero auth cookies) with strict origin allowlisting (`CORS` rejects `*` and unlisted origins), mitigating standard cookie-based CSRF.
- **Test Proof:** `frontend-react/src/test/securityPhase2.test.jsx`.

#### P2-06 — [Medium] Audio Upload Signature & Filename Hardening + Sarvam URL Validation
- **Affected Files:** `backend/src/routes/voiceSearch.js:49-133, 211-231`, `backend/src/services/sarvamAI.js:36-47`
- **Root Cause & Fixes:**
  - `voiceSearch.js` uses `multer.memoryStorage()` (no disk temp files) but previously trusted `file.mimetype` and `file.originalname` verbatim. Added `validateAudioBuffer()` to reject empty payloads (`400`), HTML/SVG/XML/script/shebang/PE/ELF/PDF/ZIP/image signatures disguised as audio (`415`), and mismatched binary audio containers (`415`), plus `sanitizeUploadFilename()` using `path.basename`.
  - Added `assertSafeServiceUrl()` in `sarvamAI.js` enforcing `https://` on `SARVAM_STT_URL` and `SARVAM_CHAT_URL` (user input cannot influence outbound URLs).
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`2. Media URL Stored XSS / SSRF & Audio Upload Hardening`).

#### P2-07 — [Low] SQL Query Parameterization, Cursor UUID Validation & Pagination Bounds
- **Affected Files:** `backend/src/services/matchingEngine.js:9-19, 59, 139`, `backend/src/utils/pagination.js:3, 11`
- **Assessment & Fix:**
  - Audited all raw SQL usage across `backend/src/`: only `matchingEngine.js:229` uses `prisma.$queryRaw`, strictly via `Prisma.sql` parameterized template literals and static `orderBySql` whitelisting (zero `$queryRawUnsafe`/`$executeRawUnsafe` or string interpolation).
  - Added `UUID_REGEX` validation in `decodeCursor()` to prevent malformed cursor DB errors (`22P02`) and capped `offset` at `10000` in both `matchingEngine.js` and `pagination.js`.
- **Test Proof:** `backend/tests/securityPhase2.test.js` (`3. Calendar ICS CRLF Injection & SQL Pagination Hardening`).

---

### 3. Phase 2 Verification Results (Post-Final-Edit)

- **Backend (`cd backend && pnpm prisma validate && pnpm test`):**
  - `prisma validate`: **PASS**
  - `jest --runInBand`: **26 passed / 26 total suites**, **180 passed / 180 total tests** (using mocked/in-memory Prisma & Redis).
- **Frontend (`cd frontend-react && pnpm lint && pnpm test`):**
  - `eslint .`: **PASS** (0 errors)
  - `vitest run`: **18 passed / 18 total files**, **48 passed / 48 total tests**.

---

## Phase 3: Real-Time Chat (Socket.io), Jitsi Meet Call Security, Recording Consent & Privacy

**Audit Date:** 2026-12-03  
**Scope:** Socket.io auth & event handlers (`backend/src/config/socket.js`, `backend/src/middleware/socketAuth.js`), chat routes & persistence (`backend/src/routes/chat.js`, `backend/src/services/chatService.js`, `backend/src/services/chatPersistenceService.js`, `backend/src/queues/chatPersistenceQueue.js`, `backend/src/workers/chatPersistenceWorker.js`), session & video-call integration (`backend/src/routes/session.js`, `backend/src/services/calendarExport.js`, `backend/src/services/sessionRouter.js`), voice search & Sarvam STT (`backend/src/routes/voiceSearch.js`, `backend/src/services/sarvamAI.js`), and frontend clients (`frontend-react/src/context/NotificationContext.jsx`, `frontend-react/src/pages/Chat.jsx`, `frontend-react/src/pages/SessionsDetail.jsx`, `frontend-react/src/pages/FindMate.jsx`, `frontend-react/src/pages/DoubtForum.jsx`, `frontend-react/src/utils/urlSafety.js`).

---

### 1. Honest Privacy & Architecture Assessments

#### A. Chat Encryption Posture (NOT End-to-End Encrypted)
- **Truthful Architecture:** MindCraft chat is **NOT end-to-end encrypted (E2EE)**.
- **Transmission:** Messages travel over HTTPS/WSS (TLS in transit) between the browser and the Express/Socket.io backend, authenticated via Clerk JWTs.
- **Queuing & Storage:** Messages are enqueued in plaintext into BullMQ (`chatPersistenceQueue.js` -> Upstash Redis over `rediss://` TLS in production) and persisted in **plaintext** in PostgreSQL (`ChatMessage.text`, `ChatThread.lastMessage` in Neon, protected by Neon's infrastructure encryption at rest) so the server can serve paginated chat history (`GET /api/chat/:matchId/history`). Client-side caches (`mindcraft-cache:chat-history:*` in `localStorage`) are wiped on sign-out via `clearCache()`.
- **UI/Documentation Claim Check:** Audited `README.md`, `DEPLOYMENT.md`, `backend/src/`, and `frontend-react/src/` — **zero** false claims of E2EE exist in the UI or documentation.

#### B. Public Jitsi Meet (`meet.jit.si`) Limitations
- MindCraft hardens room discovery by deriving unguessable 128-bit HMAC-SHA256 room tokens (`MindCraft-<32 hex chars>`) and restricting link release strictly to the two authenticated participants of an accepted (`UPCOMING`/`ACCEPTED`) session.
- **Remaining Architectural Limitations of Public `meet.jit.si`:**
  1. Public `meet.jit.si` servers do **not** enforce MindCraft's Clerk JWT authentication natively—anyone who obtains the room URL out-of-band (e.g., if shared by a participant) can join the room.
  2. Public `meet.jit.si` allows room participants to initiate local or third-party/cloud recording or livestreaming from the Jitsi client UI unless MindCraft migrates to a self-hosted Jitsi instance (Prosody + JWT auth + moderator-only recording disabled) or LiveKit/Daily with server-issued short-lived room JWTs and explicit recording consent gates.

#### C. Voice Search & Screen/Call Recording Posture
- **Zero Unauthorized Recording:** Repository-wide audit of `getDisplayMedia`, `MediaRecorder`, `getUserMedia`, and `webkitGetUserMedia` confirmed **zero** screen-capture or call-recording code exists anywhere in the codebase.
- **Explicit Consent & Immediate Hardware Release:** Microphone access (`navigator.mediaDevices.getUserMedia({ audio: true })`) exists only in `FindMate.jsx` (voice search) and `DoubtForum.jsx` (voice-to-text doubt composer), is triggered strictly on explicit button click, displays active recording state (`Listening... Tap to stop` / `aria-pressed`), and immediately calls `track.stop()` on all `MediaStream` tracks upon stopping (before uploading) or component unmount.
- **Zero Silent Retention (`voiceSearch.js`):** Audio is processed strictly in memory via `multer.memoryStorage()` (never written to disk, PostgreSQL, or application logs), forwarded to Sarvam AI STT (`sarvamAI.js`), and explicitly wiped from the Node.js `Buffer` (`buffer.fill(0)`) inside a `finally` block immediately after transcription.

---

### 2. Phase 3 Findings Summary

| ID | Severity | Title | Location | Status |
|---|---|---|---|---|
| **P3-01** | **High** | Predictable Jitsi Room Names (`MindCraft-<sessionId>`) & Pre-Acceptance `meetLink` Exposure | `backend/src/services/calendarExport.js`, `backend/src/routes/session.js`, `backend/src/services/sessionRouter.js`, `frontend-react/src/pages/SessionsDetail.jsx` | **Fixed & Verified** |
| **P3-02** | **Medium** | Missing Message Length Bounds, Typing/Read Flood Guards, Socket `chat:edit`/`chat:delete` Handlers & REST Edit/Delete Participant Checks | `backend/src/config/socket.js`, `backend/src/routes/chat.js` | **Fixed & Verified** |
| **P3-03** | **Medium** | Microphone `MediaStream` Tracks Left Active During Network Upload & Missing Unmount Cleanup | `frontend-react/src/pages/FindMate.jsx`, `frontend-react/src/pages/DoubtForum.jsx`, `backend/src/routes/voiceSearch.js` | **Fixed & Verified** |
| **P3-04** | **Low** | Chat Calendar `window.open` Missing `noopener,noreferrer` & Unsanitized Partner Photo/Link Rendering | `frontend-react/src/pages/Chat.jsx`, `frontend-react/src/utils/urlSafety.js`, `frontend-react/src/context/NotificationContext.jsx` | **Fixed & Verified** |

---

### 3. Detailed Phase 3 Fixes & Verification

#### P3-01 — [High] Unguessable Jitsi Room Secrets & Accepted-Session Link Gating
- **Root Cause:**
  - `calendarExport.js` (`getSessionMeetLink` and `generateIcsCalendar`), `sessionRouter.js` (`completeSession`), and `SessionsDetail.jsx` previously constructed predictable room URLs (`https://meet.jit.si/MindCraft-${session.id}`), allowing anyone guessing or observing a session UUID to join active calls.
  - `session.js` (`normalizeSession`, `GET /:sessionId/calendar`, `GET /:sessionId/ics`) and `SessionsDetail.jsx` returned or synthesized `meetLink` for `PENDING`, `CANCELLED`, `REJECTED`, and `COMPLETED` sessions instead of restricting links to accepted (`UPCOMING`/`ACCEPTED`) sessions.
- **Fix Applied:**
  - Replaced deterministic `MindCraft-${sessionId}` links in `calendarExport.js` (`generateSessionRoomSecret`, `getSessionMeetLink`, `generateIcsCalendar`) with 128-bit HMAC-SHA256 room tokens keyed by `MEET_ROOM_SECRET` / `CLERK_SECRET_KEY` (fail-closed in production; ephemeral CSPRNG fallback in non-production) bound to `sessionId`, `teacherId`, and `learnerId`.
  - Restricted `normalizeSession()` in `session.js` to return `meetLink` strictly to authenticated participants (`teacherId` or `learnerId`) when `status` is `UPCOMING` or `ACCEPTED` (`''` otherwise).
  - Updated `GET /:sessionId/ics`, `GET /:sessionId/calendar`, and `POST /:sessionId/export-calendar` in `session.js` to return HTTP `409` for non-accepted sessions (`PENDING`/`CANCELLED`/`REJECTED`/`COMPLETED`).
  - Updated `sessionRouter.js` (`completeSession`) to return `meetLink: ''` and removed the client-side predictable fallback in `SessionsDetail.jsx`.
- **Test Proof:** `backend/tests/securityPhase3.test.js`, `backend/tests/sessionLifecycle.test.js`, `backend/tests/sessionRouter.test.js`, `frontend-react/src/test/securityPhase3.test.jsx`.

#### P3-02 — [Medium] Socket.io & REST Chat Validation, Rate Limiting & Author-Only Controls
- **Root Cause & Fixes:**
  - `socket.js`: Added `isNonEmptyString` validation on `threadId`/`messageId`/`clientMessageId`, enforced `MAX_CHAT_MESSAGE_LENGTH = 4000`, added per-socket token-bucket rate limits for `chat:typing` (10 / 2s) and `chat:read` (10 / 2s) alongside `chat:message` (5 / 2s), and added `chat:edit` and `chat:delete` socket handlers that verify active `ChatParticipant` (`leftAt === null`), message thread match, `senderId === socket.userId`, `!message.deletedAt`, max length, and rate limits before updating Prisma and emitting.
  - `chat.js`: Enforced `MAX_CHAT_MESSAGE_LENGTH = 4000` on `POST /:matchId/send` and `PATCH /:matchId/message/:messageId`, validated `clientMessageId` length (`<= 128`), and added `assertParticipant(matchId, user.id)` and `!message.deletedAt` guards to `PATCH` and `DELETE` message routes.
- **Test Proof:** `backend/tests/securityPhase3.test.js` (`1. Socket.io Room Authorization, Message Limits & Author-Only Edit/Delete`).

#### P3-03 — [Medium] Microphone Lifecycle Cleanup & Voice Buffer Zeroing
- **Root Cause & Fixes:**
  - `FindMate.jsx` and `DoubtForum.jsx`: Previously stopped `MediaStream` tracks *after* awaiting the `/api/voice-search` upload and lacked unmount cleanup if the user navigated away or closed the modal mid-recording. Now both call `stopMediaTracks()` immediately inside `mediaRecorder.onstop` before network upload and run a `useEffect` unmount cleanup that stops active recorders and all audio tracks without uploading.
  - `voiceSearch.js`: Added `Buffer.fill(0)` + `req.file.buffer = null` in a `finally` block so raw voice audio is wiped from memory immediately after Sarvam AI STT completes or errors.
- **Test Proof:** `backend/tests/securityPhase3.test.js` (`3. Voice Search In-Memory Processing & Zero Silent Retention`), `frontend-react/src/test/securityPhase3.test.jsx`.

#### P3-04 — [Low] Chat Client Link/Avatar Safety & Session Isolation
- **Root Cause & Fixes:**
  - `Chat.jsx` & `urlSafety.js`: Added `getSafeWebUrl()` for chat message links, wrapped `partner?.photoUrl` with `getSafeMediaUrl()`, enforced `getSafeHttpsUrl()` + `'noopener,noreferrer'` on calendar `window.open()`, and enforced `maxLength={4000}` in the message composer.
  - `NotificationContext.jsx`: Scoped `activeThreads`, `activeUnreadCounts`, and `activeNotifications` to `shouldConnect` so in-memory notification/thread state is cleared immediately on logout or auth gate transitions.
- **Test Proof:** `frontend-react/src/test/securityPhase3.test.jsx`.

---

### 4. Phase 3 Verification Results (Post-Final-Edit)

- **Backend (`cd backend && pnpm prisma validate && pnpm test`):**
  - `prisma validate`: **PASS** (`schema.prisma` valid)
  - `jest --runInBand`: **27 passed / 27 total suites**, **188 passed / 188 total tests** (using mocked/in-memory Prisma, Redis, Clerk, and Sarvam STT).
- **Frontend (`cd frontend-react && pnpm lint && pnpm test`):**
  - `eslint .`: **PASS** (0 errors)
  - `vitest run`: **19 passed / 19 total files**, **51 passed / 51 total tests**.

---

## Phase 4: Infrastructure Hardening, Dependencies, Logging & Error Handling

**Audit Date:** 2026-12-03  
**Scope:** Express/Render server & middleware (`backend/server.js`, `backend/src/middleware/errorHandler.js`, `backend/src/utils/logRedactor.js`, `backend/src/config/socket.js`), external integrations & workers (`backend/src/services/sarvamAI.js`, `backend/src/routes/clerkWebhook.js`, `backend/src/workers/chatPersistenceWorker.js`, `backend/src/workers/weeklyAuditWorker.js`), Vercel SPA headers & build (`frontend-react/vercel.json`, `frontend-react/index.html`, `frontend-react/vite.config.js`), workspace dependency graph (`pnpm-workspace.yaml`, `backend/package.json`, `frontend-react/package.json`), and repo hygiene (`.gitignore`, `.github/workflows/ci.yml`, `DEPLOYMENT.md`).

---

### 1. Phase 4 Findings Summary

| ID | Severity | Title | Location | Status |
|---|---|---|---|---|
| **P4-01** | **High** | `ws` Production Dependency Vulnerability (GHSA-37g9-w4hg-h9qr, `<8.23.0`) | `pnpm-workspace.yaml`, `frontend-react/package.json` (`socket.io-client>engine.io-client>ws`) | **Fixed & Verified** |
| **P4-02** | **High** | Missing Security Headers & CSP on Vercel Frontend (`vercel.json`) | `frontend-react/vercel.json` | **Fixed & Verified** |
| **P4-03** | **Medium** | Incomplete Rate Limiting on Auth, REST Chat, Session Booking & Match Endpoints + Prod CORS Default | `backend/server.js`, `backend/src/config/socket.js` | **Fixed & Verified** |
| **P4-04** | **Medium** | Unscrubbed Upstream/Error Logs & Production Error Metadata Exposure | `backend/src/utils/logRedactor.js` (new), `backend/src/middleware/errorHandler.js`, `backend/server.js`, `backend/src/services/sarvamAI.js`, `backend/src/routes/clerkWebhook.js`, `backend/src/workers/*` | **Fixed & Verified** |

---

### 2. Detailed Phase 4 Findings, Fixes & Verification

#### P4-01 — [High] Dependency CVE (`ws < 8.23.0`, GHSA-37g9-w4hg-h9qr) & Supply-Chain Hygiene
- **Finding:** Initial `pnpm audit --prod` flagged 1 High severity advisory (`GHSA-37g9-w4hg-h9qr` — memory exhaustion DoS via unbounded automatic pong responses in `ws >=8.0.0 <8.23.0` via `frontend-react>socket.io-client>engine.io-client>ws@8.21.3`).
- **Fix Applied:** Added `ws: '>=8.23.0'` to `pnpm-workspace.yaml` `overrides` and ran `pnpm install`.
- **Post-Fix `pnpm audit --prod` Results:**
  - `cd backend && pnpm audit --prod`: **No known vulnerabilities found** (0 vulnerabilities).
  - `cd frontend-react && pnpm audit --prod`: **No known vulnerabilities found** (0 vulnerabilities).
- **Env & Secret Isolation Check:**
  - `git ls-files '*.env*'` returned **only** `backend/.env.example` and `frontend-react/.env.example`.
  - Grep across `frontend-react/src`, `frontend-react/index.html`, and `frontend-react/vercel.json` confirmed **zero** references to backend secrets (`CLERK_SECRET_KEY`, `DATABASE_URL`, `REDIS_URL`, `SARVAM_API_KEY`, `MEET_ROOM_SECRET`, `GOOGLE_CLIENT_SECRET`).

#### P4-02 — [High] Vercel Frontend HTTP Security Headers & Content-Security-Policy
- **Finding:** `frontend-react/vercel.json` previously configured only `Cache-Control` headers, leaving the SPA without `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, or `Content-Security-Policy`.
- **Fix Applied (`frontend-react/vercel.json`):** Added root `/(.*)` headers:
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), geolocation=(), microphone=(self), payment=(), usb=()` (restricts camera/geolocation/payment/USB while allowing `microphone=(self)` for Voice Search & Doubt Voice Typing)
  - `Content-Security-Policy`: `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `upgrade-insecure-requests`, `worker-src 'self' blob:` (for VitePWA & Clerk), and explicit allowlists for Clerk (`*.clerk.accounts.dev`, `*.clerk.com`, `api.clerk.com`, `img.clerk.com`, `challenges.cloudflare.com`), Render/Railway API & WebSockets (`*.onrender.com`, `*.up.railway.app`), Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`), avatars (`api.dicebear.com`, `ui-avatars.com`), and Jitsi Meet (`meet.jit.si`).

#### P4-03 — [Medium] Express Helmet, CORS Fail-Closed Posture, Body Caps & Rate Limiters
- **Express Headers (`backend/server.js`):** Configured `helmet` explicitly with `contentSecurityPolicy: false` (API-only), `hsts: { maxAge: 31536000, includeSubDomains: true }`, `frameguard: { action: 'deny' }`, and `referrerPolicy: { policy: 'strict-origin-when-cross-origin' }`, with `X-Powered-By` disabled and `app.set('trust proxy', 1)` enabled for Render.
- **CORS (`backend/server.js`, `backend/src/config/socket.js`):** Confirmed wildcard `*` is stripped/rejected, `credentials: true` never reflects arbitrary `Origin` headers, and updated empty-env fallback so `NODE_ENV === 'production'` fails closed (`[]`) rather than falling back to `localhost`.
- **Body Limits:** Confirmed `express.json({ limit: '3mb' })` and `express.urlencoded({ extended: true, limit: '3mb' })` cap JSON payloads tightly while supporting 2 MB base64 profile media uploads (`user.js`).
- **Rate Limiting Coverage (`backend/server.js`):** Retained `globalLimiter` (1000 / 15m), `strictLimiter` (30 / 1m on `/api/voice-search`), `voiceSearchLimiter` (10 / 1m in `voiceSearch.js`), and `doubtCreationLimiter` (5 / 10m on `POST /api/doubt`), and added dedicated limiters for:
  - Auth/onboarding (`authActionLimiter`: 30 / 15m on `/api/auth`, `POST /api/user/register`, `POST /api/user/sync`, `DELETE /api/user/me`)
  - REST chat creation (`chatWriteLimiter`: 60 / 1m on `POST /api/chat/:matchId/send`, `POST /api/chat/thread`)
  - Session booking (`sessionBookingLimiter`: 20 / 15m on `POST /api/session/book`)
  - Match actions (`matchActionLimiter`: 30 / 15m on `POST /api/match/request`, `/accept`, `/decline`)

#### P4-04 — [Medium] Log Scrubbing & Production Error Redaction
- **Finding:** `errorHandler.js` previously logged raw `err.meta` / `err.message` on Prisma errors, reflected `e.value` in `formatValidationErrors` in production, and returned `err.meta?.cause` on `P2025`. `sarvamAI.js:634` logged raw upstream `body`, and `server.js` / BullMQ workers logged raw `err` objects.
- **Fix Applied:**
  - Created `backend/src/utils/logRedactor.js` (`redactSensitiveText`, `sanitizeErrorForLog`) to scrub Bearer tokens, JWTs (`eyJ...`), Clerk/Svix keys (`sk_`, `pk_`, `whsec_`), PostgreSQL/Redis connection credentials, and `api-subscription-key`/`authorization`/`secret` pairs.
  - Updated `errorHandler.js` to omit validation `value` in production, suppress `err.meta` and `err.meta?.cause` in production, and scrub production error logs via `sanitizeErrorForLog` / `redactSensitiveText` (stack traces never returned in HTTP responses).
  - Updated `sarvamAI.js`, `clerkWebhook.js`, `server.js`, `chatPersistenceWorker.js`, and `weeklyAuditWorker.js` to sanitize logged errors.

---

### 3. Phase 4 Verification Results (Post-Final-Edit)

- **Backend (`cd backend && pnpm prisma validate && pnpm test --silent`):**
  - `prisma validate`: **PASS** (`schema.prisma` valid)
  - `jest --runInBand`: **28 passed / 28 total suites**, **195 passed / 195 total tests** (including `backend/tests/securityPhase4.test.js`, using mocked Prisma/Redis/Clerk).
- **Frontend (`cd frontend-react && pnpm lint && pnpm test -- --run && pnpm build`):**
  - `eslint .`: **PASS** (0 errors)
  - `vitest run`: **19 passed / 19 total files**, **51 passed / 51 total tests**
  - `vite build`: **PASS** (production bundle + PWA service worker built in `2.41s`).
- **Dependency Audit (`pnpm audit --prod`):**
  - `backend`: **0 vulnerabilities**
  - `frontend-react`: **0 vulnerabilities**.

---

## Phase 5: Automated Security & Regression Tests

**Audit Date:** 2026-12-03  
**Scope:** End-to-end adversarial security regression suites covering Phases 1–4 across backend (`backend/tests/securityHardening.test.js`) and frontend (`frontend-react/src/test/SecurityHardening.test.jsx`), executed against mocked/in-memory Prisma, Redis, Clerk (with real `@clerk/express` `verifyToken` fallback for forged JWTs), Svix webhook verification, Socket.io server handlers, and JSDOM.

---

### 1. Phase 5 Security Test Matrix

| Domain | Test File | Negative / Adversarial Test Cases Verified | Result |
|---|---|---|---|
| **Auth & Webhook** | `backend/tests/securityHardening.test.js` | Missing `Authorization` header (`401`); forged RS256 JWT rejected by real `@clerk/express` `verifyToken` (`401`); missing/invalid/wrong-secret Svix webhook signatures rejected (`400`); deactivated (`deletedAt !== null`) user blocked on protected routes and `/register` query-substring bypass (`403`) | **PASS (3/3)** |
| **IDOR & Access Control** | `backend/tests/securityHardening.test.js` | User A blocked from editing/deleting User B profile & skills (`403`); User A blocked from reading/posting in User B/C private chat thread (`403`/`404`); User A blocked from accepting/rejecting/completing/cancelling User B/C tutoring session (`403`); User A blocked from editing/deleting User B doubt (`404`/`403`) or chat message (`403`) | **PASS (4/4)** |
| **Mass Assignment & Business Logic** | `backend/tests/securityHardening.test.js` | Forged `tokens`/`mindTokens: 999999`, `role: 'admin'`, `streak`/`currentStreak`/`longestStreak: 500`, `totalSessions: 999` ignored in `POST /api/user/register` and `PUT /api/user/profile`; self-verifying own doubt answer blocked (`403`); double-completing a session blocked (`409`, `totalSessions` incremented once) | **PASS (2/2)** |
| **Injection & Upload Abuse** | `backend/tests/securityHardening.test.js` | SQL-like payloads in `GET /api/user/search` and `findMatches` filters + malicious `cursor` safely parameterized via `Prisma.sql`; `javascript:` URLs and `image/svg+xml` (`data:image/svg+xml`) in `photoUrl`/`avatarUrl`/`bannerUrl` rejected (`400`); non-audio MIME, PNG-spoofed `audio/webm`, and oversized (`> 10 MB`) `voiceSearch` uploads rejected (`415`/`413`); CRLF payloads in `.ics` export stripped/escaped | **PASS (4/4)** |
| **Call & Chat Security** | `backend/tests/securityHardening.test.js` | Jitsi Meet link uses 128-bit HMAC-SHA256 room token (`MindCraft-<32 hex chars>`), excludes `sessionId`, hidden (`''`/`409`) when `PENDING`, and blocked (`403`) for non-participants; Socket.io `thread:join` and `chat:message` by non-participant rejected (`Unauthorized thread access`) | **PASS (2/2)** |
| **Error & Log Scrubbing** | `backend/tests/securityHardening.test.js` | Production `globalErrorHandler` (`NODE_ENV=production`) hides stack traces, suppresses Prisma `meta.cause`, omits `formatValidationErrors` `value`, and redacts DB credentials (`postgresql://...`), Bearer JWTs, and `sk_live_` secrets from logs | **PASS (1/1)** |
| **Frontend URL Safety & XSS** | `frontend-react/src/test/SecurityHardening.test.jsx` | `urlSafety.js` helpers reject `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, and lookalike domains; `DoubtForum`, `SessionsDetail`, and `Profile` render zero clickable `a[href^="javascript:" i]` links or `img[src^="javascript:" i]` tags | **PASS (2/2)** |
| **Frontend Mic Lifecycle** | `frontend-react/src/test/SecurityHardening.test.jsx` | `FindMate` voice search never auto-requests mic on mount, calls `track.stop()` immediately on stop before upload resolves, and stops active `MediaStream` tracks on unmount without uploading | **PASS (1/1)** |
| **Frontend HTTP Security Headers** | `frontend-react/src/test/SecurityHardening.test.jsx` | `frontend-react/vercel.json` enforces `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and strict `Content-Security-Policy` (`object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`) | **PASS (1/1)** |

---

### 2. Phase 5 Verification Gate Outputs

#### Frontend Gate (`cd frontend-react && pnpm lint && pnpm test && pnpm build`)
```text
$ eslint .
$ vitest run

 RUN  v4.1.12 /Users/apple/Desktop/Mind-Craft/frontend-react

 Test Files  20 passed (20)
      Tests  55 passed (55)
   Start at  07:15:21
   Duration  13.41s (transform 3.31s, setup 7.22s, import 18.01s, tests 21.83s, environment 31.26s)

$ vite build
vite v8.3.8 building client environment for production...
✓ 3806 modules transformed.
✓ built in 1.54s
PWA v1.3.0
mode      generateSW
precache  52 entries (2958.75 KiB)
files generated
  dist/sw.js
  dist/workbox-4e9e9954.js
```
- **Exit Code:** `0`

#### Backend Gate (`cd backend && pnpm prisma validate && pnpm test`)
```text
Prisma schema loaded from prisma/schema.prisma
The schema at prisma/schema.prisma is valid 🚀
$ jest --runInBand
PASS tests/securityHardening.test.js
...
Test Suites: 29 passed, 29 total
Tests:       211 passed, 211 total
Snapshots:   0 total
Time:        8.407 s, estimated 13 s
Ran all test suites.
```
- **Exit Code:** `0` (all 29 suites / 211 tests ran and passed in-process using mocked/in-memory Prisma, Redis, Clerk, and Sarvam STT).

---

## Phase 6: Final Executive Security Deliverable (CISO Synthesis)

**Report Date:** 2026-12-03  
**Assessment Scope:** Full-stack repository review and automated verification across Phases 1–5 (`backend/`, `frontend-react/`, `backend/prisma/schema.prisma`, `.github/workflows/ci.yml`, `pnpm-workspace.yaml`).

---

### 1. Executive Security Assessment

MindCraft has completed a six-phase security engineering audit and remediation program covering identity/authentication, PII protection, access control/IDOR, injection/upload defense, real-time Socket.io chat, Jitsi video-call privacy, voice-search handling, infrastructure headers, rate limiting, and production log/error scrubbing.

- **Honest Overall Risk Posture:** **Moderate-Low at the Application Code Layer (Conditional on Operator Cloud Configuration).** Passing unit, integration, lint, and build suites do **not** make MindCraft "100% secure." Application-layer defenses verified locally will fail or degrade if production cloud controls (Clerk live keys and MFA/attack protection, Render `NODE_ENV=production` and secret management, Neon TLS and backups, Upstash `rediss://` and `noeviction`, and historical secret rotation) are misconfigured.
- **Locally Verified Code-Level Controls:** Server-side Clerk JWT verification, Svix webhook signature validation, deactivated-account blocking, permanent account anonymization/deletion, owner/participant IDOR enforcement, parameterized `Prisma.sql` queries, SVG/SSRF/audio magic-byte upload guards, RFC 5545 `.ics` CRLF sanitization, HMAC-SHA256 Jitsi room token derivation, Socket.io rate-limited room/author authorization, microphone `MediaStream` cleanup and memory zeroing, Express Helmet/CORS/rate limiters, Vercel security headers/CSP, and production error/log redaction are implemented in code and verified by automated suites.
- **Operator-Owned Runtime & Cloud Controls:** Live cloud infrastructure (Clerk, Neon, Upstash, Render, Vercel), production environment variables, third-party SaaS policies (`meet.jit.si`, Sarvam AI), secret rotation for historical git commits, and external penetration testing against a live staging environment remain **the operator's responsibility** and cannot be verified locally.

---

### 2. Prioritized Vulnerability Report (Phases 1–4 Consolidated)

Ordered strictly by severity (`Critical → High → Medium → Low → Info`):

| ID | Severity | Category | Affected `file:line` | Exploit Scenario | Status | Verification Test |
|---|---|---|---|---|---|---|
| **P1-01** | **Critical** | Auth / Account Takeover | `backend/src/routes/user.js:318-360,432,532`, `backend/src/utils/userResolver.js:89-125`, `backend/src/services/clerkUserSync.js:13-22` | Authenticated attacker supplies victim's email in `req.body.email` on `/register` or `/sync` to overwrite `clerkUserId` and hijack victim account. | **FIXED** | `backend/tests/securityPhase1.test.js`, `backend/tests/securityHardening.test.js` |
| **P1-02** | **High** | Auth Bypass | `backend/src/middleware/auth.js:18-72`, `backend/src/middleware/socketAuth.js:13-17`, `backend/src/services/authUserCache.js:32-43` | Deactivated user appends `?q=/register` to any `requireAuth` URL to bypass `403` deactivation enforcement or reuse cached records. | **FIXED** | `backend/tests/securityJwtReal.test.js`, `backend/tests/securityPhase1.test.js`, `backend/tests/securityHardening.test.js` |
| **P1-03** | **High** | Privacy / PII Retention | `backend/src/services/accountDeletion.js:18-101`, `backend/src/routes/user.js:799,1113`, `backend/src/services/clerkUserSync.js:150-163` | Account deletion (`DELETE /api/user/:uid` or `user.deleted`) left PII, GPS coordinates, skills, messages, and Clerk session active; `DELETE /api/user/me` returned `403`. | **FIXED** | `backend/tests/securityPhase1.test.js` |
| **P1-04** | **High** | Excessive Data Exposure | `backend/src/routes/user.js:362,708,814`, `backend/src/services/matchingEngine.js:21-43`, `backend/src/routes/chat.js:343,384`, `backend/src/routes/doubt.js:164-206` | Peer/public endpoints leaked user `email`, `latitude`, `longitude`, private `recentTransactions`, and deleted author profiles. | **FIXED** | `backend/tests/securityPhase1.test.js` |
| **P2-01** | **High** | Broken Access Control / IDOR | `backend/src/routes/session.js:103,111-285,317-320` | Caller spoofs `learnerUid`/`matchId` in `POST /api/session/book` to book sessions for arbitrary users, injects invalid enum filters, or hits `/auth/google` unauthenticated. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P2-02** | **High** | Stored XSS & SSRF | `backend/src/routes/user.js:53-126` | Attacker saves `data:image/svg+xml`, `javascript:`, or internal cloud metadata URLs (`169.254.169.254`, `127.0.0.1`) in `photoUrl`/`bannerUrl`. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P3-01** | **High** | Insecure Call Room / IDOR | `backend/src/services/calendarExport.js:13-34,79-89`, `backend/src/routes/session.js:771-851`, `backend/src/services/sessionRouter.js:73`, `frontend-react/src/pages/SessionsDetail.jsx:72-73` | Outsider guesses deterministic `MindCraft-<sessionId>` Jitsi URL or reads `meetLink` before session acceptance. | **FIXED** | `backend/tests/securityPhase3.test.js`, `backend/tests/securityHardening.test.js`, `frontend-react/src/test/securityPhase3.test.jsx` |
| **P4-01** | **High** | Vulnerable Dependency | `pnpm-workspace.yaml`, `frontend-react/package.json` (`ws < 8.23.0`, `GHSA-37g9-w4hg-h9qr`) | Transitive `ws@8.21.3` vulnerable to memory exhaustion DoS via unbounded automatic pong frames. | **FIXED** | `pnpm audit --prod` (`0` vulnerabilities) |
| **P4-02** | **High** | Security Misconfiguration | `frontend-react/vercel.json:10-40` | Deployed SPA lacked `HSTS`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy`. | **FIXED** | `backend/tests/securityPhase4.test.js`, `frontend-react/src/test/SecurityHardening.test.jsx` |
| **P1-05** | **Medium** | Transport / Webhook Integrity | `backend/src/config/prisma.js:5-26`, `backend/src/config/redis.js:5-29`, `backend/src/routes/clerkWebhook.js:24-31` | Production DB/Redis connections could run without TLS; webhook handler fell back to `JSON.stringify(req.body)` instead of rejecting non-raw bodies. | **FIXED** | `backend/tests/securityPhase1.test.js`, `backend/tests/securityHardening.test.js` |
| **P1-06** | **Medium** | Secret History & Client Cache | Git commits `5dc0331`, `20bf3b1`, `6f23467`; `frontend-react/src/utils/cache.js:24-37`, `frontend-react/src/context/AuthContext.jsx:209-217` | `.env` / `google-services.json` existed in earlier git commits (removed from `HEAD`); `localStorage` chat cache persisted across logout on shared devices. | **MITIGATED** | `frontend-react/src/test/AuthLogoutCache.test.jsx` (Client fixed; operator key rotation & history scrub pending) |
| **P2-03** | **Medium** | Race Condition & Business Logic | `backend/src/routes/match.js:331-437`, `backend/src/routes/chat.js:195,229,399`, `backend/src/routes/doubt.js:656-698,752-769` | Race could decline an accepted match; user could create self-chat, act as left participant, or accept own doubt answer. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P2-04** | **Medium** | CRLF / Property Injection | `backend/src/services/calendarExport.js:258-346` | Unsanitized `\r\n` in session skill/peer name injected arbitrary iCalendar properties (`ATTENDEE:`, `BEGIN:VALARM`) into `.ics` exports. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P2-05** | **Medium** | Client XSS & Link Validation | `frontend-react/src/utils/urlSafety.js:1-67`, `DoubtForum.jsx:20-41`, `SignUp.jsx:95`, `Profile.jsx:34,579-646`, `Chat.jsx:740-744` | Raw HTML in markdown answers, lookalike domain bypass (`github.com.evil.com`), or `javascript:` links in profile/chat UI. | **FIXED** | `frontend-react/src/test/securityPhase2.test.jsx`, `frontend-react/src/test/SecurityHardening.test.jsx` |
| **P2-06** | **Medium** | Upload Spoofing & Outbound URL | `backend/src/routes/voiceSearch.js:50-132,210-230`, `backend/src/services/sarvamAI.js:36-47` | Spoofed audio MIME types (HTML/SVG/PNG/ELF), unsafe upload filenames, or non-HTTPS Sarvam service URLs. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P3-02** | **Medium** | Socket.io Chat Abuse & IDOR | `backend/src/config/socket.js:13-43,144-563`, `backend/src/routes/chat.js:81-255` | Unbounded chat payloads, unthrottled typing/read events, and missing author/active-participant checks on edit/delete. | **FIXED** | `backend/tests/securityPhase3.test.js`, `backend/tests/securityHardening.test.js` |
| **P3-03** | **Medium** | Hardware Mic & Audio Retention | `frontend-react/src/pages/FindMate.jsx`, `frontend-react/src/pages/DoubtForum.jsx`, `backend/src/routes/voiceSearch.js:239-243` | Mic tracks remained active while upload awaited network response or component unmounted; raw audio buffer remained in Node memory. | **FIXED** | `backend/tests/securityPhase3.test.js`, `frontend-react/src/test/securityPhase3.test.jsx`, `frontend-react/src/test/SecurityHardening.test.jsx` |
| **P4-03** | **Medium** | Rate Limiting & CORS Fail-Open | `backend/server.js`, `backend/src/config/socket.js:53-80` | Missing per-route rate limiters on auth/chat/booking/match; empty CORS env fell back to `localhost` even in production. | **FIXED** | `backend/tests/securityPhase4.test.js` |
| **P4-04** | **Medium** | Sensitive Log & Error Leakage | `backend/src/utils/logRedactor.js`, `backend/src/middleware/errorHandler.js:20-186`, `sarvamAI.js`, `clerkWebhook.js`, `server.js`, `workers/*` | Raw Prisma `meta.cause`, validation `value`, stack traces, JWTs, or DB/API secrets could leak into logs or error responses. | **FIXED** | `backend/tests/securityPhase4.test.js`, `backend/tests/securityHardening.test.js` |
| **P1-07** | **Low** | Email Discoverability in Search | `backend/src/routes/user.js:734` | Authenticated user can query `GET /api/user/search?q=victim@edu` to test email registration even though `email` is omitted from results. | **OPEN** | Documented; retained for `backend/tests/userSearch.test.js:83` compatibility |
| **P2-07** | **Low** | Pagination DoS & Cursor Error | `backend/src/services/matchingEngine.js:8-19,55-64`, `backend/src/utils/pagination.js:3,11` | Unbounded `offset` and non-UUID cursor payloads could trigger large scans or Postgres `22P02` errors. | **FIXED** | `backend/tests/securityPhase2.test.js`, `backend/tests/securityHardening.test.js` |
| **P3-04** | **Low** | Client Link Safety & State Isolation | `frontend-react/src/pages/Chat.jsx`, `frontend-react/src/context/NotificationContext.jsx` | Missing `noopener,noreferrer` on calendar `window.open`; notification/thread state persisted across auth state transitions. | **FIXED** | `frontend-react/src/test/securityPhase3.test.jsx` |
| **INFO-01** | **Info** | Chat Encryption Architecture | `backend/src/routes/chat.js`, `backend/src/config/socket.js`, `backend/prisma/schema.prisma` | Chat uses TLS in transit + infra encryption at rest, **not** E2EE; plaintext messages pass through Redis/PostgreSQL. | **MITIGATED** | Audited UI/docs (zero false E2EE claims); trade-off documented |
| **INFO-02** | **Info** | Public Jitsi Governance Limits | `backend/src/services/calendarExport.js:88` | Public `meet.jit.si` does not enforce MindCraft Clerk JWTs or block participant-initiated recording in the Jitsi UI. | **OPEN** | Mitigated via 128-bit HMAC room tokens & accepted-participant gating |

---

### 3. Fixes Implemented Summary

- **Auth & Identity:** Removed `req.body.email` trust on onboarding/sync (`resolveVerifiedEmail` uses verified JWT claims or `clerkClient.users.getUser`), blocked account-takeover email collisions (`409`), required verified email flags in webhook sync, hardened `getBearerToken`, replaced substring route checks with `POST` pathname matching (`isOnboardingRoute`), added fail-closed `CLERK_SECRET_KEY` production checks, and disabled caching/resurrection of deactivated users.
- **Database, Prisma & Account Lifecycle:** Enforced `sslmode=require|verify-ca|verify-full` for `DATABASE_URL` and `rediss://` TLS (`rejectUnauthorized: true`) for Redis in production; added `DELETE /api/user/me` and `permanentlyDeleteUser()` transactional PII anonymization/cascade cleanup; audited all raw SQL (`Prisma.sql` parameterization + UUID cursor validation + `10000` max offset).
- **APIs, IDOR & Business Logic:** Redacted peer `email`, `latitude`, `longitude`, `recentTransactions`, and deleted author PII; bound `POST /api/session/book` `learner` strictly to `req.user` and checked active `ChatParticipant` membership; added atomic state guards on match accept/decline, session accept/reject/complete/cancel, self-chat blocking, and self-answer acceptance blocking (`403`).
- **Uploads, XSS & Calendar Export:** Restricted profile media URLs to `data:image/(png|jpeg|jpg|webp);base64,...` or public `https://` URLs (blocking SVG, `javascript:`, and private/metadata IPs); added magic-byte/signature checks and `path.basename` sanitization on `voiceSearch` uploads; escaped raw HTML before markdown formatting in `DoubtForum.jsx`; enforced strict domain/HTTPS/web URL helpers (`urlSafety.js`); escaped/stripped `\r\n` in `.ics` exports.
- **Socket.io Chat, Jitsi Calls & Voice Privacy:** Added `MAX_CHAT_MESSAGE_LENGTH = 4000`, token-bucket rate limits for `chat:message`/`chat:typing`/`chat:read`, and active-participant + author checks on socket & REST edit/delete; replaced predictable Jitsi room URLs with 128-bit HMAC-SHA256 room tokens restricted to accepted (`UPCOMING`/`ACCEPTED`) participants; stopped `MediaStream` tracks immediately on stop/unmount and zeroed voice buffers (`buffer.fill(0)`) in memory after Sarvam STT.
- **Headers, CSP, Rate Limiting & Log Redaction:** Added `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy` to `frontend-react/vercel.json`; configured Express `helmet`, `trust proxy = 1`, fail-closed production CORS, 3 MB body caps, dedicated auth/chat/booking/match limiters, `ws >= 8.23.0` override (`0` prod audit vulns), and `logRedactor.js` scrubbing across `errorHandler.js`, `sarvamAI.js`, `clerkWebhook.js`, `server.js`, and BullMQ workers.

---

### 4. Tests Performed & Verification Boundaries

- **Automated Verification Executed (Post-Final-Edit):**
  - **Backend (`cd backend && pnpm prisma validate && pnpm test`):** `prisma validate` passed; `jest --runInBand` passed **29/29 suites** and **211/211 tests** in `8.407 s` (including `securityJwtReal.test.js`, `securityPhase1.test.js`–`securityPhase4.test.js`, and `securityHardening.test.js`).
  - **Frontend (`cd frontend-react && pnpm lint && pnpm test && pnpm build`):** `eslint .` passed (`0` errors); `vitest run` passed **20/20 files** and **55/55 tests** in `13.41 s` (including `AuthLogoutCache.test.jsx`, `securityPhase2.test.jsx`, `securityPhase3.test.jsx`, and `SecurityHardening.test.jsx`); `vite build` succeeded in `1.54 s`.
  - **Production Dependency Audit (`pnpm audit --prod`):** `backend` (`0` vulnerabilities) and `frontend-react` (`0` vulnerabilities) as of Phase 4.

- **Could Not Be Verified Locally:**
  - **Live Penetration Testing & Dynamic Staging Scans:** No live DAST, load/fuzz testing, or authenticated browser pentest was run against deployed Render/Vercel endpoints.
  - **Clerk Production Instance Posture:** Live `pk_live_...`/`sk_live_...` key usage, MFA enforcement, password length/breached-password (HIBP) rules, session lifetimes, and live Svix webhook delivery in `dashboard.clerk.com`.
  - **Neon PostgreSQL Infrastructure:** Live `?sslmode=require`/`verify-full` enforcement, automated backups, Point-in-Time Recovery (PITR) window, KMS encryption, and network/IP restrictions in the Neon Console.
  - **Upstash Redis Infrastructure:** Live `rediss://` TLS enforcement, eviction policy (`noeviction` for BullMQ reliability), and ACL/token configuration in the Upstash Console.
  - **Render & Vercel Runtime Configuration:** Actual deployed environment variables (`NODE_ENV=production`, `MEET_ROOM_SECRET`, `CORS_ORIGIN`, `SOCKET_IO_CORS_ORIGIN`, `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_BASE_URL`) and live HTTP response headers served by Vercel/Render edges.
  - **Third-Party SaaS Controls:** Live Sarvam AI data-retention behavior and public `meet.jit.si` room behavior.

---

### 5. Remaining Risks & Architectural Trade-Offs

1. **Chat Is NOT End-to-End Encrypted (E2EE):** Messages are protected by HTTPS/WSS in transit and infrastructure encryption at rest (Neon/Upstash), but the backend, Redis queue, and PostgreSQL store plaintext chat text to support server-side pagination and moderation/history retrieval.
2. **Public Jitsi Meet (`meet.jit.si`) Limitations:** Although 128-bit HMAC room tokens prevent room guessing and links are withheld until acceptance, public `meet.jit.si` servers do not verify MindCraft Clerk JWTs and allow participants to trigger Jitsi client recording UI. Full enforcement requires self-hosted Jitsi (Prosody JWT auth + moderator controls) or LiveKit/Daily.
3. **Clerk Development vs. Production Keys:** Using `pk_test_`/`sk_test_` instances in any public environment exposes development-instance quotas, relaxed bot/attack protections, and test-domain caveats; live production keys are mandatory prior to public launch.
4. **Free-Tier Hosting Limits:** Render/Neon/Upstash/Vercel free tiers impose cold starts, connection-pool caps, bandwidth/memory ceilings, and limited backup/retention SLAs that can affect availability under traffic spikes or DoS bursts.
5. **Historical Git Commits & Residual `P1-07`:** Historical commits (`5dc0331`, `20bf3b1`, `6f23467`) previously contained `.env` / `google-services.json` files (already removed from `HEAD`); any secret from those commits remains at risk until rotated and scrubbed from git history. Additionally, `GET /api/user/search` retains partial email matching (`P1-07`) for backward compatibility.

---

### 6. Pre-Launch Operator Security Checklist

Complete every step below before opening MindCraft to public users:

1. **Git History & Secret Rotation (Immediate):**
   - [ ] Rotate **all** credentials that ever appeared in historical commits `5dc0331`, `20bf3b1`, or `6f23467` (Clerk keys, Firebase/Google OAuth client secrets, database/Redis credentials, Sarvam API key).
   - [ ] If the repository was pushed to any remote, scrub historical `.env` and `app/google-services.json` blobs using `git filter-repo` and force-push.
2. **Clerk Dashboard (`dashboard.clerk.com`):**
   - [ ] Switch from development (`pk_test_` / `sk_test_`) to a dedicated **Production Instance** (`pk_live_...` on Vercel `VITE_CLERK_PUBLISHABLE_KEY`, `sk_live_...` on Render `CLERK_SECRET_KEY`).
   - [ ] Under *User & Authentication → Attack Protection*, enable **Compromised Password Protection (HaveIBeenPwned)**, strong password policy, brute-force lockout, and MFA options (TOTP/passkeys).
   - [ ] Configure session lifetime/inactivity timeout and verify the production webhook endpoint (`POST /api/webhooks/clerk`) subscribes to `user.created`, `user.updated`, and `user.deleted` with `CLERK_WEBHOOK_SIGNING_SECRET` (`whsec_...`) matching Render.
3. **Neon PostgreSQL (`console.neon.tech`):**
   - [ ] Confirm `DATABASE_URL` on Render uses `?sslmode=require` (or `verify-full`).
   - [ ] Enable and verify automated **backups & Point-in-Time Recovery (PITR)** retention appropriate for production data loss tolerance.
   - [ ] Verify database role permissions and IP/project access controls.
4. **Upstash Redis (`console.upstash.com`):**
   - [ ] Confirm `REDIS_URL` on Render uses `rediss://` (TLS enabled; do **not** set `REDIS_ALLOW_INSECURE=true`).
   - [ ] Set Redis eviction policy to **`noeviction`** so BullMQ chat persistence and weekly audit jobs are never silently evicted under memory pressure.
5. **Render Backend (`dashboard.render.com`):**
   - [ ] Explicitly set `NODE_ENV=production` (enables TLS enforcement, fail-closed CORS, production error redaction, and `MEET_ROOM_SECRET` enforcement).
   - [ ] Set a strong, dedicated 32+ byte `MEET_ROOM_SECRET` (independent of `CLERK_SECRET_KEY`), `CORS_ORIGIN`, `SOCKET_IO_CORS_ORIGIN`, and `FRONTEND_URL` to exact production HTTPS origin(s) (never `*`).
   - [ ] Verify `SARVAM_API_KEY` and `https://` `SARVAM_STT_URL` / `SARVAM_CHAT_URL` are configured and scoped.
6. **Vercel Frontend (`vercel.com`):**
   - [ ] Set `VITE_CLERK_PUBLISHABLE_KEY=pk_live_...` and `VITE_API_BASE_URL=https://<your-render-domain>` (never `http://` or `localhost`).
   - [ ] After deployment, verify live HTTP response headers (`Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`, `Content-Security-Policy`) with `curl -I https://<your-vercel-domain>` and confirm Clerk login, Socket.io chat, voice search, and Jitsi links work without CSP violations in browser DevTools.
