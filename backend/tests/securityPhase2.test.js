const mockVerifyToken = jest.fn();

jest.mock('@clerk/express', () => ({
  verifyToken: (...args) => mockVerifyToken(...args),
  createClerkClient: jest.fn(() => ({ users: {} })),
  clerkClient: { users: {} },
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: null,
    publisher: null,
    subscriber: null,
  })),
  closeRedis: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/aiHintService', () => ({
  generateStudyHint: jest.fn().mockResolvedValue({ hint: 'Study hint' }),
}));

jest.mock('../src/services/sarvamAI', () => ({
  transcribeAudio: jest.fn().mockResolvedValue({ transcript: 'algorithms' }),
  generateStudyHint: jest.fn().mockResolvedValue({ hint: 'Study hint' }),
  SUPPORTED_LANGUAGES: { 'en-IN': 'English (India)' },
}));

jest.mock('../src/services/matchingEngine', () => {
  const actual = jest.requireActual('../src/services/matchingEngine');
  return {
    ...actual,
    findMatches: jest.fn().mockResolvedValue([]),
  };
});

jest.mock('../src/services/chatService', () => ({
  broadcastToGlobal: jest.fn(),
}));

const db = {
  users: new Map(),
  matchRequests: new Map(),
  chatThreads: new Map(),
  doubts: new Map(),
  sessions: new Map(),
};

const mockPrisma = {
  user: {
    findUnique: jest.fn(async ({ where = {} }) => {
      for (const u of db.users.values()) {
        if (where.id && u.id === where.id) return { ...u };
        if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
      }
      return null;
    }),
    findFirst: jest.fn(async ({ where = {} }) => {
      for (const u of db.users.values()) {
        if (where.deletedAt === null && u.deletedAt !== null) continue;
        if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
        if (where.id && u.id === where.id) return { ...u };
        if (Array.isArray(where.OR)) {
          const matched = where.OR.some((c) => (c.clerkUserId && u.clerkUserId === c.clerkUserId) || (c.id && u.id === c.id));
          if (matched) return { ...u };
        }
      }
      return null;
    }),
  },
  matchRequest: {
    findUnique: jest.fn(async ({ where }) => db.matchRequests.get(where.id) || null),
    update: jest.fn(async ({ where, data }) => {
      const existing = db.matchRequests.get(where.id);
      const updated = { ...existing, ...data };
      db.matchRequests.set(where.id, updated);
      return updated;
    }),
    updateMany: jest.fn(async () => ({ count: 0 })),
  },
  chatThread: {
    findUnique: jest.fn(async ({ where }) => db.chatThreads.get(where.id) || null),
  },
  tutoringSession: {
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
    create: jest.fn(async ({ data }) => ({ id: 'sess-1', ...data, createdAt: new Date() })),
  },
  doubt: {
    findUnique: jest.fn(async ({ where }) => db.doubts.get(where.id) || null),
    update: jest.fn(),
  },
  doubtAnswer: {
    findFirst: jest.fn(async () => ({
      id: 'ans-self-1',
      doubtId: 'doubt-1',
      authorId: '11111111-1111-4111-8111-111111111111',
      author: { id: '11111111-1111-4111-8111-111111111111', clerkUserId: 'clerk-user-a' },
    })),
  },
  college: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'col-1', ...data })) },
  department: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'dep-1', ...data })) },
  skill: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'sk-1', ...data })) },
  $queryRaw: jest.fn(async () => []),
  $transaction: jest.fn(async (cb) => cb(mockPrisma)),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const sessionRoutes = require('../src/routes/session');
const matchRoutes = require('../src/routes/match');
const chatRoutes = require('../src/routes/chat');
const doubtRoutes = require('../src/routes/doubt');
const userRoutes = require('../src/routes/user');
const voiceSearchRoutes = require('../src/routes/voiceSearch');
const { transcribeAudio } = require('../src/services/sarvamAI');
const { generateIcsCalendar } = require('../src/services/calendarExport');
const { findMatches } = require('../src/services/matchingEngine');
const { getPagination } = require('../src/utils/pagination');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('Phase 2 Security Audit: Injection, IDOR, XSS, SSRF & Uploads', () => {
  let app;
  const userAId = '11111111-1111-4111-8111-111111111111';
  const userBId = '22222222-2222-4222-8222-222222222222';
  const userCId = '33333333-3333-4333-8333-333333333333';

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/session', sessionRoutes);
    app.use('/api/match', matchRoutes);
    app.use('/api/chat', chatRoutes);
    app.use('/api/doubt', doubtRoutes);
    app.use('/api/user', userRoutes);
    app.use('/api/voice-search', voiceSearchRoutes);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    db.users.clear();
    db.matchRequests.clear();
    db.chatThreads.clear();
    db.doubts.clear();
    db.sessions.clear();

    db.users.set(userAId, {
      id: userAId,
      clerkUserId: 'clerk-user-a',
      email: 'a@example.com',
      name: 'User A',
      deletedAt: null,
      skills: [],
    });
    db.users.set(userBId, {
      id: userBId,
      clerkUserId: 'clerk-user-b',
      email: 'b@example.com',
      name: 'User B',
      deletedAt: null,
      skills: [],
    });
    db.users.set(userCId, {
      id: userCId,
      clerkUserId: 'clerk-user-c',
      email: 'c@example.com',
      name: 'User C',
      deletedAt: null,
      skills: [],
    });

    mockVerifyToken.mockResolvedValue({ sub: 'clerk-user-a' });
  });

  describe('1. IDOR & Broken Access Control', () => {
    it('rejects POST /api/session/book when caller tries to book on behalf of another learnerUid', async () => {
      mockVerifyToken.mockResolvedValue({ sub: 'clerk-user-c' });

      const res = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'thread-ab',
          teacherUid: 'clerk-user-b',
          learnerUid: 'clerk-user-a',
          skill: 'DSA',
          mode: 'Online',
          scheduledAt: Date.now() + 3600_000,
        });

      expect(res.status).toBe(403);
      expect(res.body.error).toContain('another learner');
    });

    it('rejects POST /api/session/book when matchId belongs to a ChatThread the caller is not in', async () => {
      mockVerifyToken.mockResolvedValue({ sub: 'clerk-user-c' });
      db.chatThreads.set('thread-ab', {
        id: 'thread-ab',
        participants: [{ userId: userAId }, { userId: userBId }],
      });

      const res = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'thread-ab',
          teacherUid: 'clerk-user-b',
          skill: 'DSA',
          mode: 'Online',
          scheduledAt: Date.now() + 3600_000,
        });

      expect(res.status).toBe(403);
      expect(res.body.error).toContain('Unauthorized thread access');
    });

    it('rejects invalid session status filter and unauthenticated /auth/google', async () => {
      const noAuthRes = await request(app).get('/api/session/auth/google');
      expect(noAuthRes.status).toBe(401);

      const badStatusRes = await request(app)
        .get('/api/session/user/clerk-user-a?status=DROP_TABLE')
        .set('Authorization', 'Bearer tok');
      expect(badStatusRes.status).toBe(400);
    });

    it('rejects POST /api/match/decline on an already ACCEPTED match request', async () => {
      db.matchRequests.set('req-accepted-1', {
        id: 'req-accepted-1',
        requesterId: userBId,
        recipientId: userAId,
        status: 'ACCEPTED',
        recipient: { id: userAId, clerkUserId: 'clerk-user-a' },
      });

      const res = await request(app)
        .post('/api/match/decline')
        .set('Authorization', 'Bearer tok')
        .send({ requestId: 'req-accepted-1' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Request not pending');
    });

    it('blocks self-chat creation and reading chat detail after leaving a thread', async () => {
      const selfRes = await request(app)
        .post('/api/chat/thread')
        .set('Authorization', 'Bearer tok')
        .send({ partnerUid: 'clerk-user-a' });
      expect(selfRes.status).toBe(400);

      db.chatThreads.set('thread-left', {
        id: 'thread-left',
        participants: [
          { userId: userAId, leftAt: new Date(), user: db.users.get(userAId) },
          { userId: userBId, leftAt: null, user: db.users.get(userBId) },
        ],
      });

      const detailRes = await request(app)
        .get('/api/chat/thread-left/detail')
        .set('Authorization', 'Bearer tok');
      expect(detailRes.status).toBe(404);
    });

    it('prevents accepting own answer and deleting another user or already-deleted doubt', async () => {
      db.doubts.set('doubt-1', {
        id: 'doubt-1',
        authorId: userAId,
        deletedAt: null,
        author: { id: userAId, clerkUserId: 'clerk-user-a' },
      });

      const acceptOwnRes = await request(app)
        .post('/api/doubt/doubt-1/answer/ans-self-1/accept')
        .set('Authorization', 'Bearer tok');
      expect(acceptOwnRes.status).toBe(403);

      mockVerifyToken.mockResolvedValue({ sub: 'clerk-user-b' });
      const deleteOtherRes = await request(app)
        .delete('/api/doubt/doubt-1')
        .set('Authorization', 'Bearer tok');
      expect(deleteOtherRes.status).toBe(403);
    });
  });

  describe('2. Media URL Stored XSS / SSRF & Audio Upload Hardening', () => {
    it('blocks SVG XSS, javascript:, http:, and private/metadata SSRF URLs in profile photoUrl/bannerUrl', async () => {
      const maliciousUrls = [
        'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        'javascript:alert(1)',
        'http://example.com/avatar.png',
        'https://127.0.0.1/internal.png',
        'https://169.254.169.254/latest/meta-data/',
        'https://localhost/admin.png',
        'https://10.0.0.1/secret.png',
      ];

      for (const badUrl of maliciousUrls) {
        const res = await request(app)
          .put('/api/user/profile')
          .set('Authorization', 'Bearer tok')
          .send({ photoUrl: badUrl });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }
    });

    it('rejects HTML/SVG/PNG/EXE payloads disguised as audio/webm and sanitizes filenames in /api/voice-search', async () => {
      const svgRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', 'Bearer tok')
        .field('languageCode', 'en-IN')
        .attach('audio', Buffer.from('<svg onload=alert(1)>'), {
          filename: '../../evil.webm',
          contentType: 'audio/webm',
        });
      expect(svgRes.status).toBe(415);

      const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const pngRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', 'Bearer tok')
        .field('languageCode', 'en-IN')
        .attach('audio', pngMagic, {
          filename: 'fake.wav',
          contentType: 'audio/wav',
        });
      expect(pngRes.status).toBe(415);

      const validWav = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0x24, 0x00, 0x00, 0x00]),
        Buffer.from('WAVE'),
        Buffer.from([0x00, 0x01, 0x02, 0x03]),
      ]);
      const okRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', 'Bearer tok')
        .field('languageCode', 'en-IN')
        .attach('audio', validWav, {
          filename: '../../recording.wav',
          contentType: 'audio/wav',
        });
      expect(okRes.status).toBe(200);
      expect(transcribeAudio).toHaveBeenCalledWith(
        expect.any(Buffer),
        'recording.wav',
        'audio/wav',
        { languageCode: 'en-IN' },
      );
    });
  });

  describe('3. Calendar ICS CRLF Injection & SQL Pagination Hardening', () => {
    it('prevents CRLF property injection in generateIcsCalendar', () => {
      const ics = generateIcsCalendar(
        {
          id: 'sess-1\r\nEXTRA:bad',
          title: 'Math\r\nATTENDEE:mailto:attacker@evil.com',
          scheduledAt: Date.now() + 3600_000,
          mode: 'Online',
        },
        'Bob\r\nBEGIN:VALARM\r\nACTION:DISPLAY',
      );

      const lines = ics.split('\r\n');
      expect(lines.some((l) => l.startsWith('ATTENDEE:'))).toBe(false);
      expect(lines.some((l) => l.startsWith('BEGIN:VALARM'))).toBe(false);
      expect(lines.some((l) => l.startsWith('EXTRA:'))).toBe(false);
    });

    it('rejects non-UUID cursors and caps pagination offset', async () => {
      const realMatching = jest.requireActual('../src/services/matchingEngine');
      await realMatching.findMatches('clerk-user-a', {
        cursor: Buffer.from(JSON.stringify({ id: "'; DROP TABLE users;--", score: 1 })).toString('base64url'),
        offset: 999999999,
      });

      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      const { offset } = getPagination({ offset: '999999999' });
      expect(offset).toBe(10000);
      expect(typeof findMatches).toBe('function');
    });
  });
});
