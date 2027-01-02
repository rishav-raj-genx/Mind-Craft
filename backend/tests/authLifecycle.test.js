/**
 * authLifecycle.test.js — Full Authentication & Onboarding Lifecycle Integration Tests
 */

jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
  createClerkClient: jest.fn(() => ({
    users: {
      getUser: jest.fn().mockResolvedValue({
        id: 'user_test_lifecycle_999',
        firstName: 'HiTech',
        lastName: 'Student',
        username: 'hitechstudent',
        imageUrl: 'https://example.com/hitech.png',
        primaryEmailAddressId: 'email-hitech-1',
        emailAddresses: [{ id: 'email-hitech-1', emailAddress: 'student@hitech.edu' }],
      }),
    },
  })),
  clerkClient: {
    users: {
      getUser: jest.fn().mockResolvedValue({
        id: 'user_test_lifecycle_999',
        firstName: 'HiTech',
        lastName: 'Student',
        username: 'hitechstudent',
        imageUrl: 'https://example.com/hitech.png',
        primaryEmailAddressId: 'email-hitech-1',
        emailAddresses: [{ id: 'email-hitech-1', emailAddress: 'student@hitech.edu' }],
      }),
    },
  },
}));

jest.mock('../src/services/tokenEconomy', () => ({
  getBalance: jest.fn().mockResolvedValue(0),
  getTransactionHistory: jest.fn().mockResolvedValue([]),
  creditTokens: jest.fn().mockResolvedValue({ success: true }),
  debitTokens: jest.fn().mockResolvedValue({ success: true }),
}));

jest.mock('../src/services/matchingEngine', () => ({
  getUserSkillGraph: jest.fn().mockImplementation(() => Promise.resolve({
    teaches: ['dsa'],
    learns: ['web'],
  })),
}));

jest.mock('../src/services/authUserCache', () => ({
  getOrLoadAuthUser: (_clerkUserId, loader) => loader(),
  invalidateAuthUserCache: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/matchingCache', () => ({
  invalidateMatchingFeeds: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/streakCalculator', () => ({
  calculateStreak: jest.fn().mockResolvedValue({
    currentStreak: 1,
    longestStreak: 1,
    activeDates: [],
    grid: [],
  }),
  recordCheckIn: jest.fn().mockResolvedValue({ alreadyCheckedIn: false }),
}));

const testClerkId = 'user_test_lifecycle_999';
const testInternalId = '99999999-8888-4777-a666-555555555555';

let dbUser = null; // initially null to simulate brand-new Clerk user with no Postgres row
const dbColleges = new Map([
  ['col-seeded-1', { id: 'col-seeded-1', name: 'Existing University', location: 'Delhi' }],
]);
const dbDepartments = new Map([
  ['dept-seeded-1', { id: 'dept-seeded-1', name: 'Information Technology' }],
]);
const dbSkills = new Map();
let dbUserSkills = [];
let userCreateBarrier = null;
let userCreateBarrierCalls = 0;

function matchesEmail(filter, email) {
  const expected = typeof filter === 'string' ? filter : filter?.equals;
  return typeof expected === 'string' && expected.toLowerCase() === email?.toLowerCase();
}

const mockPrisma = {
  user: {
    findFirst: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      if (!dbUser) return null;
      if (where.deletedAt === null && dbUser.deletedAt !== null) return null;
      if (where.clerkUserId && where.clerkUserId === dbUser.clerkUserId) return dbUser;
      if (where.id && where.id === dbUser.id) return dbUser;
      if (where.email && matchesEmail(where.email, dbUser.email)) return dbUser;
      if (Array.isArray(where.OR)) {
        const match = where.OR.some(
          (c) =>
            (c.clerkUserId && c.clerkUserId === dbUser.clerkUserId) ||
            (c.id && c.id === dbUser.id) ||
            (c.email && matchesEmail(c.email, dbUser.email))
        );
        if (match) return dbUser;
      }
      return null;
    }),
    findUnique: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      if (!dbUser) return null;
      if (where.deletedAt === null && dbUser.deletedAt !== null) return null;
      if (where.clerkUserId && where.clerkUserId === dbUser.clerkUserId) return dbUser;
      if (where.id && where.id === dbUser.id) return dbUser;
      if (where.email && matchesEmail(where.email, dbUser.email)) return dbUser;
      return null;
    }),
    create: jest.fn().mockImplementation(async ({ data }) => {
      if (userCreateBarrier) {
        const barrier = userCreateBarrier;
        userCreateBarrierCalls += 1;
        if (userCreateBarrierCalls === 2) barrier.release();
        await barrier.promise;
      }

      if (dbUser && (
        dbUser.clerkUserId === data.clerkUserId ||
        dbUser.email?.toLowerCase() === data.email?.toLowerCase()
      )) {
        throw Object.assign(new Error('Unique user constraint'), {
          code: 'P2002',
          meta: { target: ['clerkUserId'] },
        });
      }

      const col = data.collegeId ? dbColleges.get(data.collegeId) : null;
      const dept = data.departmentId ? dbDepartments.get(data.departmentId) : null;
      dbUser = {
        id: testInternalId,
        clerkUserId: data.clerkUserId,
        email: data.email || 'student@hitech.edu',
        name: data.name || 'HiTech Student',
        photoUrl: data.photoUrl || '',
        gender: data.gender || '',
        collegeId: data.collegeId || null,
        collegeLocation: data.collegeLocation || '',
        departmentId: data.departmentId || null,
        year: data.year ? String(data.year) : '',
        linkedinUsername: data.linkedinUsername ?? null,
        githubUsername: data.githubUsername ?? null,
        leetcodeUsername: data.leetcodeUsername ?? null,
        codeforcesUsername: data.codeforcesUsername ?? null,
        codechefUsername: data.codechefUsername ?? null,
        profileComplete: true,
        mindTokens: 0,
        currentStreak: 1,
        longestStreak: 1,
        totalSessions: 0,
        averageRating: 0,
        totalActiveDays: 1,
        deletedAt: null,
        college: col,
        department: dept,
        skills: dbUserSkills,
      };
      return dbUser;
    }),
    update: jest.fn().mockImplementation(async ({ data }) => {
      const col = data.collegeId ? dbColleges.get(data.collegeId) : dbUser?.college;
      const dept = data.departmentId ? dbDepartments.get(data.departmentId) : dbUser?.department;
      Object.assign(dbUser, data);
      if (col) dbUser.college = col;
      if (dept) dbUser.department = dept;
      return dbUser;
    }),
  },
  college: {
    findMany: jest.fn().mockImplementation(async () => Array.from(dbColleges.values())),
    findFirst: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      const expected = where.name?.equals || where.name;
      return Array.from(dbColleges.values()).find(
        (college) => college.name.toLowerCase() === String(expected || '').toLowerCase(),
      ) || null;
    }),
    create: jest.fn().mockImplementation(async ({ data }) => {
      const collision = Array.from(dbColleges.values()).find(
        (college) => college.name.toLowerCase() === data.name.toLowerCase(),
      );
      if (collision) {
        throw Object.assign(new Error('Unique college constraint'), { code: 'P2002', meta: { target: ['name'] } });
      }
      const college = { id: `col-${data.name}`, ...data };
      dbColleges.set(college.id, college);
      return college;
    }),
    findUnique: jest.fn().mockImplementation(async ({ where = {} }) =>
      dbColleges.get(where.id) || Array.from(dbColleges.values()).find((c) => c.name === where.name) || null
    ),
    upsert: jest.fn().mockImplementation(async ({ where, create }) => {
      let col = Array.from(dbColleges.values()).find((c) => c.name === where.name);
      if (!col) {
        col = { id: `col-${where.name}`, name: create.name, location: create.location || '' };
        dbColleges.set(col.id, col);
      }
      return col;
    }),
  },
  department: {
    findMany: jest.fn().mockImplementation(async () => Array.from(dbDepartments.values())),
    findFirst: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      const expected = where.name?.equals || where.name;
      return Array.from(dbDepartments.values()).find(
        (department) => department.name.toLowerCase() === String(expected || '').toLowerCase(),
      ) || null;
    }),
    create: jest.fn().mockImplementation(async ({ data }) => {
      const collision = Array.from(dbDepartments.values()).find(
        (department) => department.name.toLowerCase() === data.name.toLowerCase(),
      );
      if (collision) {
        throw Object.assign(new Error('Unique department constraint'), { code: 'P2002', meta: { target: ['name'] } });
      }
      const department = { id: `dept-${data.name}`, ...data };
      dbDepartments.set(department.id, department);
      return department;
    }),
    findUnique: jest.fn().mockImplementation(async ({ where = {} }) =>
      dbDepartments.get(where.id) || Array.from(dbDepartments.values()).find((d) => d.name === where.name) || null
    ),
    upsert: jest.fn().mockImplementation(async ({ where, create }) => {
      let dept = Array.from(dbDepartments.values()).find((d) => d.name === where.name);
      if (!dept) {
        dept = { id: `dept-${where.name}`, name: create.name };
        dbDepartments.set(dept.id, dept);
      }
      return dept;
    }),
  },
  skill: {
    findMany: jest.fn().mockImplementation(async () => Array.from(dbSkills.values())),
    findFirst: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      const conditions = where.OR || [where];
      return Array.from(dbSkills.values()).find((skill) => conditions.some((condition) => {
        const expectedName = condition.name?.equals || condition.name;
        const expectedNormalized = condition.normalizedName?.equals || condition.normalizedName;
        return (expectedName && skill.name.toLowerCase() === String(expectedName).toLowerCase()) ||
          (expectedNormalized && skill.normalizedName?.toLowerCase() === String(expectedNormalized).toLowerCase());
      })) || null;
    }),
    create: jest.fn().mockImplementation(async ({ data }) => {
      const collision = Array.from(dbSkills.values()).find((skill) =>
        skill.name.toLowerCase() === data.name.toLowerCase() ||
        skill.normalizedName?.toLowerCase() === data.normalizedName?.toLowerCase()
      );
      if (collision) {
        throw Object.assign(new Error('Unique skill constraint'), { code: 'P2002', meta: { target: ['normalizedName'] } });
      }
      const skill = { id: `skill-${data.name}`, ...data };
      dbSkills.set(skill.id, skill);
      return skill;
    }),
    upsert: jest.fn().mockImplementation(async ({ where, create }) => {
      let sk = Array.from(dbSkills.values()).find((s) => s.name === where.name);
      if (!sk) {
        sk = { id: `skill-${where.name}`, name: create.name };
        dbSkills.set(sk.id, sk);
      }
      return sk;
    }),
  },
  userSkill: {
    deleteMany: jest.fn().mockImplementation(async ({ where = {} } = {}) => {
      const prevCount = dbUserSkills.length;
      if (where.kind) {
        dbUserSkills = dbUserSkills.filter((s) => s.kind !== where.kind);
      } else {
        dbUserSkills = [];
      }
      if (dbUser) dbUser.skills = dbUserSkills;
      return { count: prevCount - dbUserSkills.length };
    }),
    upsert: jest.fn().mockImplementation(async ({ create }) => {
      const skill = dbSkills.get(create.skillId) || { id: create.skillId, name: create.skillId.replace('skill-', '') };
      const entry = {
        userId: create.userId,
        skillId: create.skillId,
        kind: create.kind,
        skill,
      };
      dbUserSkills.push(entry);
      if (dbUser) dbUser.skills = dbUserSkills;
      return entry;
    }),
  },
  tutoringSession: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  tokenTransaction: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  doubtAnswer: {
    count: jest.fn().mockResolvedValue(0),
  },
  activityDay: {
    findUnique: jest.fn().mockResolvedValue(null),
    upsert: jest.fn().mockImplementation(async ({ create }) => create),
    findMany: jest.fn().mockResolvedValue([]),
  },
  badge: {
    upsert: jest.fn().mockImplementation(async ({ create }) => create),
  },
  userBadge: {
    findMany: jest.fn().mockResolvedValue([]),
    upsert: jest.fn().mockImplementation(async ({ create }) => create),
  },
  $transaction: jest.fn().mockImplementation(async (callback) => {
    if (typeof callback === 'function') {
      return callback(mockPrisma);
    }
    return Promise.all(callback);
  }),
  disconnectPrisma: jest.fn().mockResolvedValue(),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

const express = require('express');
const request = require('supertest');
const { verifyToken } = require('@clerk/express');
const authRoutes = require('../src/routes/auth');
const userRoutes = require('../src/routes/user');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('Full Authentication & Onboarding Lifecycle Integration', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json({ limit: '3mb' }));
    app.use('/api/auth', authRoutes);
    app.use('/api/user', userRoutes);
    app.use('/api/users', userRoutes);
    app.use(globalErrorHandler);
  });

  beforeEach(() => {
    verifyToken.mockResolvedValue({
      sub: testClerkId,
      email: 'student@hitech.edu',
      name: 'HiTech Student',
    });
  });

  it('Test 1: Brand-new Clerk user calls GET /api/auth/me -> returns 200 with registered: false, needsOnboarding: true', async () => {
    dbUser = null; // Unregistered user state in Postgres

    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer valid_clerk_jwt');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.registered).toBe(false);
    expect(res.body.needsOnboarding).toBe(true);
    expect(res.body.user).toBeNull();
    expect(res.body.message).toContain('complete signup first');
  });

  it('Test 2: Same user calls POST /api/user/register with custom college, location, department, year, teaches, learns -> returns 200', async () => {
    const payload = {
      name: 'HiTech Student',
      gender: 'Male',
      college: 'Hi-Tech',
      collegeLocation: 'Ghaziabad',
      department: 'CSE',
      year: 2,
      teaches: ['DSA'],
      learns: ['WEB'],
    };

    const res = await request(app)
      .post('/api/user/register')
      .set('Authorization', 'Bearer valid_clerk_jwt')
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.registered).toBe(true);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.name).toBe('HiTech Student');
    expect(res.body.user.college).toBe('Hi-Tech');
    expect(res.body.user.collegeLocation).toBe('Ghaziabad');
    expect(res.body.user.department).toBe('CSE');
    expect(res.body.user.year).toBe('2');
    expect(res.body.user.teaches).toEqual(['dsa']);
    expect(res.body.user.learns).toEqual(['web']);
    expect(res.body.user.profileComplete).toBe(true);
  });

  it('Test 3: Same user calls GET /api/auth/me -> now returns 200 with registered: true, needsOnboarding: false, and profile data', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer valid_clerk_jwt');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.registered).toBe(true);
    expect(res.body.needsOnboarding).toBe(false);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.clerkUserId).toBe(testClerkId);
    expect(res.body.user.college).toBe('Hi-Tech');
    expect(res.body.user.department).toBe('CSE');
    expect(res.body.user.teaches).toContain('dsa');
    expect(res.body.user.learns).toContain('web');
    expect(res.body.user.profileComplete).toBe(true);
  });

  it('Test 4: GET /api/user/metadata/options returns 200 without auth; GET /api/user/:clerkId/profile returns 200 with auth', async () => {
    // 4a. Public metadata options without Authorization header
    const optionsRes = await request(app).get('/api/user/metadata/options');

    expect(optionsRes.status).toBe(200);
    expect(optionsRes.body.success).toBe(true);
    expect(Array.isArray(optionsRes.body.data.colleges)).toBe(true);
    expect(Array.isArray(optionsRes.body.data.departments)).toBe(true);
    expect(optionsRes.body.data.colleges).toContain('Hi-Tech');
    expect(optionsRes.body.data.departments).toContain('CSE');

    // 4b. Authenticated user profile lookup by clerkId
    const profileRes = await request(app)
      .get(`/api/user/${testClerkId}/profile`)
      .set('Authorization', 'Bearer valid_clerk_jwt');

    expect(profileRes.status).toBe(200);
    expect(profileRes.body.success).toBe(true);
    expect(profileRes.body.data.user).toBeDefined();
    expect(profileRes.body.data.user.clerkUserId).toBe(testClerkId);
    expect(profileRes.body.data.user.college).toBe('Hi-Tech');
    expect(profileRes.body.data.user.department).toBe('CSE');
    expect(profileRes.body.data.skillGraph.teaches).toContain('dsa');
    expect(profileRes.body.data.skillGraph.learns).toContain('web');
  });

  it('Test 5: User deleted via user.deleted webhook can re-register with the same email and a new clerkId and receive 200 OK', async () => {
    const { processClerkEvent } = require('../src/services/clerkUserSync');

    // 5a. Webhook deactivates the user
    await processClerkEvent({
      type: 'user.deleted',
      data: { id: testClerkId },
    });

    expect(dbUser.deletedAt).toBeInstanceOf(Date);

    // 5b. Authenticated protected routes block the deactivated user with 403
    verifyToken.mockResolvedValueOnce({
      sub: testClerkId,
      email: 'student@hitech.edu',
    });
    const blockedRes = await request(app)
      .get(`/api/user/${testClerkId}/profile`)
      .set('Authorization', 'Bearer valid_clerk_jwt');

    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error).toBe('This account has been deactivated');

    // 5c. User creates a brand-new Clerk account with the same email
    const newClerkId = 'user_test_lifecycle_reborn_1000';
    verifyToken.mockResolvedValue({
      sub: newClerkId,
      email: 'student@hitech.edu',
      name: 'HiTech Student Reborn',
    });

    // 5d. POST /api/user/register reactivates the account and updates profile
    const reRegisterPayload = {
      name: 'HiTech Student Reborn',
      gender: 'Male',
      college: 'Hi-Tech University',
      collegeLocation: 'Ghaziabad',
      department: 'CSE',
      year: 3,
      teaches: ['System Design'],
      learns: ['Rust'],
    };

    const registerRes = await request(app)
      .post('/api/user/register')
      .set('Authorization', 'Bearer valid_clerk_jwt_new')
      .send(reRegisterPayload);

    expect(registerRes.status).toBe(200);
    expect(registerRes.body.success).toBe(true);
    expect(registerRes.body.registered).toBe(true);
    expect(registerRes.body.user).toBeDefined();
    expect(registerRes.body.user.clerkUserId).toBe(newClerkId);
    expect(registerRes.body.user.name).toBe('HiTech Student Reborn');
    expect(registerRes.body.user.year).toBe('3');
    expect(registerRes.body.user.teaches).toEqual(['system design']);
    expect(registerRes.body.user.learns).toEqual(['rust']);
    expect(registerRes.body.user.profileComplete).toBe(true);
    expect(registerRes.body.user.isActive).toBe(true);

    // Database row is reactivated: deletedAt is cleared and clerkUserId updated
    expect(dbUser.deletedAt).toBeNull();
    expect(dbUser.clerkUserId).toBe(newClerkId);

    // 5e. Subsequent GET /api/auth/me returns active registered user
    const authMeRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer valid_clerk_jwt_new');

    expect(authMeRes.status).toBe(200);
    expect(authMeRes.body.success).toBe(true);
    expect(authMeRes.body.registered).toBe(true);
    expect(authMeRes.body.needsOnboarding).toBe(false);
    expect(authMeRes.body.user.clerkUserId).toBe(newClerkId);
  });

  it('Test 6: User deleted via webhook and synced via user.created webhook before POST /api/user/register also reactivates with 200 OK', async () => {
    const { processClerkEvent } = require('../src/services/clerkUserSync');

    // Soft-delete user
    const currentClerkId = dbUser.clerkUserId;
    await processClerkEvent({
      type: 'user.deleted',
      data: { id: currentClerkId },
    });
    expect(dbUser.deletedAt).toBeInstanceOf(Date);

    // Clerk fires user.created webhook with a third clerkId
    const thirdClerkId = 'user_test_lifecycle_third_2000';
    await processClerkEvent({
      type: 'user.created',
      data: {
        id: thirdClerkId,
        email_addresses: [{ id: 'email-3', email_address: 'student@hitech.edu' }],
        primary_email_address_id: 'email-3',
        first_name: 'HiTech',
        last_name: 'Third',
      },
    });

    // Row is reactivated by the user.created webhook sync
    expect(dbUser.deletedAt).toBeNull();
    expect(dbUser.clerkUserId).toBe(thirdClerkId);

    // User completes onboarding
    verifyToken.mockResolvedValue({
      sub: thirdClerkId,
      email: 'student@hitech.edu',
    });

    const res = await request(app)
      .post('/api/user/register')
      .set('Authorization', 'Bearer valid_clerk_jwt_third')
      .send({
        name: 'HiTech Third',
        college: 'Hi-Tech University',
        department: 'CSE',
        year: 4,
        teaches: ['Algorithms'],
        learns: ['Go'],
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.clerkUserId).toBe(thirdClerkId);
    expect(res.body.user.isActive).toBe(true);
    expect(dbUser.deletedAt).toBeNull();
  });

  it('Test 7: Concurrent Clerk webhook and registration reuse seeded names without a database 400', async () => {
    const { processClerkEvent } = require('../src/services/clerkUserSync');
    const clerkUserId = 'user_test_lifecycle_race_3000';
    const email = 'race.student@hitech.edu';
    const seededCollege = { id: 'col-harvard', name: 'Harvard University', location: 'Cambridge' };
    const seededDepartment = { id: 'dept-cse', name: 'CSE' };
    const seededDsa = { id: 'skill-DSA', name: 'DSA', normalizedName: 'dsa' };
    const seededWeb = { id: 'skill-WEB', name: 'WEB', normalizedName: 'web' };
    dbUser = null;
    dbUserSkills = [];
    dbColleges.clear();
    dbDepartments.clear();
    dbSkills.clear();
    dbColleges.set(seededCollege.id, seededCollege);
    dbDepartments.set(seededDepartment.id, seededDepartment);
    dbSkills.set(seededDsa.id, seededDsa);
    dbSkills.set(seededWeb.id, seededWeb);
    verifyToken.mockResolvedValue({ sub: clerkUserId, email, name: 'Race Student' });

    let releaseBarrier;
    const barrierPromise = new Promise((resolve) => {
      releaseBarrier = resolve;
    });
    userCreateBarrier = { promise: barrierPromise, release: releaseBarrier };
    userCreateBarrierCalls = 0;

    try {
      const webhookPromise = processClerkEvent({
        type: 'user.created',
        data: {
          id: clerkUserId,
          email_addresses: [{ id: 'race-email', email_address: email }],
          primary_email_address_id: 'race-email',
          first_name: 'Race',
          last_name: 'Student',
        },
      });
      const registrationPromise = request(app)
        .post('/api/user/register')
        .set('Authorization', 'Bearer valid_clerk_jwt_race')
        .send({
          name: 'Race Student',
          college: 'harvard university',
          collegeLocation: 'Cambridge',
          department: 'cse',
          year: 2,
          teaches: ['dsa'],
          learns: ['web'],
        });

      const [webhookUser, registrationResponse] = await Promise.all([
        webhookPromise,
        registrationPromise,
      ]);

      expect(webhookUser.clerkUserId).toBe(clerkUserId);
      expect(registrationResponse.status).toBe(200);
      expect(registrationResponse.body.error).not.toBe('Database operation failed.');
      expect(registrationResponse.body.user).toMatchObject({
        clerkUserId,
        profileComplete: true,
        isActive: true,
        college: 'Harvard University',
        department: 'CSE',
        teaches: ['DSA'],
        learns: ['WEB'],
      });
      expect(dbUser.deletedAt).toBeNull();
    } finally {
      userCreateBarrier = null;
    }
  });

  it('Test 8: Seeded IIT Bombay, CSE, [DSA, WEB], long avatar URL, and duplicate/retry submission return 200 OK with Day 1 streak', async () => {
    const clerkUserId = 'user_test_iitb_4000';
    const email = 'iitb.student@iitb.ac.in';
    const seededCollege = {
      id: 'col-iitb',
      name: 'Indian Institute of Technology Bombay',
      location: 'Mumbai, Maharashtra, India',
    };
    const seededDepartment = { id: 'dept-cse', name: 'CSE' };
    const seededDsa = { id: 'skill-DSA', name: 'DSA', normalizedName: 'dsa' };
    const seededWeb = { id: 'skill-WEB', name: 'WEB', normalizedName: 'web' };

    dbUser = null;
    dbUserSkills = [];
    dbColleges.clear();
    dbDepartments.clear();
    dbSkills.clear();
    dbColleges.set(seededCollege.id, seededCollege);
    dbDepartments.set(seededDepartment.id, seededDepartment);
    dbSkills.set(seededDsa.id, seededDsa);
    dbSkills.set(seededWeb.id, seededWeb);

    verifyToken.mockResolvedValue({ sub: clerkUserId, email, name: 'IITB Student' });
    jest.clearAllMocks();

    const longAvatarUrl = `data:image/webp;base64,${'A'.repeat(16384)}`;
    const payload = {
      name: 'IITB Student',
      gender: 'Female',
      college: 'Indian Institute of Technology Bombay',
      collegeLocation: 'Mumbai, Maharashtra, India',
      department: 'CSE',
      year: 2,
      teaches: ['DSA'],
      learns: ['WEB'],
      photoUrl: longAvatarUrl,
    };

    const firstRes = await request(app)
      .post('/api/user/register')
      .set('Authorization', 'Bearer valid_clerk_jwt_iitb')
      .send(payload);

    expect(firstRes.status).toBe(200);
    expect(firstRes.body.success).toBe(true);
    expect(firstRes.body.registered).toBe(true);
    expect(firstRes.body.user).toMatchObject({
      clerkUserId,
      college: 'Indian Institute of Technology Bombay',
      department: 'CSE',
      photoUrl: longAvatarUrl,
      teaches: ['DSA'],
      learns: ['WEB'],
      currentStreak: 1,
      longestStreak: 1,
      profileComplete: true,
    });

    // Verify transaction uses resilient wait/timeout options and ActivityDay is upserted
    expect(mockPrisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { maxWait: 10000, timeout: 15000 },
    );
    expect(mockPrisma.activityDay.upsert).toHaveBeenCalled();

    // Duplicate / retry submission must remain idempotent with 200 OK
    const retryRes = await request(app)
      .post('/api/user/register')
      .set('Authorization', 'Bearer valid_clerk_jwt_iitb')
      .send(payload);

    expect(retryRes.status).toBe(200);
    expect(retryRes.body.success).toBe(true);
    expect(retryRes.body.user.college).toBe('Indian Institute of Technology Bombay');
    expect(retryRes.body.user.department).toBe('CSE');
    expect(retryRes.body.user.photoUrl).toBe(longAvatarUrl);
    expect(retryRes.body.user.teaches).toEqual(['DSA']);
    expect(retryRes.body.user.learns).toEqual(['WEB']);
  });

  it('Test 9: Recovers from P2002 race on College/Department/Skill create outside $transaction and enforces 2MB avatar limit', async () => {
    const clerkUserId = 'user_test_p2002_recovery_5000';
    const email = 'race.lookup@iitb.ac.in';
    const seededCollege = {
      id: 'col-iitb',
      name: 'Indian Institute of Technology Bombay',
      location: 'Mumbai, Maharashtra, India',
    };
    const seededDepartment = { id: 'dept-cse', name: 'CSE' };
    const seededDsa = { id: 'skill-DSA', name: 'DSA', normalizedName: 'dsa' };
    const seededWeb = { id: 'skill-WEB', name: 'WEB', normalizedName: 'web' };

    dbUser = null;
    dbUserSkills = [];
    dbColleges.clear();
    dbDepartments.clear();
    dbSkills.clear();
    dbColleges.set(seededCollege.id, seededCollege);
    dbDepartments.set(seededDepartment.id, seededDepartment);
    dbSkills.set(seededDsa.id, seededDsa);
    dbSkills.set(seededWeb.id, seededWeb);

    verifyToken.mockResolvedValue({ sub: clerkUserId, email, name: 'Recovery Student' });

    // Simulate findFirst missing on initial lookup so create() throws P2002, then re-fetch succeeds
    const defaultCollegeFindFirst = mockPrisma.college.findFirst.getMockImplementation();
    const defaultDeptFindFirst = mockPrisma.department.findFirst.getMockImplementation();
    const defaultSkillFindFirst = mockPrisma.skill.findFirst.getMockImplementation();

    let collegeCalls = 0;
    mockPrisma.college.findFirst.mockImplementation(async (args) => {
      collegeCalls += 1;
      if (collegeCalls === 1) return null;
      return defaultCollegeFindFirst(args);
    });

    let deptCalls = 0;
    mockPrisma.department.findFirst.mockImplementation(async (args) => {
      deptCalls += 1;
      if (deptCalls === 1) return null;
      return defaultDeptFindFirst(args);
    });

    const missedSkills = new Set();
    mockPrisma.skill.findFirst.mockImplementation(async (args) => {
      const cond = args?.where?.OR?.[0];
      const key = String(cond?.name?.equals || cond?.name || '').toLowerCase();
      if (key && !missedSkills.has(key)) {
        missedSkills.add(key);
        return null;
      }
      return defaultSkillFindFirst(args);
    });

    try {
      const res = await request(app)
        .post('/api/user/register')
        .set('Authorization', 'Bearer valid_clerk_jwt_recovery')
        .send({
          name: 'Recovery Student',
          college: 'Indian Institute of Technology Bombay',
          collegeLocation: 'Mumbai, Maharashtra, India',
          department: 'CSE',
          year: 3,
          teaches: ['DSA'],
          learns: ['WEB'],
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.user.college).toBe('Indian Institute of Technology Bombay');
      expect(res.body.user.department).toBe('CSE');
      expect(res.body.user.teaches).toEqual(['DSA']);
      expect(res.body.user.learns).toEqual(['WEB']);

      // Oversized base64 avatar (> 2MB) returns clear 413 error instead of DB P2000 crash
      const oversizedAvatar = `data:image/webp;base64,${'B'.repeat(2 * 1024 * 1024 + 64)}`;
      const tooLargeRes = await request(app)
        .post('/api/user/register')
        .set('Authorization', 'Bearer valid_clerk_jwt_recovery')
        .send({
          name: 'Recovery Student',
          college: 'Indian Institute of Technology Bombay',
          department: 'CSE',
          photoUrl: oversizedAvatar,
        });

      expect(tooLargeRes.status).toBe(413);
      expect(tooLargeRes.body.success).toBe(false);
      expect(tooLargeRes.body.error).toContain('2 MB');
    } finally {
      mockPrisma.college.findFirst.mockImplementation(defaultCollegeFindFirst);
      mockPrisma.department.findFirst.mockImplementation(defaultDeptFindFirst);
      mockPrisma.skill.findFirst.mockImplementation(defaultSkillFindFirst);
    }
  });

  it('Test 10: globalErrorHandler exposes real Prisma diagnostics for P2002, P2000, P2028, and never hides errors behind "Database operation failed."', async () => {
    const errorApp = express();
    errorApp.get('/err/p2002', (_req, _res, next) => {
      next(Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['email'] } }));
    });
    errorApp.get('/err/p2000', (_req, _res, next) => {
      next(Object.assign(new Error('Value too long'), { code: 'P2000', meta: { column_name: 'photoUrl' } }));
    });
    errorApp.get('/err/p2028', (_req, _res, next) => {
      next(Object.assign(new Error('Transaction API error'), { code: 'P2028' }));
    });
    errorApp.get('/err/other', (_req, _res, next) => {
      next(Object.assign(new Error('Other prisma failure'), { code: 'P2011', meta: { cause: 'Null constraint on name' } }));
    });
    errorApp.use(globalErrorHandler);

    const [r2002, r2000, r2028, rOther] = await Promise.all([
      request(errorApp).get('/err/p2002'),
      request(errorApp).get('/err/p2000'),
      request(errorApp).get('/err/p2028'),
      request(errorApp).get('/err/other'),
    ]);

    expect(r2002.status).toBe(409);
    expect(r2002.body.error).toBe('Duplicate record conflict on email');

    expect(r2000.status).toBe(400);
    expect(r2000.body.error).toBe('Input value is too long for photoUrl');

    expect(r2028.status).toBe(503);
    expect(r2028.body.error).toBe('Database transaction timed out, please retry');

    expect(rOther.status).toBe(400);
    expect(rOther.body.error).not.toBe('Database operation failed.');
    expect(rOther.body.error).toContain('P2011');
  });

  it('Test 10: Social profile handles persist through register, sync and profile update, and can be cleared', async () => {
    const clerkUserId = 'user_test_social_6000';
    dbUser = null;
    dbUserSkills = [];
    verifyToken.mockResolvedValue({ sub: clerkUserId, email: 'social@hitech.edu', name: 'Social Student' });

    const send = (method, path, body) => request(app)[method](path)
      .set('Authorization', 'Bearer valid_clerk_jwt_social')
      .send(body);

    const registered = await send('post', '/api/user/register', {
      name: 'Social Student',
      college: 'HiTech',
      department: 'CSE',
      teaches: ['DSA'],
      learns: ['WEB'],
      linkedinUsername: '  jane-doe ',
      githubUsername: '@janedoe',
      leetcodeUsername: 'jane_lc',
      codeforcesUsername: '',
    });
    const saved = {
      linkedinUsername: 'jane-doe',
      githubUsername: 'janedoe',
      leetcodeUsername: 'jane_lc',
      codeforcesUsername: '',
      codechefUsername: '',
    };
    expect(registered.status).toBe(200);
    expect(registered.body.user).toMatchObject(saved);
    expect(dbUser.codeforcesUsername).toBeNull();

    // Both "me" endpoints and the profile page return what was saved
    for (const path of ['/api/auth/me', '/api/user/me']) {
      const me = await send('get', path);
      expect(me.body.user).toMatchObject(saved);
    }
    const profile = await send('get', `/api/user/${clerkUserId}/profile`);
    expect(profile.body.data.user).toMatchObject(saved);

    // Empty and invalid values clear a handle without failing the rest of the update
    const updated = await send('put', '/api/user/profile', {
      name: 'Jane Doe',
      linkedinUsername: '',
      githubUsername: { not: 'a string' },
      leetcodeUsername: 'x'.repeat(201),
      codechefUsername: 'jane_cc',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({
      name: 'Jane Doe',
      linkedinUsername: '',
      githubUsername: '',
      leetcodeUsername: '',
      codechefUsername: 'jane_cc',
    });

    // Handles that are not sent are kept
    const synced = await send('post', '/api/user/sync', { githubUsername: 'janedoe2' });
    expect(synced.status).toBe(200);
    expect(synced.body.user).toMatchObject({ githubUsername: 'janedoe2', codechefUsername: 'jane_cc' });
  });
});
