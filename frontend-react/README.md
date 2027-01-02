# MindCraft Frontend

This directory contains the MindCraft client surfaces:

- **Web / PWA app** (`frontend-react/`): React 19, Vite, Tailwind CSS, TanStack Query v5, Clerk auth, Socket.io, and on-device TinyASR (WebAssembly) speech recognition.
- **Expo mobile companion app** (`frontend-react/mobile/`): React Native / Expo Router TypeScript client.

Both clients communicate with the Express/Prisma backend API.

---

## Web / PWA App

### Stack

- React 19 + Vite 8
- Tailwind CSS
- Clerk Authentication (`@clerk/react`)
- TanStack Query v5 (server state)
- Axios API services
- Socket.io client (real-time chat, presence, live notifications)
- On-device speech-to-text via **TinyASR (Apache-2.0, single-threaded WASM SIMD128)** in a dedicated Web Worker with Web Speech API fallback
- `vite-plugin-pwa` (Workbox configured to exclude `**/*.wasm` and `**/*.tzf.gz`)
- `browser-image-compression` for Doubt Forum image uploads

### Local Setup

Use `pnpm` exclusively:

```bash
cd frontend-react
pnpm install
pnpm dev
```

Default local URL: `http://localhost:5173`

### Environment Variables

Create `frontend-react/.env.local` from `.env.example`:

```env
# Clerk publishable key (Clerk Dashboard -> API Keys)
VITE_CLERK_PUBLISHABLE_KEY=pk_test_replace_me

# Backend HTTP & Socket.io origin
VITE_API_BASE_URL=http://localhost:3000
```

> **Note:** On-device voice input requires **no API key**. The Gemini API key lives strictly on the backend (`GEMINI_API_KEY`) — never expose it in `VITE_*` variables.

### Key Features

- Clerk sign-in/sign-up with graceful setup screen when publishable key is unset.
- Home dashboard with recommended mates and trending doubt topics.
- **FindMate**: Peer matching graph, filters, pagination, and **on-device vernacular voice search** (`useVoiceInput` → editable transcript → `POST /api/match/intent`).
- **Real-time Chat**: Socket.io messaging, read receipts, typing indicators, presence, and tutoring session booking cards.
- **Doubt Forum**:
  - Async bilingual **Gemini AI Assist** study hints (`doubt:hint_ready` push updates).
  - **On-device voice dictation** (`Speak` button) supporting 13 Indian BCP-47 languages.
  - Compressed screenshot/image uploads (up to 4 WebP images) with full-screen slideshow viewer.
- Profile pages, ratings, streaks, consistency graph, badges, and Mind Tokens wallet.

### On-Device Voice Architecture (TinyASR WASM)

- `public/wasm/tinyasr.wasm`, `tinyasr-relaxed.wasm` (single-threaded SIMD128, Apache-2.0 — avoids COOP/COEP `require-corp` headers that break Clerk, Turnstile, Jitsi Meet, and avatars), and same-origin `pcm-worklet.js`.
- `src/config/voiceModels.js`: maps all 13 BCP-47 language codes to verified `TelegramMessenger/TinyASR` Hugging Face packs (`en`, `hi-mr-ur`, `bn`, `ta-te-kn-ml`, `gu-bn-pa-si-or-as`) plus `silero_vad.onnx.gz`.
- `src/workers/tinyAsrWorker.js`: lazy-downloads only the user's selected pack on first mic click, caches in Cache Storage (`tinyasr-models-v1`), decompresses via `DecompressionStream('gzip')`, and runs inference off the main thread.
- `src/hooks/useVoiceInput.js`: shared hook for `FindMate.jsx` and `DoubtForum.jsx` with automatic Web Speech API fallback, 60 s auto-stop, and guaranteed `MediaStream` track cleanup on stop/unmount.
- `vercel.json`: CSP allows `'wasm-unsafe-eval'` in `script-src`, `worker-src 'self' blob:`, `microphone=(self)`, and `https://huggingface.co https://*.hf.co https://*.huggingface.co` in `connect-src`.

### Quality Checks & Build

```bash
cd frontend-react
pnpm lint
pnpm test
pnpm build
pnpm preview
```

---

## Expo Mobile App (`frontend-react/mobile`)

### Stack

- Expo Router + TypeScript
- Axios + AsyncStorage
- `expo-image`, `expo-image-picker`, `expo-image-manipulator`

### Local Setup

```bash
cd frontend-react/mobile
pnpm install
EXPO_PUBLIC_API_BASE_URL=https://mind-craft-backend.onrender.com/api pnpm start
```

For Android emulators, use your machine IP or emulator host address rather than `localhost`.

### Checks

```bash
cd frontend-react/mobile
pnpm dlx tsc --noEmit
pnpm dlx expo export --platform android --output-dir /tmp/mindcraft-expo-check
```

### Server State Convention

API data is managed with TanStack Query. Resource methods in `src/services` remain HTTP-only, while hooks in `src/hooks` own query keys, caching, loading states, and mutation invalidation. React Context is reserved for Clerk auth, theme, notifications, and realtime client state.
