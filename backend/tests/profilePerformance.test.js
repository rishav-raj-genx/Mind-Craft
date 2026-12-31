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
  incr: jest.fn().mockResolvedValue(1),
};

const mockOwner = {
  id: '11111111-1111-4111-8111-111111111111',
  clerkUserId: 'clerk_owner_1',
  email: 'owner@example.com',
  name: 'Owner User',
  photoUrl: '',
  bannerUrl: '',
  gender: 'Other',
  collegeId: 'col-1',
  collegeLocation: 'Bengaluru',
  departmentId: 'dept-1',
  year: '3',
  latitude: 12.97,
  longitude: 77.59,
  profileComplete: true,
  mindTokens: 250,
  currentStreak: 2,
  longestStreak: 2,
  totalActiveDays: 2,
  averageRating: 4.5,
  deletedAt: null,
  college: { id: 'col-1', name: 'IIT' },
  department: { id: 'dept-1', name: 'CSE' },
  skills: [
    { kind: 'TEACHES', skill: { name: 'DSA' } },
    { kind: 'LEARNS', skill: { name: 'Rust' } },
  ],
};

const { getIstDateKey, toIstActivityDate } = require('../src/utils/istDate');
const todayIstKey = getIstDateKey(new Date());
const yesterdayIstKey = getIstDateKey(new Date(Date.now() - 86400000));
const mockActivityRows = [
  { activityDate: toIstActivityDate(todayIstKey), activityTypes: ['app_open'] },
  { activityDate: toIstActivityDate(yesterdayIstKey), activityTypes: ['app_open'] },
];

const mockPrisma = {
  user: {
    findFirst: jest.fn(async ({ where = {} }) => {
      if (where.clerkUserId === mockOwner.clerkUserId || where.id === mockOwner.id) return { ...mockOwner };
      if (Array.isArray(where.OR) && where.OR.some((c) => c.clerkUserId === mockOwner.clerkUserId || c.id === mockOwner.id)) {
        return { ...mockOwner };
      }
      return null;
    }),
    findUnique: jest.fn(async ({ where = {} }) => {
      if (where.clerkUserId === mockOwner.clerkUserId || where.id === mockOwner.id) return { ...mockOwner };
      return null;
    }),
    update: jest.fn(async ({ data }) => ({ ...mockOwner, ...data })),
  },
  tokenTransaction: {
    findMany: jest.fn(async () => [
      {
        id: 'tx-1',
        amount: 25,
        reason: 'session_complete_teacher',
        type: 'CREDIT',
        createdAt: new Date('2026-12-30T10:00:00.000Z'),
        metadata: {},
      },
    ]),
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(async ({ data }) => ({ id: 'tx-new', ...data, createdAt: new Date() })),
  },
  activityDay: {
    findMany: jest.fn(async () => mockActivityRows),
    findUnique: jest.fn().mockResolvedValue(null),
    upsert: jest.fn(async ({ create }) => create),
  },
  tutoringSession: {
    count: jest.fn(async () => 999),
    aggregate: jest.fn(async () => ({ _count: { id: 3 }, _sum: { duration: 150 } })),
    findMany: jest.fn(async () => []),
  },
  userSkill: {
    findMany: jest.fn(async () => []),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    createMany: jest.fn().mockResolvedValue({ count: 0 }),
  },
  skill: {
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(async ({ data }) => ({ id: 'sk-1', ...data })),
  },
  college: {
    findFirst: jest.fn().mockResolvedValue({ id: 'col-1', name: 'IIT' }),
  },
  department: {
    findFirst: jest.fn().mockResolvedValue({ id: 'dept-1', name: 'CSE' }),
  },
  $transaction: jest.fn(async (cb) => cb(mockPrisma)),
};

jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: mockRedisClient,
    publisher: mockRedisClient,
    subscriber: mockRedisClient,
  })),
  closeRedis: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const { verifyToken } = require('@clerk/express');
const userRoutes = require('../src/routes/user');
const { awardTokens } = require('../src/services/tokenEconomy');
const { getProfileCacheKey } = require('../src/services/profileCache');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('GET /api/user/:uid/profile query reduction and Redis caching', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedisStore.clear();
    verifyToken.mockResolvedValue({ sub: mockOwner.clerkUserId });
    app = express();
    app.use(express.json());
    app.use('/api/user', userRoutes);
    app.use(globalErrorHandler);
  });

  it('uses pre-resolved user without redundant resolveUser calls, skips unchanged streak update, and merges session count/aggregate', async () => {
    // Seed auth-user cache so requireAuth does not hit prisma.user.findUnique
    mockRedisStore.set(`auth-user:v1:${mockOwner.clerkUserId}`, JSON.stringify(mockOwner));

    const res = await request(app)
      .get(`/api/user/${mockOwner.clerkUserId}/profile`)
      .set('Authorization', 'Bearer valid-tok');

    expect(res.status).toBe(200);
    expect(res.body.data.tokenBalance).toBe(250);
    expect(res.body.data.recentTransactions).toHaveLength(1);
    expect(res.body.data.stats).toEqual({
      completedSessionsCount: 3,
      totalStudyHours: 2.5,
      averageRating: 4.5,
    });

    // Zero redundant resolveUser lookups inside getBalance, getTransactionHistory, calculateStreak
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    // Streak counters unchanged -> zero write-on-read updates
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    // Session count and duration sum merged into a single aggregate query
    expect(mockPrisma.tutoringSession.count).not.toHaveBeenCalled();
    expect(mockPrisma.tutoringSession.aggregate).toHaveBeenCalledTimes(1);
    expect(mockPrisma.tutoringSession.aggregate).toHaveBeenCalledWith({
      where: {
        OR: [{ teacherId: mockOwner.id }, { learnerId: mockOwner.id }],
        status: 'COMPLETED',
      },
      _count: { id: true },
      _sum: { duration: true },
    });

    // Exact cold-read DB query count: tokenTransaction.findMany + activityDay.findMany + aggregate + ratedSessions.findMany = 4
    expect(mockPrisma.tokenTransaction.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.activityDay.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.tutoringSession.findMany).toHaveBeenCalledTimes(1);

    // Owner cache entry written with 60s TTL
    const ownerCacheKey = getProfileCacheKey(mockOwner.id, true);
    expect(mockRedisClient.set).toHaveBeenCalledWith(ownerCacheKey, expect.any(String), 'EX', 60);

    // Second GET hits Redis cache with zero DB queries
    jest.clearAllMocks();
    const cachedRes = await request(app)
      .get(`/api/user/${mockOwner.clerkUserId}/profile`)
      .set('Authorization', 'Bearer valid-tok');

    expect(cachedRes.status).toBe(200);
    expect(cachedRes.body.data.tokenBalance).toBe(250);
    expect(mockPrisma.tokenTransaction.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.activityDay.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.tutoringSession.aggregate).not.toHaveBeenCalled();
    expect(mockPrisma.tutoringSession.findMany).not.toHaveBeenCalled();
  });

  it('isolates owner and public cache keys and invalidates profile cache on profile and token updates', async () => {
    const publicViewer = {
      ...mockOwner,
      id: '22222222-2222-4222-8222-222222222222',
      clerkUserId: 'clerk_viewer_2',
      email: 'viewer@example.com',
    };
    mockRedisStore.set(`auth-user:v1:${mockOwner.clerkUserId}`, JSON.stringify(mockOwner));
    mockRedisStore.set(`auth-user:v1:${publicViewer.clerkUserId}`, JSON.stringify(publicViewer));

    // Populate owner cache
    const ownerRes = await request(app)
      .get(`/api/user/${mockOwner.clerkUserId}/profile`)
      .set('Authorization', 'Bearer tok-owner');
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.data.user.email).toBe('owner@example.com');
    expect(ownerRes.body.data.recentTransactions).toHaveLength(1);

    // Public viewer gets separate cache entry without private fields or transactions
    verifyToken.mockResolvedValue({ sub: publicViewer.clerkUserId });
    const publicRes = await request(app)
      .get(`/api/user/${mockOwner.clerkUserId}/profile`)
      .set('Authorization', 'Bearer tok-viewer');
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.data.user.email).toBeUndefined();
    expect(publicRes.body.data.recentTransactions).toEqual([]);

    const ownerKey = getProfileCacheKey(mockOwner.id, true);
    const publicKey = getProfileCacheKey(mockOwner.id, false);
    expect(mockRedisStore.has(ownerKey)).toBe(true);
    expect(mockRedisStore.has(publicKey)).toBe(true);

    // Profile update invalidates both owner and public keys
    verifyToken.mockResolvedValue({ sub: mockOwner.clerkUserId });
    const updateRes = await request(app)
      .put('/api/user/profile')
      .set('Authorization', 'Bearer tok-owner')
      .send({ name: 'Owner Renamed' });
    expect(updateRes.status).toBe(200);
    expect(mockRedisStore.has(ownerKey)).toBe(false);
    expect(mockRedisStore.has(publicKey)).toBe(false);

    // Re-populate and verify token award invalidates both profile and auth-user caches
    const authUserKey = `auth-user:v1:${mockOwner.clerkUserId}`;
    mockRedisStore.set(ownerKey, JSON.stringify({ stale: true }));
    mockRedisStore.set(publicKey, JSON.stringify({ stale: true }));
    mockRedisStore.set(authUserKey, JSON.stringify({ ...mockOwner, mindTokens: 250 }));
    await awardTokens(mockOwner.clerkUserId, 10, 'daily_login', { idempotencyKey: 'tok-inv-1' });
    expect(mockRedisStore.has(ownerKey)).toBe(false);
    expect(mockRedisStore.has(publicKey)).toBe(false);
    expect(mockRedisStore.has(authUserKey)).toBe(false);
  });
});
