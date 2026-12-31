jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
}));

const mockState = {
  users: {},
  sessions: [],
  threads: {},
  messages: [],
};

const mockEmitToThread = jest.fn();
const mockEmitToUser = jest.fn();

jest.mock('../src/config/socket', () => ({
  emitToThread: (...args) => mockEmitToThread(...args),
  emitToUser: (...args) => mockEmitToUser(...args),
}));

const mockPrisma = {
  user: {
    findUnique: jest.fn(async ({ where }) => {
      if (where?.clerkUserId) {
        return Object.values(mockState.users).find((u) => u.clerkUserId === where.clerkUserId) || null;
      }
      if (where?.id) {
        return mockState.users[where.id] || null;
      }
      return null;
    }),
    findFirst: jest.fn(async ({ where = {} }) => {
      const all = Object.values(mockState.users);
      if (where.clerkUserId) return all.find((u) => u.clerkUserId === where.clerkUserId) || null;
      if (where.id) return all.find((u) => u.id === where.id) || null;
      if (Array.isArray(where.OR)) {
        return all.find((u) => where.OR.some((c) => (c.clerkUserId && c.clerkUserId === u.clerkUserId) || (c.id && c.id === u.id))) || null;
      }
      return null;
    }),
    update: jest.fn(async ({ where, data }) => {
      const existing = mockState.users[where.id];
      if (!existing) throw new Error('User not found');
      const next = { ...existing };
      Object.entries(data).forEach(([key, value]) => {
        if (value && typeof value === 'object' && typeof value.increment === 'number') {
          next[key] = (Number(next[key]) || 0) + value.increment;
        } else {
          next[key] = value;
        }
      });
      mockState.users[where.id] = next;
      return mockState.users[where.id];
    }),
  },
  chatThread: {
    findUnique: jest.fn(async ({ where }) => {
      const found = mockState.threads[where.id];
      return found ? { ...found } : null;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const found = mockState.threads[where.id];
      if (!found) return { count: 0 };
      mockState.threads[where.id] = { ...found, ...data };
      return { count: 1 };
    }),
    update: jest.fn(async ({ where, data }) => {
      const found = mockState.threads[where.id];
      if (!found) throw new Error('Thread not found');
      mockState.threads[where.id] = { ...found, ...data };
      return mockState.threads[where.id];
    }),
  },
  chatMessage: {
    findFirst: jest.fn(async ({ where = {} }) => {
      const matches = mockState.messages.filter((m) => {
        if (where.threadId && m.threadId !== where.threadId) return false;
        if (where.sessionId && m.sessionId !== where.sessionId) return false;
        if (where.messageType && m.messageType !== where.messageType) return false;
        if (where.deletedAt === null && m.deletedAt) return false;
        return true;
      });
      return matches.length > 0 ? { ...matches[matches.length - 1] } : null;
    }),
    create: jest.fn(async ({ data }) => {
      const created = {
        id: `msg-${mockState.messages.length + 1}`,
        editedAt: null,
        deletedAt: null,
        createdAt: data.createdAt || new Date(),
        ...data,
      };
      mockState.messages.push(created);
      return { ...created };
    }),
    update: jest.fn(async ({ where, data }) => {
      const idx = mockState.messages.findIndex((m) => m.id === where.id);
      if (idx === -1) throw new Error('Message not found');
      mockState.messages[idx] = { ...mockState.messages[idx], ...data };
      return { ...mockState.messages[idx] };
    }),
  },
  tokenTransaction: {
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
  },
  tutoringSession: {
    findUnique: jest.fn(async ({ where }) => {
      const found = mockState.sessions.find((s) => s.id === where.id);
      if (!found) return null;
      return {
        ...found,
        teacher: mockState.users[found.teacherId] || found.teacher,
        learner: mockState.users[found.learnerId] || found.learner,
      };
    }),
    findMany: jest.fn(async ({ where = {} }) => {
      return mockState.sessions.filter((s) => {
        if (where.id?.not && s.id === where.id.not) return false;
        if (where.status?.in ? !where.status.in.includes(s.status) : where.status && s.status !== where.status) return false;
        if (where.completionKey?.not === null && !s.completionKey) return false;
        if (where.scheduledFor?.not === null && !s.scheduledFor) return false;
        if (where.scheduledFor?.gt && !(new Date(s.scheduledFor) > where.scheduledFor.gt)) return false;
        if (where.scheduledFor?.lt && !(new Date(s.scheduledFor) < where.scheduledFor.lt)) return false;
        if (where.scheduledFor?.lte && !(new Date(s.scheduledFor) <= where.scheduledFor.lte)) return false;
        if (Array.isArray(where.OR)) {
          return where.OR.some((c) => (c.teacherId && s.teacherId === c.teacherId) || (c.learnerId && s.learnerId === c.learnerId));
        }
        return true;
      }).map((s) => ({
        ...s,
        teacher: mockState.users[s.teacherId],
        learner: mockState.users[s.learnerId],
      }));
    }),
    create: jest.fn(async ({ data }) => {
      const created = {
        id: `session-${mockState.sessions.length + 1}`,
        ...data,
        createdAt: new Date(),
      };
      mockState.sessions.push(created);
      return {
        ...created,
        teacher: mockState.users[created.teacherId],
        learner: mockState.users[created.learnerId],
      };
    }),
    update: jest.fn(async ({ where, data }) => {
      const idx = mockState.sessions.findIndex((s) => s.id === where.id);
      if (idx === -1) throw new Error('Session not found');
      mockState.sessions[idx] = { ...mockState.sessions[idx], ...data };
      return {
        ...mockState.sessions[idx],
        teacher: mockState.users[mockState.sessions[idx].teacherId],
        learner: mockState.users[mockState.sessions[idx].learnerId],
      };
    }),
    updateMany: jest.fn(async ({ where = {}, data = {} }) => {
      let count = 0;
      mockState.sessions = mockState.sessions.map((s) => {
        if (where.id && s.id !== where.id) return s;
        if (where.status && typeof where.status === 'string' && s.status !== where.status) return s;
        if (where.status?.notIn && where.status.notIn.includes(s.status)) return s;
        count += 1;
        return { ...s, ...data };
      });
      return { count };
    }),
    count: jest.fn(async ({ where = {} }) => {
      return mockState.sessions.filter((s) => {
        if (where.status && s.status !== where.status) return false;
        if (where.teacherId && s.teacherId !== where.teacherId) return false;
        if (where.learnerId && s.learnerId !== where.learnerId) return false;
        if (Array.isArray(where.OR)) {
          const match = where.OR.some((c) => (c.teacherId && s.teacherId === c.teacherId) || (c.learnerId && s.learnerId === c.learnerId));
          if (!match) return false;
        }
        if (where.completionKey?.contains) {
          if (!s.completionKey || !s.completionKey.includes(where.completionKey.contains)) return false;
        }
        return true;
      }).length;
    }),
    aggregate: jest.fn(async ({ where = {} }) => {
      const matching = mockState.sessions.filter((s) => {
        if (where.status && s.status !== where.status) return false;
        if (Array.isArray(where.OR)) {
          return where.OR.some((c) => (c.teacherId && s.teacherId === c.teacherId) || (c.learnerId && s.learnerId === c.learnerId));
        }
        return true;
      });
      const totalDuration = matching.reduce((acc, s) => acc + (s.duration || 60), 0);
      return { _count: { id: matching.length }, _sum: { duration: totalDuration } };
    }),
  },
  $transaction: jest.fn(async (ops) => {
    if (typeof ops === 'function') return ops(mockPrisma);
    return Promise.all(ops);
  }),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/chatService', () => ({
  broadcastToGlobal: jest.fn(),
}));

jest.mock('../src/services/tokenEconomy', () => ({
  awardSessionComplete: jest.fn().mockResolvedValue({}),
  getBalance: jest.fn().mockResolvedValue(100),
  getTransactionHistory: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/services/matchingEngine', () => ({
  getUserSkillGraph: jest.fn().mockResolvedValue({ teaches: [], learns: [] }),
}));

jest.mock('../src/services/streakCalculator', () => ({
  calculateStreak: jest.fn().mockResolvedValue({ currentStreak: 2, longestStreak: 5, activeDates: [], activityDays: [], grid: [] }),
  recordCheckIn: jest.fn().mockResolvedValue({ alreadyCheckedIn: true }),
}));

const express = require('express');
const request = require('supertest');
const { verifyToken } = require('@clerk/express');
const sessionRoutes = require('../src/routes/session');
const userRoutes = require('../src/routes/user');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('Session Lifecycle, Overlap, Reschedule, Calendar & Mutual Rating', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/session', sessionRoutes);
    app.use('/api/user', userRoutes);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockState.users = {
      'tutor-1': {
        id: 'tutor-1',
        clerkUserId: 'clerk-tutor-1',
        name: 'Tutor One',
        email: 'tutor@mindcraft.edu',
        deletedAt: null,
        totalSessions: 10,
        averageRating: 0,
        profileComplete: true,
        skills: [],
      },
      'learner-1': {
        id: 'learner-1',
        clerkUserId: 'clerk-learner-1',
        name: 'Learner One',
        email: 'learner@mindcraft.edu',
        deletedAt: null,
        totalSessions: 4,
        averageRating: 0,
        profileComplete: true,
        skills: [],
      },
      'learner-2': {
        id: 'learner-2',
        clerkUserId: 'clerk-learner-2',
        name: 'Learner Two',
        email: 'learner2@mindcraft.edu',
        deletedAt: null,
        totalSessions: 2,
        averageRating: 0,
        profileComplete: true,
        skills: [],
      },
      'tutor-2': {
        id: 'tutor-2',
        clerkUserId: 'clerk-tutor-2',
        name: 'Tutor Two',
        email: 'tutor2@mindcraft.edu',
        deletedAt: null,
        totalSessions: 3,
        averageRating: 0,
        profileComplete: true,
        skills: [],
      },
    };
    mockState.sessions = [];
    mockState.threads = {};
    mockState.messages = [];
  });

  it('prevents overlapping bookings for both tutor and learner while allowing adjacent slots', async () => {
    const baseStart = Date.now() + 24 * 60 * 60 * 1000; // tomorrow
    mockState.sessions.push({
      id: 'existing-1',
      teacherId: 'tutor-1',
      learnerId: 'learner-1',
      title: 'Algorithms',
      mode: 'ONLINE',
      status: 'UPCOMING',
      scheduledFor: new Date(baseStart),
      duration: 60,
    });

    // 1) Overlapping slot for tutor-1 with a different learner (30 mins after baseStart)
    verifyToken.mockResolvedValue({ sub: 'clerk-learner-2' });
    const tutorOverlapRes = await request(app)
      .post('/api/session/book')
      .set('Authorization', 'Bearer tok')
      .send({
        matchId: 'match-1',
        teacherUid: 'clerk-tutor-1',
        learnerUid: 'clerk-learner-2',
        skill: 'Graphs',
        scheduledAt: baseStart + 30 * 60 * 1000,
        mode: 'Online',
      });

    expect(tutorOverlapRes.status).toBe(409);
    expect(tutorOverlapRes.body.error).toBe('Tutor is not available at the selected time');

    // 2) Overlapping slot for learner-1 with a different tutor (30 mins before baseStart)
    verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
    const learnerOverlapRes = await request(app)
      .post('/api/session/book')
      .set('Authorization', 'Bearer tok')
      .send({
        matchId: 'match-2',
        teacherUid: 'clerk-tutor-2',
        learnerUid: 'clerk-learner-1',
        skill: 'Calculus',
        scheduledAt: baseStart - 30 * 60 * 1000,
        mode: 'Online',
      });

    expect(learnerOverlapRes.status).toBe(409);
    expect(learnerOverlapRes.body.error).toBe('Learner is not available at the selected time');

    // 3) Adjacent slot (exact end time = baseStart + 60m) is allowed
    const adjacentRes = await request(app)
      .post('/api/session/book')
      .set('Authorization', 'Bearer tok')
      .send({
        matchId: 'match-2',
        teacherUid: 'clerk-tutor-2',
        learnerUid: 'clerk-learner-1',
        skill: 'Calculus',
        scheduledAt: baseStart + 60 * 60 * 1000,
        mode: 'Online',
      });

    expect(adjacentRes.status).toBe(201);
    expect(adjacentRes.body.data.status).toBe('PENDING');
    expect(adjacentRes.body.data.meetLink).toBe('');
  });

  it('reschedules pending/upcoming sessions via PATCH /api/session/:id/reschedule and enforces overlap', async () => {
    const baseStart = Date.now() + 24 * 60 * 60 * 1000;
    mockState.sessions.push(
      {
        id: 'sess-resched-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'DSA',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(baseStart),
        createdAt: new Date(),
      },
      {
        id: 'sess-conflict-2',
        teacherId: 'tutor-1',
        learnerId: 'learner-2',
        title: 'OS',
        mode: 'ONLINE',
        status: 'PENDING',
        scheduledFor: new Date(baseStart + 3 * 60 * 60 * 1000),
        createdAt: new Date(),
      },
    );

    verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });

    // Reschedule into conflicting slot -> 409
    const conflictRes = await request(app)
      .patch('/api/session/sess-resched-1/reschedule')
      .set('Authorization', 'Bearer tok')
      .send({ scheduledAt: baseStart + 3.5 * 60 * 60 * 1000 });
    expect(conflictRes.status).toBe(409);

    // Reschedule into open slot -> 200
    const newTime = baseStart + 6 * 60 * 60 * 1000;
    const okRes = await request(app)
      .patch('/api/session/sess-resched-1/reschedule')
      .set('Authorization', 'Bearer tok')
      .send({ scheduledAt: newTime });
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.scheduledAt).toBe(newTime);
  });

  describe('overlap with longer sessions', () => {
    const MINUTE = 60 * 1000;
    const base = Date.now() + 24 * 60 * MINUTE;
    const addSession = (id, startsAfter, duration, learnerId = 'learner-1') => mockState.sessions.push({
      id, teacherId: 'tutor-1', learnerId, title: 'Algorithms', mode: 'ONLINE', status: 'UPCOMING',
      scheduledFor: new Date(base + startsAfter * MINUTE), duration, createdAt: new Date(),
    });
    const book = (startsAfter) => {
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-2' });
      return request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-1', teacherUid: 'clerk-tutor-1', learnerUid: 'clerk-learner-2',
          skill: 'Graphs', scheduledAt: base + startsAfter * MINUTE, mode: 'Online',
        });
    };

    it('rejects a booking 90 minutes into a 120-minute session, and accepts one right after it', async () => {
      addSession('two-hours', 0, 120);
      expect((await book(90)).status).toBe(409);
      expect((await book(120)).status).toBe(201);
    });

    it('rejects a booking at the end of a session of the maximum length', async () => {
      addSession('four-hours', 0, 240);
      expect((await book(239)).status).toBe(409);
      expect((await book(240)).status).toBe(201);
    });

    it('finds the overlap when an earlier session in the window has already ended', async () => {
      addSession('ended', 0, 30);
      addSession('running', 60, 120);
      expect((await book(150)).status).toBe(409);
    });

    it('applies the same rules when a session is rescheduled', async () => {
      addSession('ended', 0, 30);
      addSession('running', 60, 120);
      addSession('moving', 600, 60, 'learner-2');
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-2' });
      const moveTo = (startsAfter) => request(app)
        .patch('/api/session/moving/reschedule')
        .set('Authorization', 'Bearer tok')
        .send({ scheduledAt: base + startsAfter * MINUTE });
      expect((await moveTo(150)).status).toBe(409);
      expect((await moveTo(180)).status).toBe(200);
    });

    it('reads the sessions through the transaction client', async () => {
      const outside = mockPrisma.tutoringSession.findMany;
      const findMany = jest.fn(outside.getMockImplementation());
      const tx = { ...mockPrisma, tutoringSession: { ...mockPrisma.tutoringSession, findMany } };
      outside.mockClear();
      addSession('moving', 600, 60, 'learner-2');

      mockPrisma.$transaction.mockImplementationOnce((run) => run(tx));
      expect((await book(0)).status).toBe(201);
      mockPrisma.$transaction.mockImplementationOnce((run) => run(tx));
      const moved = await request(app)
        .patch('/api/session/moving/reschedule')
        .set('Authorization', 'Bearer tok')
        .send({ scheduledAt: base + 300 * MINUTE });
      expect(moved.status).toBe(200);

      expect(findMany).toHaveBeenCalledTimes(2);
      expect(outside).not.toHaveBeenCalled();
    });
  });

  it('does not penalize unrated sessions when calculating rating average', async () => {
    // Tutor has 10 completed sessions, 9 unrated, averageRating = 0
    for (let i = 1; i <= 10; i++) {
      mockState.sessions.push({
        id: `completed-${i}`,
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'Algorithms',
        mode: 'ONLINE',
        status: 'COMPLETED',
        scheduledFor: new Date(Date.now() - i * 3600000),
        completionKey: null,
      });
    }

    verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });

    const res = await request(app)
      .post('/api/session/completed-10/rate')
      .set('Authorization', 'Bearer tok')
      .send({ rating: 5, comment: 'Clear explanation!' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    // Must be 5.0 (1 rated session), NOT 0.5 (10 total sessions)
    expect(mockState.users['tutor-1'].averageRating).toBe(5);
    expect(res.body.data.averageRating).toBe(5);
    expect(res.body.data.ratedSessionsCount).toBe(1);
  });

  it('teacher rating learner mutates learner averageRating and leaves teacher rating untouched', async () => {
    mockState.users['tutor-1'].averageRating = 4.8;
    mockState.users['learner-1'].averageRating = 0;

    mockState.sessions.push({
      id: 'completed-mutual-1',
      teacherId: 'tutor-1',
      learnerId: 'learner-1',
      title: 'System Design',
      mode: 'ONLINE',
      status: 'COMPLETED',
      scheduledFor: new Date(Date.now() - 3600000),
      completionKey: null,
    });

    verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });

    const res = await request(app)
      .post('/api/session/completed-mutual-1/rate')
      .set('Authorization', 'Bearer tok')
      .send({ rating: 4, comment: 'Prepared great questions!' });

    expect(res.status).toBe(200);
    expect(mockState.users['learner-1'].averageRating).toBe(4);
    expect(mockState.users['tutor-1'].averageRating).toBe(4.8);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'learner-1' },
      data: { averageRating: 4 },
    });
  });

  it('generates zero-failure Google Calendar template deep-link with Jitsi link and peer email', async () => {
    mockState.sessions.push({
      id: 'sess-cal-1',
      teacherId: 'tutor-1',
      learnerId: 'learner-1',
      title: 'Dynamic Programming',
      mode: 'ONLINE',
      status: 'UPCOMING',
      scheduledFor: new Date('2026-12-01T10:00:00.000Z'),
    });

    verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
    const res = await request(app)
      .post('/api/session/sess-cal-1/export-calendar')
      .set('Authorization', 'Bearer tok')
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.meetLink).toMatch(/^https:\/\/meet\.jit\.si\/MindCraft-[a-f0-9]{32}$/);
    expect(res.body.data.meetLink).not.toContain('sess-cal-1');
    expect(res.body.data.htmlLink).toContain('https://calendar.google.com/calendar/render?');
    expect(res.body.data.htmlLink).toContain('action=TEMPLATE');
    expect(res.body.data.htmlLink).toContain(encodeURIComponent(res.body.data.meetLink));
    expect(res.body.data.htmlLink).toContain(encodeURIComponent('tutor@mindcraft.edu'));
  });

  it('returns uncapped completed session count, study hours, and genuine reviews on profile', async () => {
    for (let i = 1; i <= 25; i++) {
      mockState.sessions.push({
        id: `hist-${i}`,
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: `Topic ${i}`,
        mode: 'ONLINE',
        status: 'COMPLETED',
        scheduledFor: new Date(Date.now() - i * 86400000),
        duration: 60,
        completionKey: i === 1 ? JSON.stringify({ learner_learner_1: undefined, 'learner_learner-1': { rating: 4, comment: 'Very helpful!' }, learnerRated: true }) : null,
      });
    }

    verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
    const res = await request(app)
      .get('/api/user/clerk-tutor-1/profile')
      .set('Authorization', 'Bearer tok');

    expect(res.status).toBe(200);
    expect(res.body.data.stats.completedSessionsCount).toBe(25);
    expect(res.body.data.stats.totalStudyHours).toBe(25);
    expect(res.body.data.reviews).toHaveLength(1);
    expect(res.body.data.reviews[0]).toMatchObject({
      sessionId: 'hist-1',
      rating: 4,
      ratingComment: 'Very helpful!',
    });
  });

  it('Gate #6: aggregates custom session durations (30m + 90m = 2.0h) accurately on profile', async () => {
    mockState.sessions.push(
      {
        id: 'dur-30',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'Quick Review',
        mode: 'ONLINE',
        status: 'COMPLETED',
        scheduledFor: new Date(Date.now() - 86400000),
        duration: 30,
      },
      {
        id: 'dur-90',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'Deep Dive',
        mode: 'ONLINE',
        status: 'COMPLETED',
        scheduledFor: new Date(Date.now() - 43200000),
        duration: 90,
      },
    );

    verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
    const res = await request(app)
      .get('/api/user/clerk-tutor-1/profile')
      .set('Authorization', 'Bearer tok');

    expect(res.status).toBe(200);
    expect(res.body.data.stats.completedSessionsCount).toBe(2);
    expect(res.body.data.stats.totalStudyHours).toBe(2);
  });

  describe('SESSION_CARD persistence and thread:<matchId> broadcasts', () => {
    const THREAD_ID = 'thread-card-1';

    beforeEach(() => {
      mockState.threads[THREAD_ID] = {
        id: THREAD_ID,
        participants: [
          { userId: 'tutor-1', leftAt: null },
          { userId: 'learner-1', leftAt: null },
        ],
        lastMessage: null,
        lastMessageAt: null,
        lastSenderId: null,
      };
    });

    it('persists and broadcasts SESSION_CARD across book, accept, reschedule, complete, and rate', async () => {
      const start = Date.now() + 24 * 60 * 60 * 1000;

      // 1. BOOK
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
      const bookRes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: THREAD_ID,
          teacherUid: 'clerk-tutor-1',
          skill: 'Graph Theory',
          scheduledAt: start,
          duration: 90,
          mode: 'Online',
        });

      expect(bookRes.status).toBe(201);
      const sessionId = bookRes.body.data.sessionId;
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0]).toMatchObject({
        threadId: THREAD_ID,
        senderId: 'learner-1',
        messageType: 'SESSION_CARD',
        sessionId,
        metadata: expect.objectContaining({
          sessionId,
          skill: 'Graph Theory',
          duration: 90,
          mode: 'Online',
          status: 'PENDING',
          meetLink: '',
          learnerRated: false,
          teacherRated: false,
        }),
      });
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session request: Graph Theory');
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'chat:message',
        expect.objectContaining({
          threadId: THREAD_ID,
          messageType: 'SESSION_CARD',
          sessionId,
          metadata: expect.objectContaining({ status: 'PENDING', meetLink: '' }),
        }),
      );
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({
          threadId: THREAD_ID,
          sessionId,
          eventType: 'book',
          status: 'PENDING',
        }),
      );

      // 2. ACCEPT
      mockEmitToThread.mockClear();
      verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
      const acceptRes = await request(app)
        .patch(`/api/session/${sessionId}/accept`)
        .set('Authorization', 'Bearer tok');

      expect(acceptRes.status).toBe(200);
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0].metadata.status).toBe('UPCOMING');
      expect(mockState.messages[0].metadata.meetLink).toMatch(/^https:\/\/meet\.jit\.si\/MindCraft-[a-f0-9]{32}$/);
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session accepted: Graph Theory');
      expect(mockEmitToThread).not.toHaveBeenCalledWith(THREAD_ID, 'chat:message', expect.anything());
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({
          threadId: THREAD_ID,
          sessionId,
          eventType: 'accept',
          status: 'UPCOMING',
          metadata: expect.objectContaining({
            meetLink: mockState.messages[0].metadata.meetLink,
          }),
        }),
      );

      // 3. RESCHEDULE
      mockEmitToThread.mockClear();
      const newStart = start + 3 * 60 * 60 * 1000;
      const rescheduleRes = await request(app)
        .patch(`/api/session/${sessionId}/reschedule`)
        .set('Authorization', 'Bearer tok')
        .send({ scheduledAt: newStart, duration: 45 });

      expect(rescheduleRes.status).toBe(200);
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0].metadata.scheduledAt).toBe(newStart);
      expect(mockState.messages[0].metadata.duration).toBe(45);
      expect(mockState.messages[0].metadata.status).toBe('UPCOMING');
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session rescheduled: Graph Theory');
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({
          threadId: THREAD_ID,
          sessionId,
          eventType: 'reschedule',
          metadata: expect.objectContaining({ scheduledAt: newStart, duration: 45 }),
        }),
      );

      // 4. COMPLETE
      mockEmitToThread.mockClear();
      const completeRes = await request(app)
        .patch(`/api/session/${sessionId}/complete`)
        .set('Authorization', 'Bearer tok');

      expect(completeRes.status).toBe(200);
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0].metadata.status).toBe('COMPLETED');
      expect(mockState.messages[0].metadata.meetLink).toBe('');
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session completed: Graph Theory');
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({
          threadId: THREAD_ID,
          sessionId,
          eventType: 'complete',
          status: 'COMPLETED',
          metadata: expect.objectContaining({ meetLink: '' }),
        }),
      );

      // 5. RATE (updates rating flags without overwriting ChatThread.lastMessage)
      mockEmitToThread.mockClear();
      const previewBeforeRate = mockState.threads[THREAD_ID].lastMessage;
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
      const rateRes = await request(app)
        .post(`/api/session/${sessionId}/rate`)
        .set('Authorization', 'Bearer tok')
        .send({ rating: 5, comment: 'Great session!' });

      expect(rateRes.status).toBe(200);
      expect(mockState.messages[0].metadata.learnerRated).toBe(true);
      expect(mockState.messages[0].metadata.teacherRated).toBe(false);
      expect(mockState.threads[THREAD_ID].lastMessage).toBe(previewBeforeRate);
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({
          threadId: THREAD_ID,
          sessionId,
          eventType: 'rated',
          metadata: expect.objectContaining({ learnerRated: true, teacherRated: false }),
        }),
      );
    });

    it('updates SESSION_CARD on reject and cancel and hides meetLink for In-Person accepted sessions', async () => {
      const start = Date.now() + 24 * 60 * 60 * 1000;

      // Reject flow
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
      const bookReject = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: THREAD_ID,
          teacherUid: 'clerk-tutor-1',
          skill: 'Compilers',
          scheduledAt: start,
          mode: 'Online',
        });
      const rejectId = bookReject.body.data.sessionId;

      mockEmitToThread.mockClear();
      verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
      const rejectRes = await request(app)
        .patch(`/api/session/${rejectId}/reject`)
        .set('Authorization', 'Bearer tok');

      expect(rejectRes.status).toBe(200);
      const rejectedCard = mockState.messages.find((m) => m.sessionId === rejectId);
      expect(rejectedCard.metadata.status).toBe('REJECTED');
      expect(rejectedCard.metadata.meetLink).toBe('');
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session declined: Compilers');
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({ sessionId: rejectId, eventType: 'reject', status: 'REJECTED' }),
      );

      // In-person accept + cancel flow
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
      const bookInPerson = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: THREAD_ID,
          teacherUid: 'clerk-tutor-1',
          skill: 'Linear Algebra',
          scheduledAt: start + 2 * 60 * 60 * 1000,
          mode: 'In-Person',
        });
      const cancelId = bookInPerson.body.data.sessionId;

      verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
      await request(app)
        .patch(`/api/session/${cancelId}/accept`)
        .set('Authorization', 'Bearer tok');
      const acceptedCard = mockState.messages.find((m) => m.sessionId === cancelId);
      expect(acceptedCard.metadata.status).toBe('UPCOMING');
      expect(acceptedCard.metadata.mode).toBe('In-Person');
      expect(acceptedCard.metadata.meetLink).toBe('');

      mockEmitToThread.mockClear();
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });
      const cancelRes = await request(app)
        .post(`/api/session/${cancelId}/cancel`)
        .set('Authorization', 'Bearer tok');

      expect(cancelRes.status).toBe(200);
      const cancelledCard = mockState.messages.find((m) => m.sessionId === cancelId);
      expect(cancelledCard.metadata.status).toBe('CANCELLED');
      expect(cancelledCard.metadata.meetLink).toBe('');
      expect(mockState.threads[THREAD_ID].lastMessage).toContain('Session cancelled: Linear Algebra');
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({ sessionId: cancelId, eventType: 'cancel', status: 'CANCELLED' }),
      );
    });

    it('backfills a SESSION_CARD when accepting a legacy session that has no prior card', async () => {
      mockState.sessions.push({
        id: 'legacy-session-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        threadId: THREAD_ID,
        title: 'Operating Systems',
        mode: 'ONLINE',
        status: 'PENDING',
        scheduledFor: new Date(Date.now() + 24 * 60 * 60 * 1000),
        duration: 60,
        createdAt: new Date(),
      });

      verifyToken.mockResolvedValue({ sub: 'clerk-tutor-1' });
      const res = await request(app)
        .patch('/api/session/legacy-session-1/accept')
        .set('Authorization', 'Bearer tok');

      expect(res.status).toBe(200);
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0]).toMatchObject({
        threadId: THREAD_ID,
        sessionId: 'legacy-session-1',
        messageType: 'SESSION_CARD',
      });
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'chat:message',
        expect.objectContaining({ sessionId: 'legacy-session-1', messageType: 'SESSION_CARD' }),
      );
      expect(mockEmitToThread).toHaveBeenCalledWith(
        THREAD_ID,
        'session:updated',
        expect.objectContaining({ sessionId: 'legacy-session-1', status: 'UPCOMING' }),
      );
    });

    it('does not regress an already-UPCOMING SESSION_CARD if book emission runs late or out-of-order', async () => {
      const { emitSessionCardToThread } = require('../src/services/sessionCardService');
      const sessionObj = {
        id: 'sess-order-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        threadId: THREAD_ID,
        title: 'Databases',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(Date.now() + 24 * 60 * 60 * 1000),
        duration: 60,
        teacher: mockState.users['tutor-1'],
        learner: mockState.users['learner-1'],
      };

      await emitSessionCardToThread({ session: sessionObj, eventType: 'accept', actorUserId: 'tutor-1' });
      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0].metadata.status).toBe('UPCOMING');

      mockEmitToThread.mockClear();
      await emitSessionCardToThread({
        session: { ...sessionObj, status: 'PENDING' },
        eventType: 'book',
        actorUserId: 'learner-1',
      });

      expect(mockState.messages).toHaveLength(1);
      expect(mockState.messages[0].metadata.status).toBe('UPCOMING');
      expect(mockEmitToThread).not.toHaveBeenCalled();
    });
  });

  describe('duration, notes, and location persistence', () => {
    it('persists and returns duration, trimmed notes, and location for In-Person sessions and preserves them across reschedule', async () => {
      const start = Date.now() + 24 * 60 * 60 * 1000;
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });

      const bookRes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-notes-1',
          teacherUid: 'clerk-tutor-1',
          learnerUid: 'clerk-learner-1',
          skill: 'Trees & Graphs',
          scheduledAt: start,
          duration: 90,
          mode: 'In-Person',
          location: '  Main Library 2F  ',
          notes: '  Bring recursion notes  ',
        });

      expect(bookRes.status).toBe(201);
      expect(bookRes.body.data).toMatchObject({
        duration: 90,
        endTime: start + 90 * 60 * 1000,
        mode: 'In-Person',
        location: 'Main Library 2F',
        notes: 'Bring recursion notes',
      });
      expect(mockPrisma.tutoringSession.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            duration: 90,
            location: 'Main Library 2F',
            notes: 'Bring recursion notes',
          }),
        }),
      );

      const sessionId = bookRes.body.data.sessionId;
      const listRes = await request(app)
        .get('/api/session/clerk-learner-1')
        .set('Authorization', 'Bearer tok');

      expect(listRes.status).toBe(200);
      expect(listRes.body.data).toHaveLength(1);
      expect(listRes.body.data[0]).toMatchObject({
        sessionId,
        duration: 90,
        endTime: start + 90 * 60 * 1000,
        mode: 'In-Person',
        location: 'Main Library 2F',
        notes: 'Bring recursion notes',
      });

      const newStart = start + 4 * 60 * 60 * 1000;
      const rescheduleRes = await request(app)
        .patch(`/api/session/${sessionId}/reschedule`)
        .set('Authorization', 'Bearer tok')
        .send({ scheduledAt: newStart, duration: 120 });

      expect(rescheduleRes.status).toBe(200);
      expect(rescheduleRes.body.data).toMatchObject({
        sessionId,
        scheduledAt: newStart,
        duration: 120,
        endTime: newStart + 120 * 60 * 1000,
        location: 'Main Library 2F',
        notes: 'Bring recursion notes',
      });
    });

    it('stores notes for Online sessions while clearing location, and converts whitespace-only fields to null', async () => {
      const start = Date.now() + 24 * 60 * 60 * 1000;
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });

      const onlineRes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-online-1',
          teacherUid: 'clerk-tutor-1',
          skill: 'BFS',
          scheduledAt: start,
          duration: 30,
          mode: 'Online',
          location: 'Ignored Building',
          notes: 'Focus on shortest path',
        });

      expect(onlineRes.status).toBe(201);
      expect(onlineRes.body.data).toMatchObject({
        duration: 30,
        mode: 'Online',
        location: '',
        notes: 'Focus on shortest path',
      });
      expect(mockState.sessions[0].location).toBeNull();
      expect(mockState.sessions[0].notes).toBe('Focus on shortest path');

      const blankRes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-blank-1',
          teacherUid: 'clerk-tutor-1',
          skill: 'DFS',
          scheduledAt: start + 2 * 60 * 60 * 1000,
          mode: 'In-Person',
          location: '   ',
          notes: '   ',
        });

      expect(blankRes.status).toBe(201);
      expect(blankRes.body.data).toMatchObject({
        duration: 60,
        location: '',
        notes: '',
      });
      expect(mockState.sessions[1].location).toBeNull();
      expect(mockState.sessions[1].notes).toBeNull();
    });

    it('rejects non-string, overlong notes/location, and duration 0 with 400', async () => {
      const start = Date.now() + 24 * 60 * 60 * 1000;
      verifyToken.mockResolvedValue({ sub: 'clerk-learner-1' });

      const badDuration = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-invalid-1',
          teacherUid: 'clerk-tutor-1',
          skill: 'Sorting',
          scheduledAt: start,
          duration: 0,
          mode: 'Online',
        });
      expect(badDuration.status).toBe(400);

      const nonStringNotes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-invalid-2',
          teacherUid: 'clerk-tutor-1',
          skill: 'Sorting',
          scheduledAt: start,
          mode: 'Online',
          notes: 12345,
        });
      expect(nonStringNotes.status).toBe(400);

      const longNotes = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-invalid-3',
          teacherUid: 'clerk-tutor-1',
          skill: 'Sorting',
          scheduledAt: start,
          mode: 'Online',
          notes: 'a'.repeat(1001),
        });
      expect(longNotes.status).toBe(400);

      const nonStringLocation = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-invalid-4',
          teacherUid: 'clerk-tutor-1',
          skill: 'Sorting',
          scheduledAt: start,
          mode: 'In-Person',
          location: { room: '204' },
        });
      expect(nonStringLocation.status).toBe(400);

      const longLocation = await request(app)
        .post('/api/session/book')
        .set('Authorization', 'Bearer tok')
        .send({
          matchId: 'match-invalid-5',
          teacherUid: 'clerk-tutor-1',
          skill: 'Sorting',
          scheduledAt: start,
          mode: 'In-Person',
          location: 'b'.repeat(201),
        });
      expect(longLocation.status).toBe(400);
    });
  });

  describe('autoCompleteExpiredSessions', () => {
    const { autoCompleteExpiredSessions } = require('../src/services/sessionRouter');
    const { awardSessionComplete } = require('../src/services/tokenEconomy');

    it('auto-completes expired UPCOMING sessions, notifies both participants, awards tokens, and is idempotent across sweeps', async () => {
      const now = new Date('2026-12-31T10:00:00.000Z');
      const expiredSession = {
        id: 'sess-expired-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        threadId: 'thread-auto-1',
        title: 'Graph Theory',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(now.getTime() - 70 * 60000), // ended 10m ago (> 5m grace)
        duration: 60,
      };
      const graceSession = {
        id: 'sess-grace-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'Within Grace',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(now.getTime() - 62 * 60000), // ended 2m ago (< 5m grace)
        duration: 60,
      };
      const activeSession = {
        id: 'sess-active-1',
        teacherId: 'tutor-1',
        learnerId: 'learner-1',
        title: 'Still Running',
        mode: 'ONLINE',
        status: 'UPCOMING',
        scheduledFor: new Date(now.getTime() - 20 * 60000),
        duration: 60,
      };

      mockState.threads['thread-auto-1'] = {
        id: 'thread-auto-1',
        participants: [{ userId: 'tutor-1', leftAt: null }, { userId: 'learner-1', leftAt: null }],
        lastMessage: null,
        lastMessageAt: null,
        lastSenderId: null,
      };
      mockState.sessions.push(expiredSession, graceSession, activeSession);
      const initialTeacherTotal = mockState.users['tutor-1'].totalSessions || 0;
      const initialLearnerTotal = mockState.users['learner-1'].totalSessions || 0;
      awardSessionComplete.mockClear();
      mockEmitToUser.mockClear();

      const firstSweep = await autoCompleteExpiredSessions({ now, graceMinutes: 5 });
      expect(firstSweep).toMatchObject({ due: 1, completed: 1, skipped: 0, failed: 0 });
      expect(mockState.sessions.find((s) => s.id === 'sess-expired-1').status).toBe('COMPLETED');
      expect(mockState.sessions.find((s) => s.id === 'sess-grace-1').status).toBe('UPCOMING');
      expect(mockState.sessions.find((s) => s.id === 'sess-active-1').status).toBe('UPCOMING');

      expect(mockState.users['tutor-1'].totalSessions).toBe(initialTeacherTotal + 1);
      expect(mockState.users['learner-1'].totalSessions).toBe(initialLearnerTotal + 1);
      expect(awardSessionComplete).toHaveBeenCalledTimes(1);
      expect(awardSessionComplete).toHaveBeenCalledWith('clerk-tutor-1', 'clerk-learner-1', 'sess-expired-1');

      // Both learner and teacher receive completion/rating notification
      const notifiedUserIds = mockEmitToUser.mock.calls
        .filter(([, event, payload]) => event === 'global_notification' && payload?.subType === 'rate_session')
        .map(([userId]) => userId);
      expect(notifiedUserIds).toContain('learner-1');
      expect(notifiedUserIds).toContain('tutor-1');

      // Running the sweep again must be a no-op (no double increment or double token award)
      const secondSweep = await autoCompleteExpiredSessions({ now, graceMinutes: 5 });
      expect(secondSweep).toMatchObject({ due: 0, completed: 0, skipped: 0, failed: 0 });
      expect(mockState.users['tutor-1'].totalSessions).toBe(initialTeacherTotal + 1);
      expect(mockState.users['learner-1'].totalSessions).toBe(initialLearnerTotal + 1);
      expect(awardSessionComplete).toHaveBeenCalledTimes(1);
    });

    it('isolates per-session errors and treats concurrent 409 completion as skipped', async () => {
      const now = new Date('2026-12-31T10:00:00.000Z');
      mockState.sessions.push(
        {
          id: 'sess-race-409',
          teacherId: 'tutor-1',
          learnerId: 'learner-1',
          title: 'Raced Session',
          mode: 'ONLINE',
          status: 'UPCOMING',
          scheduledFor: new Date(now.getTime() - 90 * 60000),
          duration: 60,
        },
        {
          id: 'sess-ok-2',
          teacherId: 'tutor-1',
          learnerId: 'learner-1',
          title: 'Succeeds After Skip',
          mode: 'ONLINE',
          status: 'UPCOMING',
          scheduledFor: new Date(now.getTime() - 80 * 60000),
          duration: 60,
        },
      );

      mockPrisma.tutoringSession.updateMany.mockResolvedValueOnce({ count: 0 });
      const res = await autoCompleteExpiredSessions({ now, graceMinutes: 5 });
      expect(res).toMatchObject({ due: 2, completed: 1, skipped: 1, failed: 0 });
      expect(mockState.sessions.find((s) => s.id === 'sess-ok-2').status).toBe('COMPLETED');
    });
  });
});
