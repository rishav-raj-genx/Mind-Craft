const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const { Webhook } = require('svix');

const mockTokenClaimsMap = new Map();
const mockClerkGetUser = jest.fn();
const mockClerkDeleteUser = jest.fn().mockResolvedValue({ deleted: true });

jest.mock('@clerk/express', () => {
  const actualClerk = jest.requireActual('@clerk/express');
  return {
    ...actualClerk,
    verifyToken: jest.fn(async (token, opts) => {
      if (mockTokenClaimsMap.has(token)) {
        return mockTokenClaimsMap.get(token);
      }
      return actualClerk.verifyToken(token, opts);
    }),
    createClerkClient: jest.fn(() => ({
      users: {
        getUser: mockClerkGetUser,
        deleteUser: mockClerkDeleteUser,
      },
    })),
    clerkClient: {
      users: {
        getUser: mockClerkGetUser,
        deleteUser: mockClerkDeleteUser,
      },
    },
  };
});

const mockRedisStore = new Map();
const mockRedisClient = {
  status: 'ready',
  connect: jest.fn().mockResolvedValue(),
  get: jest.fn(async (key) => (mockRedisStore.has(key) ? mockRedisStore.get(key) : null)),
  set: jest.fn(async (key, val) => {
    mockRedisStore.set(key, val);
    return 'OK';
  }),
  del: jest.fn(async (...keys) => {
    let count = 0;
    for (const k of keys) {
      if (mockRedisStore.delete(k)) count += 1;
    }
    return count;
  }),
  scan: jest.fn(async () => ['0', []]),
};

jest.mock('../src/config/redis', () => {
  const actual = jest.requireActual('../src/config/redis');
  return {
    ...actual,
    getRedisClients: jest.fn(() => ({
      base: mockRedisClient,
      publisher: mockRedisClient,
      subscriber: mockRedisClient,
    })),
    closeRedis: jest.fn().mockResolvedValue(),
  };
});

jest.mock('../src/queues/chatPersistenceQueue', () => ({
  enqueueChatMessage: jest.fn().mockRejectedValue(new Error('Redis queue disabled in test')),
}));

jest.mock('../src/workers/chatPersistenceWorker', () => ({
  isChatPersistenceWorkerRunning: jest.fn(() => false),
}));

jest.mock('../src/services/aiHintService', () => ({
  generateStudyHint: jest.fn().mockResolvedValue({ hint: 'Study hint' }),
}));

jest.mock('../src/services/sarvamAI', () => ({
  transcribeAudio: jest.fn().mockResolvedValue({ transcript: 'algorithms tutoring' }),
  generateStudyHint: jest.fn().mockResolvedValue({ hint: 'Study hint' }),
  SUPPORTED_LANGUAGES: { 'en-IN': 'English (India)', 'hi-IN': 'Hindi' },
}));

jest.mock('../src/services/tokenEconomy', () => ({
  getBalance: jest.fn(async () => 0),
  getTransactionHistory: jest.fn(async () => []),
  awardSessionComplete: jest.fn().mockResolvedValue(),
  awardForumAnswer: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/badgeCalculator', () => ({
  evaluateAndPersistBadges: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/streakCalculator', () => ({
  calculateStreak: jest.fn().mockResolvedValue({ currentStreak: 1, longestStreak: 1 }),
  recordCheckIn: jest.fn().mockResolvedValue(),
  toDateString: jest.fn(() => '2026-12-03'),
}));

jest.mock('../src/services/chatService', () => ({
  broadcastToGlobal: jest.fn(),
}));

const dbState = {
  users: new Map(),
  threads: new Map(),
  participants: new Map(),
  messages: new Map(),
  sessions: new Map(),
  doubts: new Map(),
  doubtAnswers: new Map(),
  webhookEvents: new Map(),
  rawSqlCalls: [],
};

const participantKey = (threadId, userId) => `${threadId}::${userId}`;

function makeMockPrisma() {
  const api = {
    user: {
      findUnique: jest.fn(async ({ where = {} }) => {
        for (const u of dbState.users.values()) {
          if (where.id && u.id === where.id) return { ...u };
          if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
          if (where.email && u.email?.toLowerCase() === String(where.email).toLowerCase()) return { ...u };
        }
        return null;
      }),
      findFirst: jest.fn(async ({ where = {} }) => {
        for (const u of dbState.users.values()) {
          if (where.deletedAt === null && u.deletedAt !== null) continue;
          if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
          if (where.id && u.id === where.id) return { ...u };
          if (where.email) {
            const target = typeof where.email === 'string' ? where.email : where.email.equals;
            if (target && u.email?.toLowerCase() === target.toLowerCase()) return { ...u };
          }
          if (Array.isArray(where.OR)) {
            const matched = where.OR.some((cond) => {
              if (cond.deletedAt === null && u.deletedAt !== null) return false;
              if (cond.clerkUserId && u.clerkUserId === cond.clerkUserId) return true;
              if (cond.id && u.id === cond.id) return true;
              if (cond.email) {
                const t = typeof cond.email === 'string' ? cond.email : cond.email.equals;
                if (t && u.email?.toLowerCase() === t.toLowerCase()) return true;
              }
              return false;
            });
            if (matched) return { ...u };
          }
        }
        return null;
      }),
      findMany: jest.fn(async ({ where = {} }) => {
        const list = [];
        for (const u of dbState.users.values()) {
          if (where.deletedAt === null && u.deletedAt !== null) continue;
          if (where.id?.not && u.id === where.id.not) continue;
          list.push({ ...u });
        }
        return list;
      }),
      create: jest.fn(async ({ data }) => {
        const created = {
          id: data.id || `00000000-0000-4000-8000-${String(dbState.users.size + 1).padStart(12, '0')}`,
          mindTokens: 0,
          currentStreak: 0,
          longestStreak: 0,
          totalActiveDays: 0,
          totalSessions: 0,
          averageRating: 0,
          profileComplete: false,
          deletedAt: null,
          skills: [],
          college: null,
          department: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        dbState.users.set(created.id, created);
        return { ...created };
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = dbState.users.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const nextTotalSessions = data.totalSessions?.increment
          ? (existing.totalSessions || 0) + data.totalSessions.increment
          : (data.totalSessions !== undefined ? data.totalSessions : existing.totalSessions);
        const updated = {
          ...existing,
          ...data,
          totalSessions: nextTotalSessions,
          updatedAt: new Date(),
        };
        dbState.users.set(where.id, updated);
        return { ...updated };
      }),
    },
    college: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => ({ id: 'col-1', ...data })),
    },
    department: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => ({ id: 'dept-1', ...data })),
    },
    skill: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => ({ id: 'skill-1', ...data })),
    },
    userSkill: {
      deleteMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(async () => ({})),
    },
    activityDay: {
      findUnique: jest.fn(async () => null),
      upsert: jest.fn(async () => ({})),
    },
    chatThread: {
      findUnique: jest.fn(async ({ where }) => {
        const t = dbState.threads.get(where.id);
        if (!t) return null;
        const participants = Array.from(dbState.participants.values())
          .filter((p) => p.threadId === t.id)
          .map((p) => ({ ...p, user: dbState.users.get(p.userId) || null }));
        return { ...t, participants };
      }),
      findFirst: jest.fn(async () => null),
      updateMany: jest.fn(async () => ({ count: 1 })),
      update: jest.fn(async ({ where, data }) => {
        const t = dbState.threads.get(where.id) || { id: where.id };
        const updated = { ...t, ...data };
        dbState.threads.set(where.id, updated);
        return updated;
      }),
    },
    chatParticipant: {
      findUnique: jest.fn(async ({ where }) => {
        const key = participantKey(
          where.threadId_userId.threadId,
          where.threadId_userId.userId,
        );
        return dbState.participants.get(key) || null;
      }),
      findMany: jest.fn(async ({ where }) => (
        Array.from(dbState.participants.values()).filter((p) => (
          (!where.userId || p.userId === where.userId) &&
          (where.leftAt === null ? !p.leftAt : true)
        ))
      )),
      update: jest.fn(async () => ({})),
    },
    chatMessage: {
      findMany: jest.fn(async ({ where }) => (
        Array.from(dbState.messages.values())
          .filter((m) => m.threadId === where.threadId && !m.deletedAt)
          .map((m) => ({ ...m, sender: dbState.users.get(m.senderId) || {} }))
      )),
      findUnique: jest.fn(async ({ where }) => dbState.messages.get(where.id) || null),
      upsert: jest.fn(async ({ where, create }) => {
        const existing = Array.from(dbState.messages.values()).find(
          (m) => m.senderId === where.senderId_clientMessageId.senderId
            && m.clientMessageId === where.senderId_clientMessageId.clientMessageId,
        );
        if (existing) return existing;
        const msg = {
          id: create.id || `msg-${dbState.messages.size + 1}`,
          editedAt: null,
          deletedAt: null,
          createdAt: new Date(),
          ...create,
        };
        dbState.messages.set(msg.id, msg);
        return msg;
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = dbState.messages.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...existing, ...data };
        dbState.messages.set(where.id, updated);
        return updated;
      }),
    },
    tutoringSession: {
      findUnique: jest.fn(async ({ where }) => {
        const s = dbState.sessions.get(where.id);
        if (!s) return null;
        return {
          ...s,
          teacher: dbState.users.get(s.teacherId) || null,
          learner: dbState.users.get(s.learnerId) || null,
        };
      }),
      findMany: jest.fn(async ({ where = {} }) => (
        Array.from(dbState.sessions.values())
          .filter((s) => {
            if (Array.isArray(where.OR)) {
              const ok = where.OR.some((c) => (c.teacherId && s.teacherId === c.teacherId) || (c.learnerId && s.learnerId === c.learnerId));
              if (!ok) return false;
            }
            if (where.status && s.status !== where.status) return false;
            return true;
          })
          .map((s) => ({
            ...s,
            teacher: dbState.users.get(s.teacherId) || null,
            learner: dbState.users.get(s.learnerId) || null,
          }))
      )),
      updateMany: jest.fn(async ({ where, data }) => {
        const s = dbState.sessions.get(where.id);
        if (!s) return { count: 0 };
        if (where.status && typeof where.status === 'string' && s.status !== where.status) return { count: 0 };
        if (where.status?.notIn && where.status.notIn.includes(s.status)) return { count: 0 };
        dbState.sessions.set(where.id, { ...s, ...data });
        return { count: 1 };
      }),
      update: jest.fn(async ({ where, data }) => {
        const s = dbState.sessions.get(where.id);
        if (!s) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...s, ...data };
        dbState.sessions.set(where.id, updated);
        return updated;
      }),
    },
    doubt: {
      findUnique: jest.fn(async ({ where }) => {
        const d = dbState.doubts.get(where.id);
        if (!d) return null;
        return { ...d, author: dbState.users.get(d.authorId) || null };
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        const d = dbState.doubts.get(where.id);
        if (!d || (where.deletedAt === null && d.deletedAt !== null)) return { count: 0 };
        if (where.status?.not && d.status === where.status.not) return { count: 0 };
        dbState.doubts.set(where.id, { ...d, ...data });
        return { count: 1 };
      }),
      update: jest.fn(async ({ where, data }) => {
        const d = dbState.doubts.get(where.id);
        if (!d) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...d, ...data };
        dbState.doubts.set(where.id, updated);
        return updated;
      }),
    },
    doubtAnswer: {
      findFirst: jest.fn(async ({ where }) => {
        for (const a of dbState.doubtAnswers.values()) {
          if (where.id && a.id !== where.id) continue;
          if (where.doubtId && a.doubtId !== where.doubtId) continue;
          if (where.isAccepted !== undefined && Boolean(a.isAccepted) !== where.isAccepted) continue;
          if (where.deletedAt === null && a.deletedAt !== null) continue;
          return { ...a, author: dbState.users.get(a.authorId) || null };
        }
        return null;
      }),
      update: jest.fn(async ({ where, data }) => {
        const a = dbState.doubtAnswers.get(where.id);
        if (!a) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...a, ...data };
        dbState.doubtAnswers.set(where.id, updated);
        return updated;
      }),
    },
    tokenTransaction: {
      findFirst: jest.fn(async () => null),
    },
    clerkWebhookEvent: {
      findUnique: jest.fn(async ({ where }) => dbState.webhookEvents.get(where.clerkEventId) || null),
      upsert: jest.fn(async ({ where, create, update }) => {
        const existing = dbState.webhookEvents.get(where.clerkEventId);
        const val = existing ? { ...existing, ...update } : { ...create, processedAt: null };
        dbState.webhookEvents.set(where.clerkEventId, val);
        return val;
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = dbState.webhookEvents.get(where.clerkEventId) || {};
        const val = { ...existing, ...data };
        dbState.webhookEvents.set(where.clerkEventId, val);
        return val;
      }),
    },
    $queryRaw: jest.fn(async (sqlObj) => {
      dbState.rawSqlCalls.push(sqlObj);
      return [];
    }),
    $transaction: jest.fn(async (cbOrArray) => {
      if (Array.isArray(cbOrArray)) {
        return Promise.all(cbOrArray);
      }
      return cbOrArray(api);
    }),
  };
  return api;
}

const mockPrisma = makeMockPrisma();

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
  validateDatabaseTls: jest.fn(),
}));

let mockConnectionHandler = null;
const mockRoomEmissions = [];

jest.mock('socket.io', () => {
  class MockServer {
    constructor() {
      this.middlewares = [];
    }
    use(fn) {
      this.middlewares.push(fn);
    }
    on(event, handler) {
      if (event === 'connection') mockConnectionHandler = handler;
    }
    to(room) {
      return {
        emit: (event, payload) => {
          mockRoomEmissions.push({ room, event, payload });
        },
      };
    }
    close(cb) {
      if (cb) cb();
    }
  }
  return { Server: MockServer };
});

const { initSocketServer, closeSocketServer } = require('../src/config/socket');
const { findMatches } = require('../src/services/matchingEngine');
const { generateIcsCalendar, getSessionMeetLink } = require('../src/services/calendarExport');
const { globalErrorHandler, notFoundHandler, formatValidationErrors } = require('../src/middleware/errorHandler');
const clerkWebhookRoutes = require('../src/routes/clerkWebhook');
const userRoutes = require('../src/routes/user');
const matchRoutes = require('../src/routes/match');
const sessionRoutes = require('../src/routes/session');
const chatRoutes = require('../src/routes/chat');
const doubtRoutes = require('../src/routes/doubt');
const voiceSearchRoutes = require('../src/routes/voiceSearch');
const { body } = require('express-validator');

function createForgedRs256Jwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'forged-kid' })).toString('base64url');
  const bodyB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.randomBytes(32).toString('base64url');
  return `${header}.${bodyB64}.${sig}`;
}

function createMockSocket(id, user) {
  const handlers = new Map();
  const joinedRooms = new Set();
  const emitted = [];
  const socket = {
    id,
    user,
    userId: user.id,
    on: jest.fn((event, fn) => handlers.set(event, fn)),
    join: jest.fn(async (room) => { joinedRooms.add(room); }),
    leave: jest.fn((room) => { joinedRooms.delete(room); }),
    emit: jest.fn((event, data) => { emitted.push({ event, data }); }),
    to: jest.fn(() => ({ emit: jest.fn() })),
    handshake: { auth: {}, headers: {} },
    joinedRooms,
    emitted,
    async trigger(event, payload, ack) {
      const handler = handlers.get(event);
      if (!handler) throw new Error(`Missing socket handler: ${event}`);
      return handler(payload, ack);
    },
  };
  return socket;
}

describe('Phase 5 Security Hardening & Adversarial Regression Suite', () => {
  let app;
  const userAId = '11111111-1111-4111-8111-111111111111';
  const userBId = '22222222-2222-4222-8222-222222222222';
  const userCId = '33333333-3333-4333-8333-333333333333';
  const deactivatedId = '44444444-4444-4444-8444-444444444444';

  const tokenA = 'test-token-user-a';
  const tokenB = 'test-token-user-b';
  const tokenC = 'test-token-user-c';
  const tokenDeactivated = 'test-token-deactivated';
  const tokenNew = 'test-token-new-onboarding';

  const threadBCId = 'thread-b-c';
  const threadABId = 'thread-a-b';
  const sessionBCId = 'sess-b-c';
  const sessionABId = 'sess-a-b';
  const doubtBId = 'doubt-b-1';

  const originalEnv = process.env;

  beforeAll(() => {
    app = express();
    app.use('/api/webhooks/clerk', clerkWebhookRoutes);
    app.use(express.json({ limit: '3mb' }));
    app.use('/api/user', userRoutes);
    app.use('/api/match', matchRoutes);
    app.use('/api/session', sessionRoutes);
    app.use('/api/chat', chatRoutes);
    app.use('/api/doubt', doubtRoutes);
    app.use('/api/voice-search', voiceSearchRoutes);
    app.post(
      '/test-validation-error',
      [body('secretField').isEmail()],
      (req, res) => {
        const errors = formatValidationErrors(req);
        if (errors) return res.status(400).json(errors);
        return res.json({ ok: true });
      },
    );
    app.get('/test-boom', (_req, _res, next) => {
      const err = new Error('Fatal failure connecting to postgresql://admin:SuperSecretPass@db.neon.tech/prod with sk_live_secret_123');
      err.stack = 'Error: secret stack trace\n    at internalHandler (/app/secret.js:99:1)';
      next(err);
    });
    app.get('/test-prisma-missing', (_req, _res, next) => {
      next(Object.assign(new Error('Record missing'), { code: 'P2025', meta: { cause: 'sensitive_table_constraint' } }));
    });
    app.use(notFoundHandler);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.CLERK_WEBHOOK_SIGNING_SECRET = `whsec_${Buffer.from('phase5_svix_signing_secret_32byt').toString('base64')}`;

    jest.clearAllMocks();
    mockRedisStore.clear();
    mockTokenClaimsMap.clear();
    dbState.users.clear();
    dbState.threads.clear();
    dbState.participants.clear();
    dbState.messages.clear();
    dbState.sessions.clear();
    dbState.doubts.clear();
    dbState.doubtAnswers.clear();
    dbState.webhookEvents.clear();
    dbState.rawSqlCalls = [];

    const userA = {
      id: userAId,
      clerkUserId: 'clerk_user_a',
      email: 'alice@college.edu',
      name: 'Alice',
      photoUrl: 'https://cdn.example.com/alice.png',
      mindTokens: 25,
      currentStreak: 2,
      longestStreak: 3,
      totalSessions: 1,
      profileComplete: true,
      deletedAt: null,
      skills: [],
    };
    const userB = {
      id: userBId,
      clerkUserId: 'clerk_user_b',
      email: 'bob@college.edu',
      name: 'Bob',
      photoUrl: 'https://cdn.example.com/bob.png',
      mindTokens: 40,
      currentStreak: 4,
      longestStreak: 5,
      totalSessions: 2,
      profileComplete: true,
      deletedAt: null,
      skills: [],
    };
    const userC = {
      id: userCId,
      clerkUserId: 'clerk_user_c',
      email: 'charlie@college.edu',
      name: 'Charlie',
      photoUrl: 'https://cdn.example.com/charlie.png',
      mindTokens: 15,
      currentStreak: 1,
      longestStreak: 1,
      totalSessions: 0,
      profileComplete: true,
      deletedAt: null,
      skills: [],
    };
    const deactivatedUser = {
      id: deactivatedId,
      clerkUserId: 'clerk_deactivated',
      email: 'deleted_123@deleted.mindcraft.invalid',
      name: 'Deleted User',
      photoUrl: '',
      profileComplete: false,
      deletedAt: new Date('2026-12-01T00:00:00Z'),
      skills: [],
    };

    dbState.users.set(userAId, userA);
    dbState.users.set(userBId, userB);
    dbState.users.set(userCId, userC);
    dbState.users.set(deactivatedId, deactivatedUser);

    mockTokenClaimsMap.set(tokenA, { sub: userA.clerkUserId, email: userA.email });
    mockTokenClaimsMap.set(tokenB, { sub: userB.clerkUserId, email: userB.email });
    mockTokenClaimsMap.set(tokenC, { sub: userC.clerkUserId, email: userC.email });
    mockTokenClaimsMap.set(tokenDeactivated, { sub: deactivatedUser.clerkUserId });
    mockTokenClaimsMap.set(tokenNew, { sub: 'clerk_new_user_999', email: 'newstudent@college.edu' });

    // Private chat thread between User B and User C (User A is NOT a participant)
    dbState.threads.set(threadBCId, { id: threadBCId, lastMessage: 'Private BC', lastMessageAt: new Date() });
    dbState.participants.set(participantKey(threadBCId, userBId), { threadId: threadBCId, userId: userBId, leftAt: null });
    dbState.participants.set(participantKey(threadBCId, userCId), { threadId: threadBCId, userId: userCId, leftAt: null });

    // Chat thread between User A and User B, with a message authored by User B
    dbState.threads.set(threadABId, { id: threadABId, lastMessage: 'Hi Alice', lastMessageAt: new Date() });
    dbState.participants.set(participantKey(threadABId, userAId), { threadId: threadABId, userId: userAId, leftAt: null });
    dbState.participants.set(participantKey(threadABId, userBId), { threadId: threadABId, userId: userBId, leftAt: null });
    dbState.messages.set('msg-owned-by-b', {
      id: 'msg-owned-by-b',
      threadId: threadABId,
      senderId: userBId,
      text: 'Bob original message',
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(),
    });

    // Tutoring session strictly between User B (teacher) and User C (learner)
    dbState.sessions.set(sessionBCId, {
      id: sessionBCId,
      teacherId: userBId,
      learnerId: userCId,
      threadId: threadBCId,
      title: 'Linear Algebra',
      mode: 'ONLINE',
      status: 'PENDING',
      scheduledFor: new Date(Date.now() + 7200000),
      duration: 60,
    });

    // Tutoring session between User B (teacher) and User A (learner), currently UPCOMING
    dbState.sessions.set(sessionABId, {
      id: sessionABId,
      teacherId: userBId,
      learnerId: userAId,
      threadId: threadABId,
      title: 'Distributed Systems',
      mode: 'ONLINE',
      status: 'UPCOMING',
      scheduledFor: new Date(Date.now() + 7200000),
      duration: 60,
    });

    // Doubt authored by User B with self-answer and another answer
    dbState.doubts.set(doubtBId, {
      id: doubtBId,
      authorId: userBId,
      title: 'How does Raft consensus work?',
      content: 'Need intuition on leader election.',
      status: 'ACTIVE',
      deletedAt: null,
    });
    dbState.doubtAnswers.set('ans-self-by-b', {
      id: 'ans-self-by-b',
      doubtId: doubtBId,
      authorId: userBId,
      content: 'Self answer',
      isAccepted: false,
      deletedAt: null,
    });
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('1. Auth & Webhook Security', () => {
    it('rejects missing and forged RS256 Clerk JWTs with 401 on protected endpoints', async () => {
      const missingRes = await request(app).get('/api/user/search?q=alice');
      expect(missingRes.status).toBe(401);
      expect(missingRes.body.success).toBe(false);

      const forgedJwt = createForgedRs256Jwt({
        sub: 'clerk_user_a',
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      const forgedRes = await request(app)
        .get('/api/user/search?q=alice')
        .set('Authorization', `Bearer ${forgedJwt}`);
      expect(forgedRes.status).toBe(401);
      expect(forgedRes.body.success).toBe(false);
    });

    it('rejects missing, forged, and wrong-secret Svix webhook signatures with 400', async () => {
      const payload = JSON.stringify({
        type: 'user.created',
        data: { id: 'clerk_evil', email_addresses: [{ id: 'e1', email_address: 'evil@college.edu' }], primary_email_address_id: 'e1' },
      });

      const missingSigRes = await request(app)
        .post('/api/webhooks/clerk')
        .set('Content-Type', 'application/json')
        .send(payload);
      expect(missingSigRes.status).toBe(400);

      const wrongSecretWh = new Webhook(`whsec_${Buffer.from('wrong_secret_key_for_svix_test_99').toString('base64')}`);
      const now = new Date();
      const wrongSig = wrongSecretWh.sign('msg_wrong_secret', now, payload);

      const invalidSigRes = await request(app)
        .post('/api/webhooks/clerk')
        .set('Content-Type', 'application/json')
        .set('svix-id', 'msg_wrong_secret')
        .set('svix-timestamp', String(Math.floor(now.getTime() / 1000)))
        .set('svix-signature', wrongSig)
        .send(payload);
      expect([400, 401]).toContain(invalidSigRes.status);
    });

    it('blocks deactivated/deleted users from accessing protected routes and URL-substring bypasses', async () => {
      const searchRes = await request(app)
        .get('/api/user/search?q=alice')
        .set('Authorization', `Bearer ${tokenDeactivated}`);
      expect(searchRes.status).toBe(403);

      const bypassAttemptRes = await request(app)
        .get('/api/user/search?q=/register')
        .set('Authorization', `Bearer ${tokenDeactivated}`);
      expect(bypassAttemptRes.status).toBe(403);

      const chatRes = await request(app)
        .post('/api/chat/thread')
        .set('Authorization', `Bearer ${tokenDeactivated}`)
        .send({ partnerUid: 'clerk_user_b' });
      expect(chatRes.status).toBe(403);

      const sessionRes = await request(app)
        .get(`/api/session/user/${deactivatedId}`)
        .set('Authorization', `Bearer ${tokenDeactivated}`);
      expect(sessionRes.status).toBe(403);
    });
  });

  describe('2. IDOR & Broken Access Control', () => {
    it('rejects User A editing or deleting User B profile and skills with 403', async () => {
      const patchRes = await request(app)
        .patch(`/api/user/${userBId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'Hacked Bob' });
      expect(patchRes.status).toBe(403);

      const skillsRes = await request(app)
        .put(`/api/user/${userBId}/skills`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ teaches: ['Hacking'] });
      expect(skillsRes.status).toBe(403);

      const deleteRes = await request(app)
        .delete(`/api/user/${userBId}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(deleteRes.status).toBe(403);
    });

    it('rejects User A reading or posting in User B/C private chat thread', async () => {
      const historyRes = await request(app)
        .get(`/api/chat/${threadBCId}/history`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(historyRes.status).toBe(403);

      const detailRes = await request(app)
        .get(`/api/chat/${threadBCId}/detail`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect([403, 404]).toContain(detailRes.status);

      const sendRes = await request(app)
        .post(`/api/chat/${threadBCId}/send`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ text: 'Eavesdrop injection' });
      expect(sendRes.status).toBe(403);
    });

    it('rejects User A accepting, rejecting, completing, or cancelling User B/C session with 403', async () => {
      const acceptRes = await request(app)
        .patch(`/api/session/${sessionBCId}/accept`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(acceptRes.status).toBe(403);

      const cancelRes = await request(app)
        .post(`/api/session/${sessionBCId}/cancel`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(cancelRes.status).toBe(403);

      const rejectRes = await request(app)
        .patch(`/api/session/${sessionBCId}/reject`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(rejectRes.status).toBe(403);

      const completeRes = await request(app)
        .post(`/api/session/${sessionBCId}/complete`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(completeRes.status).toBe(403);
    });

    it('rejects User A editing/deleting User B doubt or chat message (403/404)', async () => {
      const editDoubtRes = await request(app)
        .patch(`/api/doubt/${doubtBId}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ title: 'Tampered Doubt' });
      expect([403, 404]).toContain(editDoubtRes.status);

      const deleteDoubtRes = await request(app)
        .delete(`/api/doubt/${doubtBId}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(deleteDoubtRes.status).toBe(403);

      const editMsgRes = await request(app)
        .patch(`/api/chat/${threadABId}/message/msg-owned-by-b`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ text: 'Tampered Chat Message' });
      expect(editMsgRes.status).toBe(403);

      const deleteMsgRes = await request(app)
        .delete(`/api/chat/${threadABId}/message/msg-owned-by-b`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(deleteMsgRes.status).toBe(403);
    });
  });

  describe('3. Mass Assignment & Business Logic Abuse', () => {
    it('ignores forged tokens, role, and streak fields in POST /api/user/register and PUT /api/user/profile', async () => {
      const regRes = await request(app)
        .post('/api/user/register')
        .set('Authorization', `Bearer ${tokenNew}`)
        .send({
          name: 'New Student',
          college: 'IIT Delhi',
          department: 'CS',
          tokens: 999999,
          mindTokens: 999999,
          role: 'admin',
          isAdmin: true,
          streak: 500,
          currentStreak: 500,
          longestStreak: 500,
          totalSessions: 999,
          averageRating: 5,
        });

      expect(regRes.status).toBe(200);
      expect(regRes.body.data.mind_tokens).toBe(0);
      expect(regRes.body.data.tokenBalance).toBe(0);
      expect(regRes.body.data.currentStreak).toBeLessThanOrEqual(1);
      expect(regRes.body.data.longestStreak).toBeLessThanOrEqual(1);
      expect(regRes.body.data.totalSessions).toBe(0);
      expect(regRes.body.data.role).toBeUndefined();

      const updateRes = await request(app)
        .put('/api/user/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          name: 'Alice Updated',
          tokens: 999999,
          mindTokens: 999999,
          role: 'admin',
          streak: 500,
          currentStreak: 500,
          longestStreak: 500,
        });

      expect(updateRes.status).toBe(200);
      const persistedAlice = dbState.users.get(userAId);
      expect(persistedAlice.mindTokens).toBe(25);
      expect(persistedAlice.currentStreak).toBe(2);
      expect(persistedAlice.longestStreak).toBe(3);
      expect(persistedAlice.role).toBeUndefined();
    });

    it('blocks self-verifying own doubt answer (403) and double-completing a session (409)', async () => {
      const selfAcceptRes = await request(app)
        .post(`/api/doubt/${doubtBId}/answer/ans-self-by-b/accept`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(selfAcceptRes.status).toBe(403);
      expect(dbState.doubtAnswers.get('ans-self-by-b').isAccepted).toBe(false);

      const firstComplete = await request(app)
        .patch(`/api/session/${sessionABId}/complete`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(firstComplete.status).toBe(200);
      expect(dbState.users.get(userAId).totalSessions).toBe(2);
      expect(dbState.users.get(userBId).totalSessions).toBe(3);

      const secondComplete = await request(app)
        .patch(`/api/session/${sessionABId}/complete`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(secondComplete.status).toBe(409);
      expect(dbState.users.get(userAId).totalSessions).toBe(2);
      expect(dbState.users.get(userBId).totalSessions).toBe(3);
    });
  });

  describe('4. Injection & Upload Abuse', () => {
    it('parameterizes SQL-like payloads in search/matching filters and safely ignores malicious cursors', async () => {
      const sqliPayload = "'; DROP TABLE \"User\"; --";

      const searchRes = await request(app)
        .get('/api/user/search')
        .query({ q: sqliPayload })
        .set('Authorization', `Bearer ${tokenA}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.success).toBe(true);

      const badCursor = Buffer.from(JSON.stringify({ id: "1' OR '1'='1", score: 99 })).toString('base64url');

      await findMatches('clerk_user_a', {
        skillFilter: sqliPayload,
        college: "MIT' OR 1=1--",
        department: "CS'; DELETE FROM \"User\";--",
        sortBy: 'name; DROP TABLE "User";--',
        cursor: badCursor,
      });

      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
      const sqlObj = dbState.rawSqlCalls[0];
      expect(sqlObj).toBeDefined();
      expect(Array.isArray(sqlObj.values)).toBe(true);
      expect(sqlObj.strings.join('?')).not.toContain('DROP TABLE');
      expect(sqlObj.strings.join('?')).not.toContain("1' OR '1'='1");
    });

    it('rejects javascript: URLs and image/svg+xml in avatar/banner fields with 400', async () => {
      const jsPhotoRes = await request(app)
        .put('/api/user/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ photoUrl: 'javascript:alert(document.domain)' });
      expect(jsPhotoRes.status).toBe(400);

      const jsAvatarAliasRes = await request(app)
        .put('/api/user/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ avatarUrl: 'javascript:alert(1)' });
      expect(jsAvatarAliasRes.status).toBe(400);

      const jsBannerRes = await request(app)
        .put('/api/user/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ bannerUrl: 'javascript:fetch("https://evil.example")' });
      expect(jsBannerRes.status).toBe(400);

      const svgBase64Res = await request(app)
        .put('/api/user/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ photoUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4=' });
      expect(svgBase64Res.status).toBe(400);

      const svgInlineRes = await request(app)
        .post('/api/user/register')
        .set('Authorization', `Bearer ${tokenNew}`)
        .send({
          name: 'SVG Attacker',
          photoUrl: 'data:image/svg+xml;utf8,<svg onload=alert(1)></svg>',
        });
      expect(svgInlineRes.status).toBe(400);
    });

    it('rejects oversized and non-audio voiceSearch uploads (413 / 415)', async () => {
      const nonAudioMimeRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('audio', Buffer.from('<svg onload=alert(1)></svg>'), {
          filename: 'payload.svg',
          contentType: 'image/svg+xml',
        });
      expect(nonAudioMimeRes.status).toBe(415);

      const spoofedMimeRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', `Bearer ${tokenA}`)
        .attach('audio', Buffer.from('\x89PNG\r\n\x1a\nfake-png-body'), {
          filename: 'spoof.webm',
          contentType: 'audio/webm',
        });
      expect(spoofedMimeRes.status).toBe(415);

      const oversizedRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Content-Type', 'multipart/form-data; boundary=----testbound')
        .set('Content-Length', String(11 * 1024 * 1024))
        .send('------testbound--');
      expect(oversizedRes.status).toBe(413);
    });

    it('strips/escapes CRLF injection payloads in .ics calendar export', async () => {
      dbState.sessions.set('sess-crlf', {
        id: 'sess-crlf',
        teacherId: userBId,
        learnerId: userAId,
        threadId: threadABId,
        title: 'Calculus\r\nATTENDEE:mailto:attacker@evil.com\nBEGIN:VALARM',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(Date.now() + 7200000),
        duration: 60,
      });

      const icsRes = await request(app)
        .get('/api/session/sess-crlf/ics')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(icsRes.status).toBe(200);
      expect(icsRes.text).not.toMatch(/\r?\nATTENDEE:/i);
      expect(icsRes.text).not.toMatch(/\r?\nBEGIN:VALARM/i);

      const directIcs = generateIcsCalendar({
        id: 'sess-crlf\r\nX-EVIL:1',
        skill: 'DSA\r\nSUMMARY:Injected',
        status: 'UPCOMING',
        mode: 'ONLINE',
      }, 'Bob\r\nATTENDEE:mailto:evil@evil.com');
      expect(directIcs).not.toMatch(/\r?\nX-EVIL:/i);
      expect(directIcs).not.toMatch(/\r?\nSUMMARY:Injected/i);
      expect(directIcs).not.toMatch(/\r?\nATTENDEE:/i);
    });
  });

  describe('5. Call & Chat Security', () => {
    it('generates high-entropy unguessable Jitsi room IDs and hides them from non-participants and pending sessions', async () => {
      const meetLink = getSessionMeetLink({
        id: sessionABId,
        teacherId: userBId,
        learnerId: userAId,
        mode: 'ONLINE',
        status: 'UPCOMING',
      });
      expect(meetLink).toMatch(/^https:\/\/meet\.jit\.si\/MindCraft-[a-f0-9]{32}$/);
      expect(meetLink).not.toContain(sessionABId);

      // Pending session hides meetLink from list and blocks calendar export
      const cSessionsRes = await request(app)
        .get(`/api/session/user/${userCId}`)
        .set('Authorization', `Bearer ${tokenC}`);
      expect(cSessionsRes.status).toBe(200);
      const pendingSess = cSessionsRes.body.data.find((s) => s.sessionId === sessionBCId);
      expect(pendingSess.meetLink).toBe('');

      // Non-participant User A cannot access User B/C session calendar or ICS even after acceptance
      dbState.sessions.get(sessionBCId).status = 'UPCOMING';
      const nonPartCalRes = await request(app)
        .get(`/api/session/${sessionBCId}/calendar`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(nonPartCalRes.status).toBe(403);

      const nonPartIcsRes = await request(app)
        .get(`/api/session/${sessionBCId}/ics`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(nonPartIcsRes.status).toBe(403);
    });

    it('rejects unauthorized Socket.io thread:join and chat:message by non-participants', async () => {
      mockConnectionHandler = null;
      mockRoomEmissions.length = 0;

      initSocketServer({});
      expect(typeof mockConnectionHandler).toBe('function');

      const attackerSocket = createMockSocket('sock-attacker-a', dbState.users.get(userAId));
      mockConnectionHandler(attackerSocket);

      const joinAck = jest.fn();
      await attackerSocket.trigger('thread:join', { threadId: threadBCId }, joinAck);
      expect(joinAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });
      expect(attackerSocket.joinedRooms.has(`thread:${threadBCId}`)).toBe(false);

      const msgAck = jest.fn();
      await attackerSocket.trigger('chat:message', { threadId: threadBCId, text: 'Unauthorized message' }, msgAck);
      expect(msgAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });
      expect(dbState.messages.size).toBe(1);

      await closeSocketServer();
    });
  });

  describe('6. Production Error & Log Scrubbing', () => {
    it('hides stack traces, Prisma meta.cause, validation values, and secrets in production', async () => {
      process.env.NODE_ENV = 'production';
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        const boomRes = await request(app)
          .get('/test-boom')
          .set('Authorization', 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.secretSig');
        expect(boomRes.status).toBe(500);
        expect(boomRes.body).toEqual({
          success: false,
          error: 'An internal server error occurred.',
        });
        expect(boomRes.body.stack).toBeUndefined();

        const serializedLogs = JSON.stringify(consoleErrorSpy.mock.calls);
        expect(serializedLogs).not.toContain('SuperSecretPass');
        expect(serializedLogs).not.toContain('sk_live_secret_123');

        const prismaRes = await request(app).get('/test-prisma-missing');
        expect(prismaRes.status).toBe(404);
        expect(prismaRes.body.error).toBe('Record not found.');
        expect(JSON.stringify(prismaRes.body)).not.toContain('sensitive_table_constraint');

        const valRes = await request(app)
          .post('/test-validation-error')
          .send({ secretField: 'sensitive-input-value' });
        expect(valRes.status).toBe(400);
        expect(valRes.body.details[0].value).toBeUndefined();
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });
});
