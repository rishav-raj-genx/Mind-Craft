# MindCraft

[![CI Quality Gate](https://github.com/rishav-raj-genx/Mind-Craft/actions/workflows/ci.yml/badge.svg)](https://github.com/rishav-raj-genx/Mind-Craft/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live_Demo-Vercel-000000?logo=vercel)](https://mind-craft-ochre.vercel.app/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-10%2B-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)

MindCraft is a full-stack peer-learning and tutoring platform for college students. Students discover complementary study partners, schedule peer-tutoring sessions, chat in real time, search and dictate in Indian languages **entirely on-device via WebAssembly**, receive **bilingual AI study hints powered by Google Gemini**, and earn Mind Tokens and badges through learning streaks.

---

## Production Architecture

```text
                                      +-------------------------+
                                      |   Clerk Auth Service    |
                                      +------------+------------+
                                                   | Webhook (svix)
                                                   v
+-------------------------+   HTTPS   +-------------------------+   Prisma   +------------------------+
|  Frontend (Vercel PWA)  | --------> |  Backend API (Render)   | ---------> |  PostgreSQL (Neon)     |
|  - React 19 + Vite      |           |  - Node 20+ / Express   |            |  - Users & Profiles    |
|  - TanStack Query v5    | <-------- |  - Clerk Middleware     |            |  - Peer Matches        |
|  - Socket.io Client     | WebSocket |  - Socket.io Server     |            |  - Chat & Threads      |
|  - Tailwind CSS + PWA   |           +-----+-------------+-----+            |  - Doubts & Answers    |
|  - TinyASR WASM Worker  |                 |             |                  |  - Tokens & Streaks    |
|    (100% on-device STT; |                 |             | HTTPS            +------------------------+
|     no audio uploaded)  |                 |             v
+------------+------------+                 |   +-------------------------+
             | Lazy pack fetch              |   |  Google Gemini API      |
             | (cached in Cache Storage)    |   |  (gemini-3.5-flash-lite)|
             v                              |   |  Bilingual study hints  |
+-------------------------+                 |   +-------------------------+
|  Hugging Face CDN       |                 |
|  TelegramMessenger/     |                 v
|  TinyASR (Apache-2.0)   |     +-------------------------+     +------------------------+
+-------------------------+     |  Redis (Upstash)        | --> |  BullMQ Workers        |
                                |  - Socket.io Adapter    |     |  - Chat Persistence    |
                                |  - Match Query Cache    |     |  - Weekly Warrior      |
                                +-------------------------+     +------------------------+
```

---

## Production Tech Stack

| Domain | Technology | Purpose |
| --- | --- | --- |
| **Frontend Web** | React 19, Vite, Tailwind CSS | High-performance SPA with Progressive Web App (PWA) support |
| **Data Fetching** | TanStack Query v5 | Cache management, optimistic UI updates, background synchronization |
| **Authentication** | Clerk (`@clerk/react`, `@clerk/express`) | JWT verification, session management, Svix-verified webhooks |
| **Backend API** | Node.js 20+, Express 4 | RESTful API endpoints and WebSocket lifecycle coordination |
| **ORM & Database** | Prisma ORM 6, PostgreSQL (Neon) | Strongly typed relational schema, indexed joins, atomic transactions |
| **Real-Time WebSockets** | Socket.io, `@socket.io/redis-adapter` | Scalable multi-room chat, typing indicators, live presence, notifications |
| **Background Queues** | BullMQ, Redis 7+ (Upstash) | Asynchronous message persistence, weekly streak audits, badge awarding |
| **AI Study Hints** | Google Gemini API (`@google/genai`, `gemini-3.5-flash-lite`) | Async bilingual (English + Hindi) conceptual hints with retry-only-on-429/5xx, `AbortController` timeout, and deterministic fallback |
| **On-Device Voice (STT)** | TinyASR (Apache-2.0, WebAssembly SIMD128) | Dedicated Web Worker speech-to-text across 13 Indian BCP-47 languages with lazy-loaded Hugging Face model packs cached in Cache Storage and Web Speech API fallback (zero audio leaves the browser) |

---

## Feature Breakdown

1. **Authentication & Identity Management:**
   - Clerk authentication on the frontend (`@clerk/react`) with dedicated sign-in/sign-up flows and a non-blocking setup screen when keys are unset.
   - Backend `@clerk/express` middleware protecting all private endpoints and Svix-verified Clerk webhooks syncing profiles to PostgreSQL.

2. **SQL Peer Matching Engine & Vernacular Intent Search:**
   - Weighted multi-factor compatibility algorithm via indexed PostgreSQL queries over `UserSkill` (`LEARNS` vs `TEACHES`), Redis-cached with graceful DB fallback.
   - Text-only `POST /api/match/intent` parses client-transcribed English/Hindi/Hinglish queries (`intentParser.js` + Levenshtein fuzzy match) and returns ranked matches without uploading audio.

3. **Real-Time Chat & Direct Messaging:**
   - Instant messaging over Socket.io with room subscriptions (`thread:join`, `thread:leave`), read receipts, typing indicators, presence, and edit/delete support.
   - BullMQ asynchronous worker (`worker:chat`) persisting chat messages reliably to PostgreSQL.

4. **Peer Tutoring Sessions & Scheduling:**
   - Book, accept, reject, complete, and rate peer tutoring sessions with real-time Socket.io alerts.
   - Calendar export (`.ics` with CRLF injection protection) and Google Meet link generation.

5. **Gamification & Token Economy:**
   - Mind Tokens awarded idempotently for completed sessions, accepted forum answers, and streak milestones.
   - Automated Daily Streak tracking with freeze shields and Weekly Warrior BullMQ audits.

6. **Doubt Forum, Gemini AI Assist & On-Device Voice Dictation:**
   - Community Q&A forum with compressed multi-image uploads (up to 4 WebP images via `sharp` + `multer`), upvotes, accepted solutions, and tag/text search.
   - Asynchronous bilingual study hints generated via Google Gemini (`gemini-3.5-flash-lite`) with `doubt:hint_ready` Socket.io push updates and deterministic fallback hints when rate-limited or unconfigured.
   - Privacy-first voice dictation (`Speak`) and FindMate voice search powered by single-threaded **TinyASR WASM SIMD128** in a dedicated Web Worker:
     - Downloads only the selected language pack (+ `silero_vad.onnx.gz`) on first mic click (~32–39 MiB total), cached in Cache Storage (`tinyasr-models-v1`) and excluded from Workbox precaching.
     - Falls back automatically to the browser Web Speech API (`SpeechRecognition`) if WASM/SIMD/`DecompressionStream` or model download fails.
     - Transcripts remain editable before submission, and all `MediaStream` tracks stop immediately on stop, 60 s auto-stop, or unmount.

### Supported On-Device Voice Languages

| Language Pack (`.tzf.gz`) | MindCraft BCP-47 Codes |
| --- | --- |
| `en.tzf.gz` | `en-IN` |
| `hi-mr-ur.tzf.gz` | `hi-IN`, `mr-IN`, `ur-IN` |
| `bn.tzf.gz` | `bn-IN` |
| `ta-te-kn-ml.tzf.gz` | `ta-IN`, `te-IN`, `kn-IN`, `ml-IN` |
| `gu-bn-pa-si-or-as.tzf.gz` | `gu-IN`, `pa-IN`, `or-IN`, `as-IN` |

---

## Repository Structure

```text
├── backend/                          # Express REST API, Prisma schema, BullMQ workers, Jest tests
│   ├── prisma/                       # schema.prisma, migrations, seed.js
│   ├── src/
│   │   ├── config/                   # Prisma, Redis, Socket.io
│   │   ├── middleware/               # Clerk auth, Socket.io auth, error handler
│   │   ├── routes/                   # Auth, User, Match (+ /intent), Chat, Session, Doubt, Gamification
│   │   ├── services/                 # Matching, Chat, SessionRouter, Tokens, Badges, aiHintService (Gemini), intentParser
│   │   ├── utils/                    # logRedactor (Clerk/Gemini/DB), resilientRequest, pagination, constants
│   │   └── workers/                  # Chat persistence & Weekly Warrior audit workers
│   └── tests/                        # Jest / Supertest suite
├── frontend-react/                   # React 19 + Vite PWA + Expo mobile companion
│   ├── public/wasm/                  # Vendored Apache-2.0 tinyasr{,-relaxed}.wasm, pcm-worklet.js, NOTICE.txt
│   ├── src/
│   │   ├── components/               # Reusable UI components & ErrorBoundary
│   │   ├── config/                   # Axios client, Clerk theme, QueryClient, voiceModels.js
│   │   ├── context/                  # AuthContext, NotificationContext, AppContext
│   │   ├── hooks/                    # TanStack Query hooks + shared useVoiceInput.js
│   │   ├── pages/                    # Home, FindMate, Chat, DoubtForum, Sessions, Profile, Leaderboard
│   │   ├── services/                 # HTTP-only Axios service modules
│   │   ├── workers/                  # tinyAsrWorker.js (lazy download, Cache Storage, WASM inference)
│   │   └── test/                     # Vitest test suite
│   ├── mobile/                       # Expo / React Native companion app
│   ├── vercel.json                   # Security headers & CSP ('wasm-unsafe-eval', Hugging Face CDN)
│   └── vite.config.js                # Vite + PWA Workbox config (excludes *.wasm / *.tzf.gz)
├── LOCAL_DEVELOPMENT.md              # Step-by-step local setup guide
├── DEPLOYMENT.md                     # Production deployment guide (Vercel, Render, Neon, Upstash)
├── CONTRIBUTING.md                   # Contribution guidelines & branch conventions
├── SECURITY.md                       # Private vulnerability reporting policy
└── README.md                         # Root project documentation
```

---

## Quick Start

Use `pnpm` exclusively across the workspace (see [LOCAL_DEVELOPMENT.md](./LOCAL_DEVELOPMENT.md) for full details):

```bash
# 1. Backend API
cd backend
cp .env.example .env      # fill DATABASE_URL, CLERK_*, REDIS_URL, optional GEMINI_API_KEY
pnpm install
pnpm prisma generate
pnpm prisma db push       # local dev only; production uses `pnpm prisma migrate deploy`
pnpm dev

# 2. Background workers (optional single-dyno dev falls back to in-process chat worker)
cd backend && pnpm worker:chat
cd backend && pnpm scheduler:weekly-audit

# 3. Frontend Web PWA
cd frontend-react
cp .env.example .env.local # fill VITE_CLERK_PUBLISHABLE_KEY and VITE_API_BASE_URL
pnpm install
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173).

> **Zero-config voice & offline AI hints:** On-device voice input requires **no API key**. `GEMINI_API_KEY` (free tier from [Google AI Studio](https://aistudio.google.com/apikey)) is optional locally — deterministic bilingual fallback hints run automatically when unset.

---

## Testing & Quality Assurance

```bash
# Backend schema validation & Jest/Supertest suite
cd backend && pnpm prisma validate && pnpm test

# Frontend ESLint (0 errors required), Vitest suite & Vite PWA production build
cd ../frontend-react && pnpm lint && pnpm test && pnpm build
```

---

## Documentation

- [Local Development Guide](./LOCAL_DEVELOPMENT.md)
- [Production Deployment Guide](./DEPLOYMENT.md)
- [Backend Architecture & API Reference](./backend/README.md)
- [Frontend Web & Mobile Guide](./frontend-react/README.md)
- [Contributing Guidelines](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)

---

## Acknowledgements & Licenses

- MindCraft source code is licensed under the [MIT License](./LICENSE).
- Vendored WebAssembly binaries and lazy-loaded speech models come from [TinyASR](https://github.com/dkaraush/tinyasr) / [`TelegramMessenger/TinyASR`](https://huggingface.co/TelegramMessenger/TinyASR) under the **Apache License 2.0** (see [`frontend-react/public/wasm/NOTICE.txt`](./frontend-react/public/wasm/NOTICE.txt)).
