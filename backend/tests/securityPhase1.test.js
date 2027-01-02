const mockClerkDeleteUser = jest.fn().mockResolvedValue({ deleted: true });
const mockClerkGetUser = jest.fn();

jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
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
}));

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

const dbState = {
  users: new Map(),
  webhookEvents: new Map(),
  deletedCalls: [],
};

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
          totalSessions: 0,
          averageRating: 0,
          profileComplete: false,
          deletedAt: null,
          skills: [],
          college: null,
          department: null,
          ...data,
        };
        dbState.users.set(created.id, created);
        return { ...created };
      }),
      update: jest.fn(async ({ where, data }) => {
        const existing = dbState.users.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...existing, ...data };
        dbState.users.set(where.id, updated);
        return { ...updated };
      }),
    },
    userSkill: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['userSkill', args]); return { count: 1 }; }), upsert: jest.fn() },
    userFollow: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['userFollow', args]); return { count: 1 }; }), findMany: jest.fn(async () => []) },
    matchRequest: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['matchRequest', args]); return { count: 1 }; }) },
    activityDay: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['activityDay', args]); return { count: 1 }; }), findUnique: jest.fn(async () => null), upsert: jest.fn(), findMany: jest.fn(async () => []) },
    userBadge: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['userBadge', args]); return { count: 1 }; }), findMany: jest.fn(async () => []) },
    doubtVote: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['doubtVote', args]); return { count: 1 }; }) },
    chatMessage: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['chatMessage', args]); return { count: 1 }; }) },
    chatParticipant: { deleteMany: jest.fn(async (args) => { dbState.deletedCalls.push(['chatParticipant', args]); return { count: 1 }; }), findMany: jest.fn(async () => []) },
    chatThread: {
      updateMany: jest.fn(async (args) => { dbState.deletedCalls.push(['chatThread', args]); return { count: 1 }; }),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    tutoringSession: { count: jest.fn(async () => 0), aggregate: jest.fn(async () => ({ _sum: { duration: 0 } })), findMany: jest.fn(async () => []) },
    tokenTransaction: { findMany: jest.fn(async () => [{ id: 'tx-secret-1', amount: 50, reason: 'private_reward', type: 'CREDIT', createdAt: new Date(), metadata: { secret: true } }]) },
    college: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'col-1', ...data })) },
    department: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'dept-1', ...data })) },
    skill: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'skill-1', ...data })) },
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
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (cb) => cb(api)),
    disconnectPrisma: jest.fn().mockResolvedValue(),
  };
  return api;
}

const mockPrisma = makeMockPrisma();

jest.mock('../src/config/prisma', () => {
  const actual = jest.requireActual('../src/config/prisma');
  return {
    prisma: mockPrisma,
    disconnectPrisma: jest.fn().mockResolvedValue(),
    validateDatabaseTls: actual.validateDatabaseTls,
  };
});

const express = require('express');
const request = require('supertest');
const { Webhook } = require('svix');
const { verifyToken } = require('@clerk/express');
const { validateDatabaseTls } = require('../src/config/prisma');
const { buildRedisOptions } = require('../src/config/redis');
const { getOrLoadAuthUser, invalidateAuthUserCache } = require('../src/services/authUserCache');
const { processClerkEvent } = require('../src/services/clerkUserSync');
const { findAnyMatches } = require('../src/services/matchingEngine');
const { autoProvisionUser } = require('../src/utils/userResolver');
const userRoutes = require('../src/routes/user');
const chatRoutes = require('../src/routes/chat');
const doubtRoutes = require('../src/routes/doubt');
const clerkWebhookRoutes = require('../src/routes/clerkWebhook');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('Phase 1 Security Hardening & Regression Suite', () => {
  let app;
  const victimId = '11111111-1111-4111-8111-111111111111';
  const attackerId = '22222222-2222-4222-8222-222222222222';
  const deactivatedId = '33333333-3333-4333-8333-333333333333';

  beforeAll(() => {
    app = express();
    app.use('/api/webhooks/clerk', clerkWebhookRoutes);
    app.use(express.json());
    app.use('/api/user', userRoutes);
    app.use('/api/chat', chatRoutes);
    app.use('/api/doubt', doubtRoutes);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedisStore.clear();
    dbState.users.clear();
    dbState.webhookEvents.clear();
    dbState.deletedCalls = [];
    process.env.CLERK_WEBHOOK_SIGNING_SECRET = `whsec_${Buffer.from('test_secret_key_for_svix_123456').toString('base64')}`;

    dbState.users.set(victimId, {
      id: victimId,
      clerkUserId: 'user_victim',
      email: 'victim@college.edu',
      name: 'Alice Victim',
      photoUrl: 'https://example.com/alice.png',
      gender: 'Female',
      collegeLocation: 'Mumbai',
      linkedinUsername: 'victim-in',
      githubUsername: 'victim-gh',
      latitude: 19.076,
      longitude: 72.8777,
      profileComplete: true,
      deletedAt: null,
      mindTokens: 120,
      skills: [],
      college: { name: 'IIT Bombay' },
      department: { name: 'CSE' },
    });

    dbState.users.set(attackerId, {
      id: attackerId,
      clerkUserId: 'user_attacker',
      email: 'attacker@college.edu',
      name: 'Bob Attacker',
      photoUrl: '',
      latitude: 28.6139,
      longitude: 77.209,
      profileComplete: true,
      deletedAt: null,
      mindTokens: 10,
      skills: [],
      college: { name: 'DTU' },
      department: { name: 'IT' },
    });

    dbState.users.set(deactivatedId, {
      id: deactivatedId,
      clerkUserId: 'user_deactivated',
      email: 'deleted_333@deleted.mindcraft.invalid',
      name: 'Deleted User',
      profileComplete: false,
      deletedAt: new Date('2026-01-01T00:00:00Z'),
      skills: [],
    });
  });

  describe('1. Auth Bypass & Redis Cache Hardening', () => {
    it('blocks deactivated user even when query string contains /register or /sync', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_deactivated' });

      const r1 = await request(app)
        .get('/api/user/search?q=/register')
        .set('Authorization', 'Bearer token_deactivated');
      expect(r1.status).toBe(403);
      expect(r1.body.error).toBe('This account has been deactivated');

      const r2 = await request(app)
        .get(`/api/user/${victimId}/profile?bypass=/sync`)
        .set('Authorization', 'Bearer token_deactivated');
      expect(r2.status).toBe(403);
    });

    it('blocks deactivated user from reactivating via POST /api/user/register or /sync with same clerkUserId', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_deactivated' });

      const r1 = await request(app)
        .post('/api/user/register')
        .set('Authorization', 'Bearer token_deactivated')
        .send({ name: 'Try Reactivate' });
      expect(r1.status).toBe(403);

      const r2 = await request(app)
        .post('/api/user/sync')
        .set('Authorization', 'Bearer token_deactivated')
        .send({ name: 'Try Reactivate' });
      expect(r2.status).toBe(403);
    });

    it('never caches deactivated users and rejects stale cached deletedAt entries', async () => {
      const deactivatedUser = dbState.users.get(deactivatedId);
      const loader = jest.fn().mockResolvedValue(deactivatedUser);

      await getOrLoadAuthUser('user_deactivated', loader);
      expect(mockRedisClient.set).not.toHaveBeenCalled();

      // Inject a stale cached user with deletedAt into Redis directly
      mockRedisStore.set('auth-user:v1:user_victim', JSON.stringify({
        id: victimId,
        clerkUserId: 'user_victim',
        deletedAt: new Date().toISOString(),
      }));
      const freshVictim = dbState.users.get(victimId);
      const freshLoader = jest.fn().mockResolvedValue(freshVictim);
      const loaded = await getOrLoadAuthUser('user_victim', freshLoader);
      expect(freshLoader).toHaveBeenCalledTimes(1);
      expect(loaded.deletedAt).toBeNull();
    });

    it('retries Redis del once when invalidating auth user cache', async () => {
      mockRedisClient.del
        .mockRejectedValueOnce(new Error('Transient Redis error'))
        .mockResolvedValueOnce(1);

      await invalidateAuthUserCache('user_victim');
      expect(mockRedisClient.del).toHaveBeenCalledTimes(2);
    });
  });

  describe('2. Account Takeover Prevention (Email Spoofing)', () => {
    it('ignores req.body.email in POST /api/user/register so attacker cannot hijack victim account', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_new_attacker' }); // No email in default Clerk JWT
      mockClerkGetUser.mockResolvedValue({
        id: 'user_new_attacker',
        primaryEmailAddressId: 'em_att',
        emailAddresses: [{ id: 'em_att', emailAddress: 'new_attacker@evil.com', verification: { status: 'verified' } }],
      });

      const res = await request(app)
        .post('/api/user/register')
        .set('Authorization', 'Bearer token_new_attacker')
        .send({
          email: 'victim@college.edu',
          name: 'Hijack Attempt',
          college: 'Evil Univ',
          department: 'CS',
          year: '1',
        });

      expect(res.status).toBe(200);
      // Victim row MUST remain untouched with original clerkUserId
      expect(dbState.users.get(victimId).clerkUserId).toBe('user_victim');
      expect(dbState.users.get(victimId).name).toBe('Alice Victim');
      // New attacker got their own separate record
      expect(res.body.user.clerkUserId).toBe('user_new_attacker');
      expect(res.body.user.email).toBe('new_attacker@evil.com');
    });

    it('autoProvisionUser ignores untrusted profileData.email and will not hijack an active Clerk user', async () => {
      mockClerkGetUser.mockResolvedValue(null);
      const provisioned = await autoProvisionUser(
        'user_brand_new',
        {},
        { email: 'victim@college.edu', name: 'Spoof' },
      );

      expect(provisioned.clerkUserId).toBe('user_brand_new');
      expect(dbState.users.get(victimId).clerkUserId).toBe('user_victim');
    });
  });

  describe('3. Clerk Webhook Signature, Replay & Lifecycle Security', () => {
    it('rejects tampered webhook body even with valid headers', async () => {
      const payload = JSON.stringify({ type: 'user.created', data: { id: 'u_1' } });
      const wh = new Webhook(process.env.CLERK_WEBHOOK_SIGNING_SECRET);
      const now = new Date();
      const sig = wh.sign('msg_tamper', now, payload);

      const tamperedPayload = JSON.stringify({ type: 'user.created', data: { id: 'u_2' } });
      const res = await request(app)
        .post('/api/webhooks/clerk')
        .set('svix-id', 'msg_tamper')
        .set('svix-timestamp', String(Math.floor(now.getTime() / 1000)))
        .set('svix-signature', sig)
        .set('content-type', 'application/json')
        .send(tamperedPayload);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid webhook signature');
    });

    it('rejects replayed webhook with expired svix-timestamp (>5 minutes old)', async () => {
      const payload = JSON.stringify({ type: 'user.updated', data: { id: 'user_victim' } });
      const wh = new Webhook(process.env.CLERK_WEBHOOK_SIGNING_SECRET);
      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      const sig = wh.sign('msg_stale', staleTime, payload);

      const res = await request(app)
        .post('/api/webhooks/clerk')
        .set('svix-id', 'msg_stale')
        .set('svix-timestamp', String(Math.floor(staleTime.getTime() / 1000)))
        .set('svix-signature', sig)
        .set('content-type', 'application/json')
        .send(payload);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid webhook signature');
    });

    it('does not link unverified email on user.created and does not resurrect deleted user on user.updated', async () => {
      await processClerkEvent({
        type: 'user.created',
        data: {
          id: 'user_unverified_claim',
          primary_email_address_id: 'em_1',
          email_addresses: [
            { id: 'em_1', email_address: 'victim@college.edu', verification: { status: 'unverified' } },
          ],
        },
      });
      expect(dbState.users.get(victimId).clerkUserId).toBe('user_victim');

      await processClerkEvent({
        type: 'user.updated',
        data: {
          id: 'user_deactivated',
          primary_email_address_id: 'em_2',
          email_addresses: [{ id: 'em_2', email_address: 'resurrect@evil.com', verification: { status: 'verified' } }],
        },
      });
      expect(dbState.users.get(deactivatedId).deletedAt).not.toBeNull();
    });
  });

  describe('4. Permanent Self-Service Deletion & PII Anonymization', () => {
    it('DELETE /api/user/me permanently deletes personal records, anonymizes PII, and deletes Clerk user', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_victim' });

      const res = await request(app)
        .delete('/api/user/me')
        .set('Authorization', 'Bearer token_victim');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const updatedVictim = dbState.users.get(victimId);
      expect(updatedVictim.deletedAt).toBeInstanceOf(Date);
      expect(updatedVictim.profileComplete).toBe(false);
      expect(updatedVictim.email).toBe(`deleted_${victimId}@deleted.mindcraft.invalid`);
      expect(updatedVictim.name).toBe('Deleted User');
      expect(updatedVictim.photoUrl).toBeNull();
      expect(updatedVictim.gender).toBeNull();
      expect(updatedVictim.collegeLocation).toBeNull();
      expect(updatedVictim.linkedinUsername).toBeNull();
      expect(updatedVictim.githubUsername).toBeNull();
      expect(updatedVictim.latitude).toBeNull();
      expect(updatedVictim.longitude).toBeNull();

      const deletedTables = dbState.deletedCalls.map(([table]) => table);
      expect(deletedTables).toEqual(
        expect.arrayContaining([
          'userSkill',
          'userFollow',
          'matchRequest',
          'activityDay',
          'userBadge',
          'doubtVote',
          'chatMessage',
          'chatParticipant',
          'chatThread',
        ]),
      );
      expect(mockClerkDeleteUser).toHaveBeenCalledWith('user_victim');
    });

    it('user.deleted webhook permanently anonymizes PII and deletes personal records', async () => {
      await processClerkEvent({
        type: 'user.deleted',
        data: { id: 'user_victim' },
      });

      const updatedVictim = dbState.users.get(victimId);
      expect(updatedVictim.deletedAt).toBeInstanceOf(Date);
      expect(updatedVictim.email).toBe(`deleted_${victimId}@deleted.mindcraft.invalid`);
      expect(updatedVictim.name).toBe('Deleted User');
      expect(updatedVictim.latitude).toBeNull();
      expect(updatedVictim.longitude).toBeNull();
    });

    it('prevents deleting another user profile via DELETE /api/user/:uid', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_attacker' });

      const res = await request(app)
        .delete(`/api/user/${victimId}`)
        .set('Authorization', 'Bearer token_attacker');

      expect(res.status).toBe(403);
      expect(dbState.users.get(victimId).deletedAt).toBeNull();
    });
  });

  describe('5. PII Minimization Across Peer & Public Endpoints', () => {
    it('redacts email, GPS coordinates, and private transactions on peer profile/search/match/chat endpoints', async () => {
      verifyToken.mockResolvedValue({ sub: 'user_attacker' });

      // Search endpoint
      const searchRes = await request(app)
        .get('/api/user/search?q=Alice')
        .set('Authorization', 'Bearer token_attacker');
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.length).toBeGreaterThan(0);
      expect(searchRes.body.data[0].email).toBeUndefined();
      expect(searchRes.body.data[0].latitude).toBeUndefined();
      expect(searchRes.body.data[0].longitude).toBeUndefined();

      // Peer profile endpoint
      const peerProfileRes = await request(app)
        .get(`/api/user/${victimId}/profile`)
        .set('Authorization', 'Bearer token_attacker');
      expect(peerProfileRes.status).toBe(200);
      expect(peerProfileRes.body.data.user.email).toBeUndefined();
      expect(peerProfileRes.body.data.user.latitude).toBeUndefined();
      expect(peerProfileRes.body.data.user.longitude).toBeUndefined();
      expect(peerProfileRes.body.data.recentTransactions).toEqual([]);

      // Peer basic user endpoint
      const peerUserRes = await request(app)
        .get(`/api/user/${victimId}`)
        .set('Authorization', 'Bearer token_attacker');
      expect(peerUserRes.status).toBe(200);
      expect(peerUserRes.body.data.email).toBeUndefined();
      expect(peerUserRes.body.data.latitude).toBeUndefined();

      // Owner profile endpoint still includes own private fields
      verifyToken.mockResolvedValue({ sub: 'user_victim' });
      const selfProfileRes = await request(app)
        .get(`/api/user/${victimId}/profile`)
        .set('Authorization', 'Bearer token_victim');
      expect(selfProfileRes.status).toBe(200);
      expect(selfProfileRes.body.data.user.email).toBe('victim@college.edu');
      expect(selfProfileRes.body.data.recentTransactions).toHaveLength(1);

      // Matching engine omits email & GPS
      const matches = await findAnyMatches('user_attacker', 10, 0);
      expect(matches.length).toBeGreaterThan(0);
      expect(matches[0].tutor.email).toBeUndefined();
      expect(matches[0].tutor.latitude).toBeUndefined();
      expect(matches[0].tutor.longitude).toBeUndefined();

      // Chat thread creation omits partner email
      mockPrisma.chatThread.findFirst.mockResolvedValue({
        id: 'thread-1',
        participants: [{ userId: victimId }, { userId: attackerId }],
      });
      const chatRes = await request(app)
        .post('/api/chat/thread')
        .set('Authorization', 'Bearer token_victim')
        .send({ partnerUid: attackerId });
      expect(chatRes.status).toBe(200);
      expect(chatRes.body.data.partner.email).toBeUndefined();
    });

    it('masks deleted author details on doubt responses', async () => {
      mockPrisma.doubt = {
        findMany: jest.fn(async () => [{
          id: 'doubt-1',
          authorId: deactivatedId,
          author: {
            clerkUserId: 'user_deactivated',
            name: 'Leaked Name',
            photoUrl: 'https://example.com/leaked.png',
            deletedAt: new Date(),
            college: { name: 'Secret College' },
            department: { name: 'Secret Dept' },
          },
          title: 'Question',
          content: 'Body text here',
          primaryTag: 'DSA',
          status: 'ACTIVE',
          upvoteCount: 0,
          images: [],
          answers: [],
          votes: [],
          createdAt: new Date(),
        }]),
      };

      const res = await request(app).get('/api/doubt');
      expect(res.status).toBe(200);
      expect(res.body.data[0].authorName).toBe('Deleted User');
      expect(res.body.data[0].authorPhoto).toBe('');
      expect(res.body.data[0].authorCollege).toBe('');
    });
  });

  describe('6. Production TLS Enforcement (Neon PostgreSQL & Upstash Redis)', () => {
    it('enforces sslmode=require|verify-ca|verify-full on DATABASE_URL in production', () => {
      expect(() => validateDatabaseTls('postgresql://user:pass@host/db', 'production')).toThrow(/TLS/i);
      expect(() => validateDatabaseTls('postgresql://user:pass@host/db?sslmode=disable', 'production')).toThrow(/TLS/i);
      expect(() => validateDatabaseTls('postgresql://user:pass@host/db?sslmode=require', 'production')).not.toThrow();
      expect(() => validateDatabaseTls('postgresql://user:pass@host/db?sslmode=verify-full', 'production')).not.toThrow();
    });

    it('enforces rediss:// TLS on REDIS_URL in production and enables rejectUnauthorized', () => {
      expect(() => buildRedisOptions('redis://default:pass@host:6379', 'production')).toThrow(/rediss:\/\//i);
      const cfg = buildRedisOptions('rediss://default:pass@upstash.io:6379', 'production');
      expect(cfg.options.tls).toEqual({ rejectUnauthorized: true });
    });
  });
});
