jest.mock('../src/config/prisma', () => {
  const tutoringSessionMock = {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const mockTx = {
    user: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
    tokenTransaction: {
      create: jest.fn(),
    },
    activityDay: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    tutoringSession: tutoringSessionMock,
  };
  return {
    prisma: {
      user: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      tokenTransaction: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
      },
      activityDay: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
      tutoringSession: tutoringSessionMock,
      doubtAnswer: {
        findFirst: jest.fn(),
        count: jest.fn(),
      },
      userBadge: {
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
      badge: {
        upsert: jest.fn(),
      },
      $transaction: jest.fn(async (cb) => {
        if (typeof cb === 'function') {
          return cb(mockTx);
        }
        return Promise.all(cb);
      }),
      _mockTx: mockTx,
    },
  };
});

jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = {
      id: '00000000-0000-0000-0000-000000000001',
      clerkUserId: 'clerk-user-1',
      email: 'user1@mirai.edu',
    };
    next();
  },
  requireClerkAuth: (req, _res, next) => {
    req.user = {
      id: '00000000-0000-0000-0000-000000000001',
      clerkUserId: 'clerk-user-1',
      email: 'user1@mirai.edu',
    };
    next();
  },
  optionalAuth: (req, _res, next) => {
    req.user = {
      id: '00000000-0000-0000-0000-000000000001',
      clerkUserId: 'clerk-user-1',
      email: 'user1@mirai.edu',
    };
    next();
  },
}));

jest.mock('../src/services/chatService', () => ({
  broadcastToGlobal: jest.fn(),
}));

jest.mock('../src/services/matchingCache', () => ({
  invalidateMatchingFeeds: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/authUserCache', () => ({
  invalidateAuthUserCache: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../src/config/prisma');
const tokenEconomy = require('../src/services/tokenEconomy');
const streakService = require('../src/services/streakService');
const gamificationRouter = require('../src/routes/gamification');
const sessionRouter = require('../src/routes/session');
const userRouter = require('../src/routes/user');
const { getIstDateKey } = require('../src/utils/istDate');

describe('Token Economy & Gamification Security', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
    app.use('/api', gamificationRouter);
    app.use('/api/session', sessionRouter);
    app.use('/api/user', userRouter);
  });

  describe('tokenEconomy service', () => {
    it('awards tokens with idempotency key inside atomic transaction', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        mindTokens: 50,
      });
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);

      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-123' });
      prisma._mockTx.user.update.mockResolvedValue({ mindTokens: 60 });
      prisma._mockTx.activityDay.findUnique.mockResolvedValue(null);
      prisma._mockTx.activityDay.upsert.mockResolvedValue({});

      const result = await tokenEconomy.awardTokens('clerk-user-1', 10, 'daily_login', {
        idempotencyKey: 'checkin_001_2026-11-25',
      });

      expect(result.alreadyAwarded).toBe(false);
      expect(result.newBalance).toBe(60);
      expect(prisma._mockTx.tokenTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: '00000000-0000-0000-0000-000000000001',
            amount: 10,
            type: 'CREDIT',
            idempotencyKey: 'checkin_001_2026-11-25',
          }),
        }),
      );
    });

    it('returns existing balance when idempotency key already exists', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        mindTokens: 50,
      });
      prisma.tokenTransaction.findFirst.mockResolvedValue({ id: 'tx-existing' });

      const result = await tokenEconomy.awardTokens('clerk-user-1', 10, 'daily_login', {
        idempotencyKey: 'checkin_001_2026-11-25',
      });

      expect(result.alreadyAwarded).toBe(true);
      expect(result.newBalance).toBe(50);
      expect(result.transactionId).toBe('tx-existing');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('deductTokens prevents overdrafts via conditional update', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        mindTokens: 50,
      });
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);

      // Successful deduction
      prisma._mockTx.user.updateMany.mockResolvedValue({ count: 1 });
      prisma._mockTx.user.findUnique.mockResolvedValue({ mindTokens: 30 });
      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-debit-1' });

      const result = await tokenEconomy.deductTokens('clerk-user-1', 20, 'purchase_item');
      expect(result.newBalance).toBe(30);
      expect(prisma._mockTx.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: '00000000-0000-0000-0000-000000000001',
          mindTokens: { gte: 20 },
        },
        data: {
          mindTokens: { decrement: 20 },
        },
      });

      // Failed deduction when balance is insufficient
      prisma._mockTx.user.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        tokenEconomy.deductTokens('clerk-user-1', 100, 'purchase_item'),
      ).rejects.toThrow('Insufficient token balance');
    });

    it('awardStreakBonus generates deterministic idempotency key', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        mindTokens: 50,
      });
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);
      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-streak-5' });
      prisma._mockTx.user.update.mockResolvedValue({ mindTokens: 75 });
      prisma._mockTx.activityDay.findUnique.mockResolvedValue(null);
      prisma._mockTx.activityDay.upsert.mockResolvedValue({});

      const result = await tokenEconomy.awardStreakBonus('clerk-user-1', 5);
      expect(result.alreadyAwarded).toBe(false);
      expect(prisma._mockTx.tokenTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            reason: '5_day_streak',
            idempotencyKey: expect.stringMatching(/^streak_5_\d{4}-\d{2}-\d{2}$/),
          }),
        }),
      );
    });
  });

  describe('streakService freeze shield consumption and 90-day floor removal', () => {
    it('consumes freeze shield only when active on N-2, inactive on N-1, and shields > 0', () => {
      const now = new Date('2026-11-25T12:00:00Z');
      const today = streakService.toDateString(now);
      const yesterday = streakService.toDateString(new Date(now.getTime() - 86400000));
      const dayBeforeYesterday = streakService.toDateString(new Date(now.getTime() - 2 * 86400000));
      const threeDaysAgo = streakService.toDateString(new Date(now.getTime() - 3 * 86400000));

      // Case 1: Active N-2, inactive N-1, active today, 2 shields -> consumes 1 shield, streak preserved
      const set1 = new Set([threeDaysAgo, dayBeforeYesterday, today]);
      const res1 = streakService.computeCurrentStreakWithShields(set1, now, 2);
      expect(res1.streakFreezes).toBe(1);
      expect(res1.currentStreak).toBe(3); // today + bridged yesterday + N-2 & threeDaysAgo

      // Case 2: Continuous dormancy (inactive N-2 and N-1), active today, 2 shields -> does NOT consume shield
      const set2 = new Set([today]);
      const res2 = streakService.computeCurrentStreakWithShields(set2, now, 2);
      expect(res2.streakFreezes).toBe(2); // Shield preserved!
      expect(res2.currentStreak).toBe(1); // Fresh start

      // Case 3: Continuous dormancy, inactive today as well, 2 shields -> does NOT consume shield
      const set3 = new Set([threeDaysAgo]);
      const res3 = streakService.computeCurrentStreakWithShields(set3, now, 2);
      expect(res3.streakFreezes).toBe(2); // Shield preserved!
      expect(res3.currentStreak).toBe(0); // Streak is 0
    });

    it('calculates streak across full history without 90-day reset floor', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
      });

      // 105 consecutive days of activity ending today
      const baseDate = new Date();
      const mockRows = [];
      for (let i = 104; i >= 0; i--) {
        const d = new Date(baseDate.getTime() - i * 86400000);
        mockRows.push({ activityDate: d });
      }

      prisma.activityDay.findMany.mockResolvedValue(mockRows);
      prisma.user.update.mockResolvedValue({});

      const streak = await streakService.calculateStreak('clerk-user-1');
      expect(streak.longestStreak).toBe(105);
      expect(streak.currentStreak).toBe(105);
      expect(streak.totalActiveDays).toBe(105);
      // Century legend badge earned!
      const centuryBadge = streak.badges.earned.find((b) => b.name === 'Century Legend');
      expect(centuryBadge).toBeDefined();
    });
  });

  describe('Gamification Routes Authorization and Idempotency', () => {
    it('POST /api/tokens/award/session rejects non-participant callers with 403', async () => {
      prisma.tutoringSession.findUnique.mockResolvedValue({
        id: 'session-abc',
        status: 'COMPLETED',
        teacherId: 'teacher-uuid',
        teacher: { clerkUserId: 'clerk-teacher' },
        learnerId: 'learner-uuid',
        learner: { clerkUserId: 'clerk-learner' },
      });

      // Caller is clerk-user-1 (neither teacher nor learner)
      const res = await request(app)
        .post('/api/tokens/award/session')
        .send({
          sessionId: 'session-abc',
          teacherUid: 'clerk-teacher',
          learnerUid: 'clerk-learner',
        });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('POST /api/tokens/award/session rejects non-completed sessions with 403', async () => {
      prisma.tutoringSession.findUnique.mockResolvedValue({
        id: 'session-abc',
        status: 'UPCOMING',
        teacherId: '00000000-0000-0000-0000-000000000001',
        teacher: { clerkUserId: 'clerk-user-1' },
        learnerId: 'learner-uuid',
        learner: { clerkUserId: 'clerk-learner' },
      });

      const res = await request(app)
        .post('/api/tokens/award/session')
        .send({
          sessionId: 'session-abc',
          teacherUid: 'clerk-user-1',
          learnerUid: 'clerk-learner',
        });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('POST /api/tokens/award/forum rejects when caller is not author of accepted answer with 403', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
      });
      // No accepted answer for this question by this user
      prisma.doubtAnswer.findFirst.mockResolvedValue(null);

      const res = await request(app)
        .post('/api/tokens/award/forum')
        .send({
          doubtId: 'doubt-xyz',
        });

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('GET /api/badges/:uid is pure read-only, guarantees earnedCount === earnedBadges.length, and merges live + persisted badges', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        profileComplete: true,
        currentStreak: 5,
        longestStreak: 10,
        mindTokens: 100,
        averageRating: 5.0,
      });
      prisma.tutoringSession.findMany.mockResolvedValue([]);
      prisma.doubtAnswer.count.mockResolvedValue(0);
      prisma.activityDay.findMany.mockResolvedValue([]);
      prisma.userBadge.findMany.mockResolvedValue([
        {
          badgeId: 'spark_starter',
          auditWeek: '2026-W47',
          awardedAt: new Date('2026-11-20T00:00:00Z'),
          badge: { name: 'Spark Starter', level: 1 },
        },
      ]);

      const res = await request(app).get('/api/badges/clerk-user-1');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data.earnedBadges)).toBe(true);
      expect(res.body.data.earnedCount).toBe(res.body.data.earnedBadges.length);
      expect(res.body.data.totalEarned).toBe(res.body.data.earnedBadges.length);
      expect(res.body.data.badgeHistory).toHaveLength(res.body.data.earnedBadges.length);
      expect(res.body.data.earnedCount).toBeGreaterThanOrEqual(5);

      const earnedIds = res.body.data.earnedBadges.map((b) => b.id);
      expect(earnedIds).toEqual(expect.arrayContaining(['first_step', 'streak_champion', 'spark_starter', '7_day_streak', 'wealthy_mind']));

      for (const badge of res.body.data.earnedBadges) {
        expect(badge).toMatchObject({
          id: expect.any(String),
          slug: expect.any(String),
          name: expect.any(String),
          description: expect.any(String),
          icon: expect.any(String),
          tier: expect.any(String),
          level: expect.any(Number),
          tokenReward: expect.any(Number),
          unlocked: true,
        });
      }

      // Ensure no mutations occurred: no token awards, no userBadge upserts
      expect(prisma.userBadge.upsert).not.toHaveBeenCalled();
      expect(prisma.badge.upsert).not.toHaveBeenCalled();
      expect(prisma._mockTx.tokenTransaction.create).not.toHaveBeenCalled();
      expect(prisma._mockTx.user.update).not.toHaveBeenCalled();
    });

    it('POST /api/streak/checkin unlocks initial badges, persists them, and GET /api/badges/:uid exposes full metadata', async () => {
      const persistedUserBadges = [];
      const userRecord = {
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
        profileComplete: true,
        currentStreak: 1,
        longestStreak: 1,
        mindTokens: 5,
        averageRating: 0,
      };
      const todayStr = streakService.toDateString(new Date());

      prisma.user.findFirst.mockResolvedValue(userRecord);
      prisma.activityDay.findUnique.mockResolvedValue(null);
      prisma.activityDay.upsert.mockResolvedValue({});
      prisma.activityDay.findMany.mockResolvedValue([
        { activityDate: new Date(`${todayStr}T00:00:00Z`), activityTypes: ['app_open'] },
      ]);
      prisma.user.update.mockResolvedValue(userRecord);
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);
      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-checkin-1' });
      prisma._mockTx.user.update.mockResolvedValue({ mindTokens: 15 });
      prisma._mockTx.activityDay.findUnique.mockResolvedValue(null);
      prisma._mockTx.activityDay.upsert.mockResolvedValue({});
      prisma.tutoringSession.findMany.mockResolvedValue([]);
      prisma.doubtAnswer.count.mockResolvedValue(0);
      prisma.badge.upsert.mockImplementation(async ({ create }) => create);
      prisma.userBadge.findMany.mockImplementation(async () => persistedUserBadges);
      prisma.userBadge.upsert.mockImplementation(async ({ where, create }) => {
        const key = where.userId_badgeId_auditWeek;
        const existingIdx = persistedUserBadges.findIndex(
          (b) => b.badgeId === key.badgeId && b.auditWeek === key.auditWeek,
        );
        const row = {
          ...create,
          awardedAt: new Date(),
          badge: { name: create.badgeId, level: create.metadata?.level || 1 },
        };
        if (existingIdx >= 0) persistedUserBadges[existingIdx] = row;
        else persistedUserBadges.push(row);
        return row;
      });

      const checkinRes = await request(app).post('/api/streak/checkin');
      expect(checkinRes.status).toBe(200);
      expect(checkinRes.body.success).toBe(true);
      expect(prisma.userBadge.upsert).toHaveBeenCalled();

      const badgesRes = await request(app).get('/api/badges/clerk-user-1');
      expect(badgesRes.status).toBe(200);
      expect(badgesRes.body.data.earnedCount).toBe(badgesRes.body.data.earnedBadges.length);
      expect(badgesRes.body.data.earnedCount).toBeGreaterThanOrEqual(2);
      expect(badgesRes.body.data.earnedBadges.map((b) => b.id)).toEqual(
        expect.arrayContaining(['first_step', 'streak_champion']),
      );
    });

    it('POST /api/streak/check-in is idempotent and does not re-mint tokens if already checked in', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
      });
      const todayStr = streakService.toDateString(new Date());
      // Already checked in today
      prisma.activityDay.findUnique.mockResolvedValue({
        activityTypes: ['app_open'],
      });
      prisma.activityDay.findMany.mockResolvedValue([
        { activityDate: new Date(`${todayStr}T00:00:00Z`) },
      ]);
      prisma.activityDay.upsert.mockResolvedValue({});
      prisma.user.update.mockResolvedValue({});

      const res = await request(app).post('/api/streak/checkin');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.alreadyCheckedIn).toBe(true);
      expect(res.body.data.loginTokens).toBeNull();
      expect(res.body.data.streakBonus).toBeNull();
    });
  });

  describe('Session GET and Complete routes', () => {
    it('GET /api/session/:uid does not auto-complete past sessions or award tokens on read', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        clerkUserId: 'clerk-user-1',
      });
      // Past session scheduled 2 hours ago
      const pastTime = new Date(Date.now() - 2 * 3600000);
      prisma.tutoringSession.findMany.mockResolvedValue([
        {
          id: 'session-past',
          teacherId: '00000000-0000-0000-0000-000000000001',
          learnerId: 'learner-uuid',
          scheduledFor: pastTime,
          status: 'UPCOMING',
          mode: 'ONLINE',
          teacher: { id: '00000000-0000-0000-0000-000000000001', clerkUserId: 'clerk-user-1', name: 'Teacher' },
          learner: { id: 'learner-uuid', clerkUserId: 'clerk-learner', name: 'Learner' },
        },
      ]);

      const res = await request(app).get('/api/session/clerk-user-1');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data[0].status).toBe('UPCOMING');
      // Verify no mutation occurred on GET
      expect(prisma.tutoringSession.update).not.toHaveBeenCalled();
    });

    it('POST /api/session/:id/complete explicitly completes session for participant', async () => {
      prisma.tutoringSession.findUnique.mockResolvedValue({
        id: 'session-past',
        teacherId: '00000000-0000-0000-0000-000000000001',
        learnerId: 'learner-uuid',
        status: 'UPCOMING',
        teacher: { id: '00000000-0000-0000-0000-000000000001', clerkUserId: 'clerk-user-1', name: 'Teacher' },
        learner: { id: 'learner-uuid', clerkUserId: 'clerk-learner', name: 'Learner' },
      });
      prisma.tutoringSession.update.mockResolvedValue({ id: 'session-past', status: 'COMPLETED' });
      prisma.user.findFirst.mockResolvedValue({ id: 'learner-uuid', clerkUserId: 'clerk-learner' });

      const res = await request(app).post('/api/session/session-past/complete');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe('IST Midnight & Early-Morning Regression (2:30 AM IST / 2026-12-02T21:00:00Z)', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('getIstDateKey returns 2026-12-03 at 2026-12-02T21:00:00Z (2:30 AM IST)', () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      jest.setSystemTime(new Date('2026-12-02T21:00:00.000Z'));

      expect(getIstDateKey()).toBe('2026-12-03');
    });

    it('new user registering + checking in at 2026-12-02T21:00:00Z gets strictly 1 Active Day (2026-12-03) and currentStreak === 1', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      jest.setSystemTime(new Date('2026-12-02T21:00:00.000Z'));

      const activityStore = new Map();
      let storedUser = null;

      const upsertActivity = async ({ where, create }) => {
        const key = `${where.userId_activityDate.userId}:${where.userId_activityDate.activityDate.toISOString()}`;
        const existing = activityStore.get(key);
        const nextTypes = Array.from(new Set([...(existing?.activityTypes || []), ...(create.activityTypes || [])]));
        const record = {
          userId: create.userId,
          activityDate: create.activityDate,
          activityTypes: nextTypes,
        };
        activityStore.set(key, record);
        return record;
      };

      const findUniqueActivity = async ({ where }) => {
        const key = `${where.userId_activityDate.userId}:${where.userId_activityDate.activityDate.toISOString()}`;
        return activityStore.get(key) || null;
      };

      prisma._mockTx.user.findFirst.mockImplementation(async () => storedUser);
      prisma._mockTx.user.create.mockImplementation(async ({ data }) => {
        storedUser = {
          id: '00000000-0000-0000-0000-000000000001',
          mindTokens: 0,
          averageRating: 0,
          totalSessions: 0,
          deletedAt: null,
          ...data,
        };
        return storedUser;
      });
      prisma._mockTx.user.findUnique.mockImplementation(async () => storedUser);
      prisma._mockTx.user.update.mockImplementation(async ({ data }) => {
        storedUser = {
          ...storedUser,
          ...(data.mindTokens?.increment ? { mindTokens: (storedUser.mindTokens || 0) + data.mindTokens.increment } : data),
        };
        return storedUser;
      });
      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-reg-checkin' });
      prisma._mockTx.activityDay.findUnique.mockImplementation(findUniqueActivity);
      prisma._mockTx.activityDay.upsert.mockImplementation(upsertActivity);

      prisma.user.findFirst.mockImplementation(async () => storedUser);
      prisma.user.findUnique.mockImplementation(async () => storedUser);
      prisma.user.update.mockImplementation(async ({ data }) => {
        storedUser = { ...storedUser, ...data };
        return storedUser;
      });
      prisma.activityDay.findUnique.mockImplementation(findUniqueActivity);
      prisma.activityDay.upsert.mockImplementation(upsertActivity);
      prisma.activityDay.findMany.mockImplementation(async () => Array.from(activityStore.values()));
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);
      prisma.tutoringSession.findMany.mockResolvedValue([]);
      prisma.doubtAnswer.count.mockResolvedValue(0);
      prisma.userBadge.findMany.mockResolvedValue([]);
      prisma.badge.upsert.mockImplementation(async ({ create }) => create);
      prisma.userBadge.upsert.mockResolvedValue({});

      const regRes = await request(app)
        .post('/api/user/register')
        .send({ name: 'Midnight User' });

      expect(regRes.status).toBe(200);
      expect(regRes.body.registered).toBe(true);
      expect(activityStore.size).toBe(1);

      const checkinRes = await request(app).post('/api/streak/checkin');
      expect(checkinRes.status).toBe(200);
      expect(checkinRes.body.success).toBe(true);
      expect(checkinRes.body.data.alreadyCheckedIn).toBe(true);
      expect(checkinRes.body.data.activeDates).toEqual(['2026-12-03']);
      expect(checkinRes.body.data.totalActiveDays).toBe(1);
      expect(checkinRes.body.data.currentStreak).toBe(1);
      expect(activityStore.size).toBe(1);
    });

    it('existing user with last activity on 2026-12-02 increments streak from 1 to 2 at 2026-12-02T21:00:00Z', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      jest.setSystemTime(new Date('2026-12-02T21:00:00.000Z'));

      const userId = '00000000-0000-0000-0000-000000000001';
      const activityStore = new Map([
        [
          `${userId}:2026-12-02T00:00:00.000Z`,
          {
            userId,
            activityDate: new Date('2026-12-02T00:00:00.000Z'),
            activityTypes: ['app_open'],
          },
        ],
      ]);

      const userRecord = {
        id: userId,
        clerkUserId: 'clerk-user-1',
        profileComplete: true,
        currentStreak: 1,
        longestStreak: 1,
        totalActiveDays: 1,
        mindTokens: 10,
        averageRating: 0,
      };

      const upsertActivity = async ({ where, create }) => {
        const key = `${where.userId_activityDate.userId}:${where.userId_activityDate.activityDate.toISOString()}`;
        const existing = activityStore.get(key);
        const nextTypes = Array.from(new Set([...(existing?.activityTypes || []), ...(create.activityTypes || [])]));
        const record = {
          userId: create.userId,
          activityDate: create.activityDate,
          activityTypes: nextTypes,
        };
        activityStore.set(key, record);
        return record;
      };

      const findUniqueActivity = async ({ where }) => {
        const key = `${where.userId_activityDate.userId}:${where.userId_activityDate.activityDate.toISOString()}`;
        return activityStore.get(key) || null;
      };

      prisma.user.findFirst.mockResolvedValue(userRecord);
      prisma.user.update.mockResolvedValue(userRecord);
      prisma.activityDay.findUnique.mockImplementation(findUniqueActivity);
      prisma.activityDay.upsert.mockImplementation(upsertActivity);
      prisma.activityDay.findMany.mockImplementation(async () => Array.from(activityStore.values()));
      prisma.tokenTransaction.findFirst.mockResolvedValue(null);
      prisma._mockTx.tokenTransaction.create.mockResolvedValue({ id: 'tx-day2' });
      prisma._mockTx.user.update.mockResolvedValue({ mindTokens: 20 });
      prisma._mockTx.activityDay.findUnique.mockImplementation(findUniqueActivity);
      prisma._mockTx.activityDay.upsert.mockImplementation(upsertActivity);
      prisma.tutoringSession.findMany.mockResolvedValue([]);
      prisma.doubtAnswer.count.mockResolvedValue(0);
      prisma.userBadge.findMany.mockResolvedValue([]);
      prisma.badge.upsert.mockImplementation(async ({ create }) => create);
      prisma.userBadge.upsert.mockResolvedValue({});

      const res = await request(app).post('/api/streak/checkin');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.alreadyCheckedIn).toBe(false);
      expect(res.body.data.activeDates).toEqual(['2026-12-02', '2026-12-03']);
      expect(res.body.data.totalActiveDays).toBe(2);
      expect(res.body.data.currentStreak).toBe(2);
    });
  });
});
