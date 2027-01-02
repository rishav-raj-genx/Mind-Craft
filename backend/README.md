# Mindcraft Backend

Production backend service for Mindcraft, built with Node.js 20+, Express, PostgreSQL (via Prisma ORM), Clerk authentication, Redis, BullMQ background queues, and Socket.io.

---

## Tech Stack & Architecture

- **Runtime:** Node.js 20+
- **HTTP Server:** Express 4.x
- **Authentication:** `@clerk/express` (JWT session verification and Svix-verified webhooks)
- **Database:** PostgreSQL accessed exclusively through Prisma ORM
- **Cache & Real-Time Adapter:** Redis 7+ via `ioredis` and `@socket.io/redis-adapter`
- **Background Queues:** BullMQ for worker scheduling and async persistence
- **AI Integrations:** Google Gemini API (`@google/genai`, `gemini-3.5-flash-lite` — async bilingual study hints with retry-only-on-429/5xx, `AbortController` timeout, `AQ.`/`AIza` log redaction, and deterministic fallback)
- **Voice Processing:** Zero server-side audio uploads. Speech-to-text runs entirely in the browser via TinyASR WASM; the backend exposes only text-based `POST /api/match/intent`.

---

## Prisma Schema Overview

The database layer is managed by Prisma (`prisma/schema.prisma`) with the following core models:

| Model | Purpose |
| --- | --- |
| `User` | User profile, Clerk ID mapping, college/department association, token balance |
| `College` / `Department` | Institutional taxonomy for campus-based peer matching |
| `Skill` / `UserSkill` | Skills indexed with `LEARNS` or `TEACHES` direction and proficiency |
| `MatchRequest` | Peer matchmaking state machine (`PENDING`, `ACCEPTED`, `REJECTED`) |
| `TutoringSession` | Scheduled sessions (`PENDING`, `CONFIRMED`, `COMPLETED`, `CANCELLED`) |
| `ChatThread` / `ChatParticipant` / `ChatMessage` | Multi-party and direct chat histories with read states |
| `Doubt` / `DoubtAnswer` / `DoubtVote` | Community forum questions, AI/peer answers, and upvotes |
| `ActivityDay` | Daily user engagement tracking for streaks |
| `TokenTransaction` | Idempotent ledger for Mind Tokens credited/debited |
| `Badge` / `UserBadge` | Earned achievements including Weekly Warrior and Streaks |
| `WeeklyAuditRun` | Audit execution history and idempotency keys |

---

## REST API Endpoints

### Authentication & Webhooks
- `GET /api/auth/me`: Fetch current authenticated user profile from Prisma.
- `GET /api/auth/check`: Verify active Clerk session.
- `POST /api/auth/logout`: Terminate session.
- `POST /api/clerk-webhook`: Svix-verified Clerk webhook syncing user creations, updates, and deletions to Prisma.

### Users & Profiles
- `GET /api/users`: Search and filter users by college, department, or skills.
- `GET /api/users/:uid`: Get detailed user profile with skills, ratings, and stats.
- `PUT /api/users/:uid`: Update user profile details.
- `PUT /api/users/:uid/skills`: Update user skills with `LEARNS` / `TEACHES` directions.

### Peer Matching & Text Intent
- `GET /api/match/:uid` (alias `/api/matches/:uid`): Query compatible peer matches scored by SQL algorithm (cached in Redis).
- `GET /api/match/recommendations`: Fetch top recommendations for the authenticated user.
- `POST /api/match/intent` (alias `/api/matches/intent`): Parse a client-transcribed voice query (`{ transcript }`) via `intentParser.js` and return ranked peer matches (JSON-only; zero audio upload).
- `POST /api/match/request`: Send a study match request to a peer.
- `POST /api/match/accept` / `POST /api/match/decline`: Accept or reject a match request.

### Tutoring Sessions
- `GET /api/sessions`: List user's tutoring sessions (filter by `status=upcoming`, `pending`, `past`).
- `POST /api/sessions`: Schedule a new tutoring session.
- `PUT /api/sessions/:id/accept`: Accept a pending session request (creates calendar event).
- `PUT /api/sessions/:id/reject`: Decline a session request.
- `PUT /api/sessions/:id/complete`: Complete a session and distribute Mind Tokens.
- `POST /api/sessions/:id/rate`: Submit a review and rating for a completed session.
- `POST /api/sessions/:id/export-calendar` returns `htmlLink` and `meetLink` for an accepted upcoming session. Supply `googleTokens.access_token` to create a Google Calendar event and an optional IANA `timeZone` such as `Europe/Paris` (default UTC). If the token is missing or the API call fails, the response contains a prefilled calendar link.

### Chat & Messaging
- `GET /api/chat/threads`: Get list of active chat threads for current user.
- `GET /api/chat/history/:threadId`: Get paginated message history.
- `GET /api/chat/threads/:threadId`: Get metadata and participants for a thread.
- `PUT /api/chat/:threadId/read`: Mark messages in thread as read.
- `PUT /api/chat/:threadId/messages/:messageId`: Edit an existing message.
- `DELETE /api/chat/:threadId/messages/:messageId`: Soft delete a message.

### Doubt Forum
- `GET /api/doubt` (alias `/api/doubts`): List forum questions (filter by `status`, `tag`, `q`, `onlyMine`, `sortBy`).
- `GET /api/doubt/trending`: Fetch top trending subject tags.
- `POST /api/doubt`: Create a new doubt with optional compressed WebP images (up to 4 via `multer` + `sharp`; triggers async Gemini AI study hint generation and Socket.io `doubt:hint_ready`).
- `GET /api/doubt/:id`: Get doubt details with answers and votes.
- `POST /api/doubt/:id/answer`: Post an answer to a doubt.
- `POST /api/doubt/:id/upvote` / `PATCH /api/doubt/:id/upvote`: Toggle an upvote atomically.
- `POST /api/doubt/:id/accept-answer`: Accept a peer's answer and award Mind Tokens.
- `DELETE /api/doubt/:id`: Soft-delete a doubt (author only).

### Gamification & Streaks
- `GET /api/gamification/streak/:uid`: Get current streak, highest streak, and freeze shields.
- `GET /api/gamification/badges/:uid`: Get all unlocked and available badges.
- `GET /api/gamification/tokens/:uid`: Get Mind Token balance and transaction ledger.
- `GET /api/gamification/leaderboard`: Get global and college leaderboards.

### Client-Side Voice Input Note
Audio is never uploaded to the backend. Legacy `/api/voice-search` has been removed (`HTTP 404`); `POST /api/match/intent` handles text intent extraction from client-transcribed strings.

---

## Real-Time Socket.io Events

The Socket.io gateway is mounted at `/socket.io` and authenticated via Clerk JWT tokens.

### Client-to-Server Events
- `thread:join`: Join a chat room (`{ threadId }`).
- `thread:leave`: Leave a chat room (`{ threadId }`).
- `chat:message`: Send a message (`{ threadId, text, clientMessageId }`).
- `chat:typing`: Broadcast typing status (`{ threadId, isTyping }`).
- `chat:read`: Broadcast read receipt (`{ threadId }`).

### Server-to-Client Events
- `chat:message`: Emitted to room members when a new message is accepted.
- `chat:typing`: Emitted when a peer starts or stops typing.
- `chat:read`: Emitted when a message is read by recipient.
- `presence:changed`: Live online/offline status updates.
- `global_notification`: Session booking, acceptance, or reminder notification.
- `global_new_message`: Incoming message notification when user is outside the chat room.
- `global_forum_doubt`: Live broadcast when a new question is posted to the forum.

---

## BullMQ Background Workers

### 1. Chat Persistence Worker (`worker:chat`)
- **Queue Name:** `chat-persistence`
- **Function:** Receives messages emitted via Socket.io and writes them reliably in batches to the `ChatMessage` table in PostgreSQL.
- **Run command:**
  ```bash
  pnpm worker:chat
  ```

### 2. Weekly Warrior Audit (`scheduler:weekly-audit`)
- **Queue Name:** `weekly-audit`
- **Schedule:** Every Sunday at midnight in the configured timezone (`WEEKLY_AUDIT_TIMEZONE=Asia/Kolkata`).
- **Function:** Queries `ActivityDay` records, computes active study days across the week, and awards the Weekly Warrior badge and 50 Mind Tokens idempotently.
- **Run command:**
  ```bash
  pnpm scheduler:weekly-audit
  ```

---

## Local Development & Testing

```bash
# Install dependencies
pnpm install

# Prisma setup (local dev; production uses `pnpm prisma migrate deploy`)
pnpm prisma generate
pnpm prisma db push

# Start development server
pnpm dev

# Run Jest tests
pnpm test
```
