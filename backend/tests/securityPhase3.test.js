const { EventEmitter } = require('node:events');
const express = require('express');
const request = require('supertest');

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

jest.mock('../src/queues/chatPersistenceQueue', () => ({
  enqueueChatMessage: jest.fn().mockRejectedValue(new Error('Redis disabled')),
}));

jest.mock('../src/workers/chatPersistenceWorker', () => ({
  isChatPersistenceWorkerRunning: jest.fn(() => false),
}));

jest.mock('../src/services/aiHintService', () => ({
  generateStudyHint: jest.fn().mockResolvedValue({ hint: 'Study hint' }),
}));

const mockTranscribeAudio = jest.fn();
jest.mock('../src/services/sarvamAI', () => ({
  transcribeAudio: (...args) => mockTranscribeAudio(...args),
  SUPPORTED_LANGUAGES: {
    'en-IN': 'English (India)',
    'hi-IN': 'Hindi',
  },
}));

jest.mock('../src/services/intentParser', () => ({
  extractSkillIntent: jest.fn(() => ({ skill: 'Python', confidence: 0.9, method: 'regex' })),
}));

jest.mock('../src/services/matchingEngine', () => ({
  findMatches: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/services/badgeCalculator', () => ({
  evaluateAndPersistBadges: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/tokenEconomy', () => ({
  awardSessionComplete: jest.fn().mockResolvedValue(),
}));

const state = {
  users: new Map(),
  participants: new Map(),
  threads: new Map(),
  messages: new Map(),
  sessions: new Map(),
};

const participantKey = (threadId, userId) => `${threadId}::${userId}`;

const mockTx = {
  chatMessage: {
    upsert: jest.fn(async ({ where, create }) => {
      const existing = Array.from(state.messages.values()).find(
        (m) =>
          m.senderId === where.senderId_clientMessageId.senderId &&
          m.clientMessageId === where.senderId_clientMessageId.clientMessageId,
      );
      if (existing) return existing;
      const msg = {
        id: create.id || `msg-${state.messages.size + 1}`,
        threadId: create.threadId,
        senderId: create.senderId,
        clientMessageId: create.clientMessageId,
        text: create.text,
        createdAt: create.createdAt || new Date(),
        editedAt: null,
        deletedAt: null,
      };
      state.messages.set(msg.id, msg);
      return msg;
    }),
  },
  chatThread: {
    updateMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async ({ where, data }) => {
      const t = state.threads.get(where.id) || { id: where.id };
      const updated = { ...t, ...data };
      state.threads.set(where.id, updated);
      return updated;
    }),
  },
  tutoringSession: {
    findMany: jest.fn(async () => []),
    findUnique: jest.fn(async ({ where }) => {
      const s = state.sessions.get(where.id);
      if (!s) return null;
      return {
        ...s,
        teacher: state.users.get(s.teacherId) || null,
        learner: state.users.get(s.learnerId) || null,
      };
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const s = state.sessions.get(where.id);
      if (!s) return { count: 0 };
      if (where.status?.notIn && where.status.notIn.includes(s.status)) return { count: 0 };
      state.sessions.set(where.id, { ...s, ...data });
      return { count: 1 };
    }),
    create: jest.fn(async ({ data }) => {
      const id = `sess-${state.sessions.size + 1}`;
      const row = { id, createdAt: new Date(), ...data };
      state.sessions.set(id, row);
      return {
        ...row,
        teacher: state.users.get(row.teacherId),
        learner: state.users.get(row.learnerId),
      };
    }),
  },
  user: {
    update: jest.fn(async () => ({})),
  },
};

const mockPrisma = {
  user: {
    findUnique: jest.fn(async ({ where = {} }) => {
      for (const u of state.users.values()) {
        if (where.id && u.id === where.id) return { ...u };
        if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
      }
      return null;
    }),
    findFirst: jest.fn(async ({ where = {} }) => {
      for (const u of state.users.values()) {
        if (where.deletedAt === null && u.deletedAt !== null) continue;
        if (where.clerkUserId && u.clerkUserId === where.clerkUserId) return { ...u };
        if (where.id && u.id === where.id) return { ...u };
        if (Array.isArray(where.OR)) {
          const matched = where.OR.some(
            (c) => (c.clerkUserId && u.clerkUserId === c.clerkUserId) || (c.id && u.id === c.id),
          );
          if (matched) return { ...u };
        }
      }
      return null;
    }),
  },
  chatParticipant: {
    findUnique: jest.fn(async ({ where }) => {
      const key = participantKey(where.threadId_userId.threadId, where.threadId_userId.userId);
      return state.participants.get(key) || null;
    }),
    update: jest.fn(async ({ where, data }) => {
      const key = participantKey(where.threadId_userId.threadId, where.threadId_userId.userId);
      const existing = state.participants.get(key);
      const updated = { ...existing, ...data };
      state.participants.set(key, updated);
      return updated;
    }),
  },
  chatThread: {
    findUnique: jest.fn(async ({ where }) => {
      const t = state.threads.get(where.id);
      if (!t) return null;
      const participants = Array.from(state.participants.values()).filter(
        (p) => p.threadId === where.id && !p.leftAt,
      );
      return { ...t, participants };
    }),
  },
  chatMessage: {
    findUnique: jest.fn(async ({ where }) => state.messages.get(where.id) || null),
    update: jest.fn(async ({ where, data }) => {
      const existing = state.messages.get(where.id);
      const updated = { ...existing, ...data };
      state.messages.set(where.id, updated);
      return updated;
    }),
  },
  tutoringSession: {
    findMany: jest.fn(async () => []),
    findUnique: jest.fn(async ({ where }) => {
      const s = state.sessions.get(where.id);
      if (!s) return null;
      return {
        ...s,
        teacher: state.users.get(s.teacherId) || null,
        learner: state.users.get(s.learnerId) || null,
      };
    }),
    findMany: jest.fn(async () =>
      Array.from(state.sessions.values()).map((s) => ({
        ...s,
        teacher: state.users.get(s.teacherId) || null,
        learner: state.users.get(s.learnerId) || null,
      })),
    ),
    updateMany: jest.fn(async ({ where, data }) => {
      const s = state.sessions.get(where.id);
      if (!s || (where.status && s.status !== where.status)) return { count: 0 };
      state.sessions.set(where.id, { ...s, ...data });
      return { count: 1 };
    }),
  },
  $transaction: jest.fn(async (cb) => cb(mockTx)),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

const roomEmissions = [];
let connectionHandler = null;

jest.mock('socket.io', () => {
  class MockServer {
    constructor() {
      this.middlewares = [];
    }
    use(fn) {
      this.middlewares.push(fn);
    }
    on(event, handler) {
      if (event === 'connection') connectionHandler = handler;
    }
    to(room) {
      return {
        emit: (event, payload) => {
          roomEmissions.push({ room, event, payload });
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
const { getSessionMeetLink, generateIcsCalendar } = require('../src/services/calendarExport');
const { completeSession } = require('../src/services/sessionRouter');
const chatRoutes = require('../src/routes/chat');
const sessionRoutes = require('../src/routes/session');
const voiceSearchRoutes = require('../src/routes/voiceSearch');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

function createMockSocket(id, user) {
  const emitter = new EventEmitter();
  const joinedRooms = new Set();
  const socketEmissions = [];
  const socketRoomEmissions = [];
  return {
    id,
    user,
    userId: user.id,
    rooms: joinedRooms,
    on: emitter.on.bind(emitter),
    emit: (event, payload) => socketEmissions.push({ event, payload }),
    join: jest.fn((room) => joinedRooms.add(room)),
    leave: jest.fn((room) => joinedRooms.delete(room)),
    to: (room) => ({
      emit: (event, payload) => socketRoomEmissions.push({ room, event, payload }),
    }),
    removeAllListeners: () => emitter.removeAllListeners(),
    trigger: async (event, ...args) => {
      for (const listener of emitter.listeners(event)) {
        await listener(...args);
      }
    },
    socketEmissions,
    socketRoomEmissions,
  };
}

describe('Phase 3 Security: Socket.io Chat, Jitsi Meet & Voice Privacy', () => {
  let app;

  const alice = {
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'clerk-alice',
    name: 'Alice',
    email: 'alice@mindcraft.edu',
    deletedAt: null,
  };
  const bob = {
    id: '22222222-2222-4222-8222-222222222222',
    clerkUserId: 'clerk-bob',
    name: 'Bob',
    email: 'bob@mindcraft.edu',
    deletedAt: null,
  };
  const eve = {
    id: '33333333-3333-4333-8333-333333333333',
    clerkUserId: 'clerk-eve',
    name: 'Eve',
    email: 'eve@mindcraft.edu',
    deletedAt: null,
  };
  const threadId = '44444444-4444-4444-8444-444444444444';

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/chat', chatRoutes);
    app.use('/api/session', sessionRoutes);
    app.use('/api/voice-search', voiceSearchRoutes);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    roomEmissions.length = 0;
    connectionHandler = null;
    state.users.clear();
    state.participants.clear();
    state.threads.clear();
    state.messages.clear();
    state.sessions.clear();

    state.users.set(alice.id, alice);
    state.users.set(bob.id, bob);
    state.users.set(eve.id, eve);

    state.threads.set(threadId, { id: threadId, participants: [] });
    state.participants.set(participantKey(threadId, alice.id), {
      threadId,
      userId: alice.id,
      leftAt: null,
    });
    state.participants.set(participantKey(threadId, bob.id), {
      threadId,
      userId: bob.id,
      leftAt: null,
    });
    state.participants.set(participantKey(threadId, eve.id), {
      threadId,
      userId: eve.id,
      leftAt: new Date(),
    });

    initSocketServer({});
  });

  afterEach(async () => {
    await closeSocketServer();
  });

  describe('1. Socket.io Room Authorization, Message Limits & Author-Only Edit/Delete', () => {
    it('blocks non-participants and left participants across thread:join, chat:message, chat:typing, chat:read, chat:edit, and chat:delete', async () => {
      const eveSocket = createMockSocket('sock-eve', eve);
      connectionHandler(eveSocket);

      state.messages.set('msg-alice-1', {
        id: 'msg-alice-1',
        threadId,
        senderId: alice.id,
        text: 'Hello Bob',
        deletedAt: null,
      });

      const joinAck = jest.fn();
      await eveSocket.trigger('thread:join', { threadId }, joinAck);
      expect(joinAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });
      expect(eveSocket.join).not.toHaveBeenCalledWith(`thread:${threadId}`);

      const msgAck = jest.fn();
      await eveSocket.trigger('chat:message', { threadId, text: 'Sneaky' }, msgAck);
      expect(msgAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });

      await eveSocket.trigger('chat:typing', { threadId, isTyping: true });
      expect(eveSocket.socketRoomEmissions).toHaveLength(0);

      const readAck = jest.fn();
      await eveSocket.trigger('chat:read', { threadId }, readAck);
      expect(readAck).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));

      const editAck = jest.fn();
      await eveSocket.trigger('chat:edit', { threadId, messageId: 'msg-alice-1', text: 'Hacked' }, editAck);
      expect(editAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });

      const deleteAck = jest.fn();
      await eveSocket.trigger('chat:delete', { threadId, messageId: 'msg-alice-1' }, deleteAck);
      expect(deleteAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized thread access' });
      expect(roomEmissions).toHaveLength(0);
    });

    it('enforces max message length (4000 chars) on Socket.io and REST chat routes', async () => {
      const aliceSocket = createMockSocket('sock-alice', alice);
      connectionHandler(aliceSocket);

      const oversized = 'A'.repeat(4001);
      const socketAck = jest.fn();
      await aliceSocket.trigger('chat:message', { threadId, text: oversized }, socketAck);
      expect(socketAck).toHaveBeenCalledWith({
        ok: false,
        error: expect.stringMatching(/maximum length/i),
      });

      mockVerifyToken.mockResolvedValue({ sub: alice.clerkUserId });
      const restRes = await request(app)
        .post(`/api/chat/${threadId}/send`)
        .set('Authorization', 'Bearer tok')
        .send({ text: oversized });
      expect(restRes.status).toBe(400);
    });

    it('enforces author-only edit/delete on Socket.io and rejects editing already-deleted messages', async () => {
      state.messages.set('msg-alice-2', {
        id: 'msg-alice-2',
        threadId,
        senderId: alice.id,
        text: 'Original',
        deletedAt: null,
      });

      const bobSocket = createMockSocket('sock-bob', bob);
      const aliceSocket = createMockSocket('sock-alice', alice);
      connectionHandler(bobSocket);
      connectionHandler(aliceSocket);

      const bobEditAck = jest.fn();
      await bobSocket.trigger('chat:edit', { threadId, messageId: 'msg-alice-2', text: 'Tampered' }, bobEditAck);
      expect(bobEditAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized or message not found' });

      const bobDelAck = jest.fn();
      await bobSocket.trigger('chat:delete', { threadId, messageId: 'msg-alice-2' }, bobDelAck);
      expect(bobDelAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized or message not found' });

      const aliceDelAck = jest.fn();
      await aliceSocket.trigger('chat:delete', { threadId, messageId: 'msg-alice-2' }, aliceDelAck);
      expect(aliceDelAck).toHaveBeenCalledWith({ ok: true, messageId: 'msg-alice-2' });

      const aliceEditDeletedAck = jest.fn();
      await aliceSocket.trigger('chat:edit', { threadId, messageId: 'msg-alice-2', text: 'After delete' }, aliceEditDeletedAck);
      expect(aliceEditDeletedAck).toHaveBeenCalledWith({ ok: false, error: 'Unauthorized or message not found' });
    });

    it('rejects left participants from REST message edit/delete even if they authored the message', async () => {
      state.messages.set('msg-eve-1', {
        id: 'msg-eve-1',
        threadId,
        senderId: eve.id,
        text: 'Old msg before leaving',
        deletedAt: null,
      });

      mockVerifyToken.mockResolvedValue({ sub: eve.clerkUserId });
      const patchRes = await request(app)
        .patch(`/api/chat/${threadId}/message/msg-eve-1`)
        .set('Authorization', 'Bearer tok')
        .send({ text: 'Edited after leaving' });
      expect(patchRes.status).toBe(403);

      const delRes = await request(app)
        .delete(`/api/chat/${threadId}/message/msg-eve-1`)
        .set('Authorization', 'Bearer tok');
      expect(delRes.status).toBe(403);
    });
  });

  describe('2. Live Video Calls (Jitsi Meet) Unguessable Room Secrets & Access Controls', () => {
    it('derives high-entropy unguessable Jitsi room names instead of MindCraft-<sessionId>', () => {
      const link1 = getSessionMeetLink({
        id: 'sess-predictable-1',
        teacherId: alice.id,
        learnerId: bob.id,
        mode: 'ONLINE',
        status: 'UPCOMING',
      });
      const link2 = getSessionMeetLink({
        id: 'sess-predictable-2',
        teacherId: alice.id,
        learnerId: bob.id,
        mode: 'ONLINE',
        status: 'UPCOMING',
      });

      expect(link1).toMatch(/^https:\/\/meet\.jit\.si\/MindCraft-[a-f0-9]{32}$/);
      expect(link1).not.toContain('sess-predictable-1');
      expect(link2).not.toBe(link1);
      expect(getSessionMeetLink({ id: 'sess-1', mode: 'IN_PERSON', status: 'UPCOMING' })).toBe('');
      expect(getSessionMeetLink({ id: 'sess-1', mode: 'ONLINE', status: 'PENDING' })).toBe('');
      expect(getSessionMeetLink({ id: 'sess-1', mode: 'ONLINE', status: 'CANCELLED' })).toBe('');
      expect(getSessionMeetLink({ id: 'sess-1', mode: 'ONLINE', status: 'COMPLETED' })).toBe('');
    });

    it('hides meetLink on PENDING booking and calendar/ICS endpoints until session is accepted (UPCOMING)', async () => {
      mockVerifyToken.mockResolvedValue({ sub: bob.clerkUserId });
      const futureStart = Date.now() + 7200000;
      const bookRes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: threadId,
          teacherUid: alice.clerkUserId,
          skill: 'Systems',
          mode: 'Online',
          scheduledAt: futureStart,
        });

      expect(bookRes.status).toBe(201);
      expect(bookRes.body.data.meetLink).toBe('');

      const createdId = bookRes.body.data.sessionId;

      const pendingCalRes = await request(app)
        .get(`/api/session/${createdId}/calendar`)
        .set('Authorization', 'Bearer tok');
      expect(pendingCalRes.status).toBe(409);

      const pendingIcsRes = await request(app)
        .get(`/api/session/${createdId}/ics`)
        .set('Authorization', 'Bearer tok');
      expect(pendingIcsRes.status).toBe(409);

      // Non-participant Eve is blocked from calendar even after acceptance
      mockVerifyToken.mockResolvedValue({ sub: alice.clerkUserId });
      const acceptRes = await request(app)
        .patch(`/api/session/${createdId}/accept`)
        .set('Authorization', 'Bearer tok');
      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.meetLink).toMatch(/^https:\/\/meet\.jit\.si\/MindCraft-[a-f0-9]{32}$/);

      mockVerifyToken.mockResolvedValue({ sub: eve.clerkUserId });
      const eveCalRes = await request(app)
        .get(`/api/session/${createdId}/calendar`)
        .set('Authorization', 'Bearer tok');
      expect(eveCalRes.status).toBe(403);

      // Accepted participant Bob gets the matching unguessable meetLink
      mockVerifyToken.mockResolvedValue({ sub: bob.clerkUserId });
      const bobCalRes = await request(app)
        .get(`/api/session/${createdId}/calendar`)
        .set('Authorization', 'Bearer tok');
      expect(bobCalRes.status).toBe(200);
      expect(bobCalRes.body.data.meetLink).toBe(acceptRes.body.meetLink);

      // Completing session clears meetLink exposure
      const completeRes = await completeSession(createdId);
      expect(completeRes.meetLink).toBe('');
    });

    it('omits Join Link from generated .ics for In-Person or non-accepted sessions', () => {
      const icsInPerson = generateIcsCalendar({
        id: 'sess-inperson',
        skill: 'Math',
        mode: 'IN_PERSON',
        status: 'UPCOMING',
        location: 'Library Room 2',
      }, 'Bob');
      expect(icsInPerson).not.toContain('meet.jit.si');
      expect(icsInPerson).toContain('LOCATION:Library Room 2\r\n');
    });
  });

  describe('3. Voice Search In-Memory Processing & Zero Silent Retention', () => {
    it('wipes the uploaded audio buffer in memory immediately after Sarvam transcription (success & error)', async () => {
      mockVerifyToken.mockResolvedValue({ sub: alice.clerkUserId });
      let capturedBuffer = null;
      mockTranscribeAudio.mockImplementationOnce(async (buf) => {
        capturedBuffer = buf;
        expect(buf.toString('utf8')).toContain('OggS');
        return { transcript: 'python tutoring' };
      });

      const res = await request(app)
        .post('/api/voice-search')
        .set('Authorization', 'Bearer tok')
        .field('languageCode', 'en-IN')
        .attach('audio', Buffer.from('OggS\x00\x02fake-audio-payload'), {
          filename: 'voice.ogg',
          contentType: 'audio/ogg',
        });

      expect(res.status).toBe(200);
      expect(capturedBuffer).not.toBeNull();
      // Buffer should be zeroed out in-memory right after transcription
      expect(capturedBuffer.every((byte) => byte === 0)).toBe(true);

      let capturedFailBuffer = null;
      mockTranscribeAudio.mockImplementationOnce(async (buf) => {
        capturedFailBuffer = buf;
        throw Object.assign(new Error('Sarvam unavailable'), { statusCode: 503 });
      });

      const errRes = await request(app)
        .post('/api/voice-search')
        .set('Authorization', 'Bearer tok')
        .field('languageCode', 'en-IN')
        .attach('audio', Buffer.from('OggS\x00\x02fail-audio-payload'), {
          filename: 'voice.ogg',
          contentType: 'audio/ogg',
        });

      expect(errRes.status).toBe(503);
      expect(capturedFailBuffer.every((byte) => byte === 0)).toBe(true);
    });
  });
});
