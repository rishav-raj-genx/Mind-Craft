# Production Deployment Guide

This guide details the step-by-step production deployment for the Mindcraft full-stack application.

---

## Architecture Overview

```
                                      +------------------------+
                                      |   Clerk Auth Service   |
                                      +-----------+------------+
                                                  | Webhook (svix)
                                                  v
+------------------------+             +------------------------+             +----------------------+
|     Vercel Edge        |   HTTPS     |    Railway / Render    |   Prisma    |   PostgreSQL (Neon)  |
| Frontend (React + Vite)| ----------> |   Backend API Server   | ----------> |   (Users, Sessions,  |
|   + Socket.io client   | <---------+ |  (Express + Socket.io) |             |    Doubts, Badges)   |
+------------------------+  WebSocket  +-----------+------------+             +----------------------+
                                                  |
                                                  | Redis Adapter &
                                                  | BullMQ Queues
                                                  v
                                       +------------------------+
                                       |  Redis (Upstash / AWS) |
                                       +-----------+------------+
                                                  |
                                                  | Job Dispatch
                                                  v
                                       +------------------------+
                                       |   Background Workers   |
                                       |  - Chat Persistence    |
                                       |  - Weekly Warrior Cron |
                                       +------------------------+
```

---

## 1. Prerequisites & Services Checklist

Create accounts for the following services:
- **Clerk:** [clerk.com](https://clerk.com) (Authentication & User Identity)
- **Database:** [Neon](https://neon.tech) or [Supabase](https://supabase.com) (Serverless PostgreSQL)
- **Cache/Queue:** [Upstash](https://upstash.com) or [Railway](https://railway.app) (Managed Redis)
- **Backend Compute:** [Railway](https://railway.app) or [Render](https://render.com) (Web Service + Worker Services)
- **Frontend Hosting:** [Vercel](https://vercel.com) (Static / SPA Hosting)
- **AI Service:** [Google Gemini API](https://aistudio.google.com/apikey) (Free-tier Doubt Study Hints) + client-side TinyASR (Apache-2.0 WASM, zero server audio)

---

## 2. Database & Cache Setup

### A. PostgreSQL (Neon / Supabase)
1. Create a new PostgreSQL database named `mindcraft`.
2. Copy the pooled connection string (with `?sslmode=require&schema=public`).
3. Set this as `DATABASE_URL`.

### B. Redis (Upstash / Railway)
1. Create a Redis instance.
2. Copy the connection URI: `rediss://default:<password>@<host>:<port>` (or standard `redis://`).
3. Set this as `REDIS_URL`.

---

## 3. Backend Deployment (Railway / Render)

### A. Environment Variables

Configure the following environment variables in your backend service:

```env
NODE_ENV=production
PORT=3000

# Database
DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<dbname>?sslmode=require&schema=public

# Clerk Authentication
CLERK_SECRET_KEY=sk_live_...
CLERK_WEBHOOK_SIGNING_SECRET=whsec_...

# Redis & Real-Time Socket.io
REDIS_URL=rediss://default:<password>@<host>:<port>
SOCKET_IO_PATH=/socket.io
SOCKET_IO_CORS_ORIGIN=https://<your-frontend-domain>.vercel.app
CORS_ORIGIN=https://<your-frontend-domain>.vercel.app
FRONTEND_URL=https://<your-frontend-domain>.vercel.app

# BullMQ Configuration
CHAT_PERSISTENCE_CONCURRENCY=10
WEEKLY_AUDIT_CRON=0 0 * * 0
WEEKLY_AUDIT_TIMEZONE=Asia/Kolkata
WEEKLY_AUDIT_BATCH_SIZE=250

# Google Gemini AI (free-tier key from https://aistudio.google.com/apikey)
GEMINI_API_KEY=<your-gemini-api-key>
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_HINT_TIMEOUT_MS=10000
GEMINI_HINT_MAX_ATTEMPTS=3
GEMINI_HINT_FALLBACK=true
```

### B. Database Migration & Seeding on Deploy
Configure your build or release command:
```bash
pnpm prisma generate && pnpm prisma migrate deploy && pnpm prisma db seed
```

> **CRITICAL PRODUCTION DATABASE RULE:**
> Never use `prisma db push` in staging or production. `prisma db push` bypasses migration history tracking, will silently apply destructive schema changes or drop data columns without rollback capability, and leads to irrecoverable schema drift. Always deploy tracked migrations using `pnpm prisma migrate deploy` and seed with `pnpm prisma db seed`.

### C. Services Configuration

1. **Web Service (API & Socket.io Server):**
   - Root Directory: `backend`
   - Build Command: `pnpm install --frozen-lockfile && pnpm prisma generate`
   - Start Command: `pnpm start`
   - Healthcheck Path: `/health`

2. **Worker 1 (Chat Persistence Worker):**
   - Root Directory: `backend`
   - Start Command: `pnpm worker:chat`
   - Restart Policy: Always

3. **Worker 2 (Weekly Warrior Audit & Scheduler):**
   - Root Directory: `backend`
   - Start Command: `pnpm scheduler:weekly-audit`
   - Restart Policy: Always

### D. Neon Point-in-Time Recovery (PITR) & Disaster Recovery

Mindcraft uses Neon Serverless PostgreSQL with automated Continuous Write-Ahead Logging (WAL) and Point-in-Time Recovery (PITR).

#### 1. How PITR Works
- Neon continuously streams WAL records to secure object storage, enabling database restoration to any exact millisecond within your project's retention period (7–30 days).
- Restores are instant, non-destructive, and branch-based: they create a new timeline branch without touching or destroying the existing branch.

#### 2. Recovery Procedure During Schema Corruption or Accidental Data Loss
1. **Identify Corruption Point:**
   - Determine the exact timestamp (UTC) prior to the failure event.
2. **Create a PITR Branch via Neon Console / CLI:**
   - In [Neon Console](https://console.neon.tech), select your project (`mindcraft`) → **Branches** → **New Branch**.
   - Select **Time Travel (Point in time)** and enter the timestamp (e.g. `2026-11-25T12:00:00Z`).
   - Or use the Neon CLI:
     ```bash
     neon branches create --name recovery-branch --timestamp "2026-11-25T12:00:00Z"
     ```
3. **Validate Restored Integrity:**
   - Connect via `psql` to the restored branch URL and run sanity checks:
     ```bash
     psql "$RECOVERY_DATABASE_URL" -c "SELECT count(*) FROM \"User\";"
     ```
4. **Switch Traffic or Promote Branch:**
   - Update `DATABASE_URL` in Railway / Render environment variables to the recovered branch endpoint.
   - Alternatively, promote the recovery branch to primary in Neon settings.
   - Run verification tests and redeploy services.

#### 3. Scheduled Offsite Backup Dumps
For additional cold backup redundancy:
```bash
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-acl --file="mindcraft_backup_$(date +%Y%m%d_%H%M%S).dump"
```

---

## 4. Clerk Webhook Configuration

To synchronize Clerk user signups and profile updates to PostgreSQL:

1. Open your **Clerk Dashboard** → **Webhooks**.
2. Click **Add Endpoint**.
3. **Endpoint URL:** `https://<your-backend-domain>/api/clerk-webhook`
4. **Subscribe to Events:**
   - `user.created`
   - `user.updated`
   - `user.deleted`
5. Copy the **Signing Secret** (`whsec_...`) and save it as `CLERK_WEBHOOK_SIGNING_SECRET` in your backend environment variables.

---

## 5. Frontend Deployment (Vercel)

1. Connect your repository to **Vercel**.
2. Set the **Root Directory** to `frontend-react`.
3. Framework Preset: **Vite**.
4. Configure Build & Output settings:
   - **Build Command:** `pnpm build`
   - **Output Directory:** `dist`
   - **Install Command:** `pnpm install`
5. Set the Environment Variables:
   - `VITE_CLERK_PUBLISHABLE_KEY`: `pk_live_...`
   - `VITE_API_BASE_URL`: `https://<your-backend-domain>`
6. Deploy the project.
7. Configure Clerk Allowed Origins:
   - Go to Clerk Dashboard → Paths & Domains.
   - Add your Vercel production domain (`https://<project-name>.vercel.app`).
8. Verify `frontend-react/vercel.json` CSP includes `'wasm-unsafe-eval'` in `script-src`, `worker-src 'self' blob:`, `microphone=(self)` in `Permissions-Policy`, and `https://huggingface.co https://*.hf.co https://*.huggingface.co` in `connect-src`. Do **not** enable `Cross-Origin-Embedder-Policy: require-corp` (it breaks Clerk, Cloudflare Turnstile, Jitsi Meet, and external avatars; MindCraft ships single-threaded TinyASR WASM).

---

## 6. Post-Deployment Verification Checklist

- [ ] **Health Check:** `curl https://mind-craft-backend.onrender.com/health` returns `{"status":"ok","services":{"postgres":"connected","redis":"connected"}}`.
- [ ] **Legacy Route Retired & Text Intent Live:** `POST /api/voice-search` returns `404`; unauthenticated `POST /api/match/intent` returns `401`.
- [ ] **Auth Flow:** Visit frontend, register a new user with Clerk, confirm the user record is automatically created in PostgreSQL (`User` table).
- [ ] **Socket.io Handshake:** Open browser devtools Network tab, confirm WebSocket / Socket.io connects to `/socket.io/?EIO=4&transport=websocket` with HTTP 101 Switching Protocols.
- [ ] **Peer Matching:** Browse `/find-mate` and verify ranked match recommendations load from PostgreSQL via Prisma.
- [ ] **Real-Time Chat:** Exchange messages between two users; confirm messages appear instantly in chat and are persisted in PostgreSQL by the `chat-persistence` BullMQ worker.
- [ ] **AI Study Hints:** Post a doubt in the forum and verify bilingual hints are generated asynchronously by Gemini (`aiAssistProvider: "gemini"`).
- [ ] **On-Device Voice Input (CSP & Caching):** Click the mic button in FindMate and DoubtForum; verify the TinyASR model pack downloads once from Hugging Face (`https://huggingface.co` / `https://*.hf.co`) with zero CSP errors, caches in Cache Storage (`tinyasr-models-v1`), and never uploads audio to the backend.

