const mockUserBadges = [];
const mockBadgesTable = {};

const mockUser = {
  id: '00000000-0000-0000-0000-000000000099',
  clerkUserId: 'clerk-badge-user',
  name: 'Badge Tester',
  currentStreak: 7,
  longestStreak: 7,
  mindTokens: 150,
  averageRating: 4.9,
};

const mockPrisma = {
  user: {
    findFirst: jest.fn(async ({ where = {} }) => {
      if (where.clerkUserId === mockUser.clerkUserId || where.id === mockUser.id) return mockUser;
      if (Array.isArray(where.OR)) {
        const hit = where.OR.some((c) => c.clerkUserId === mockUser.clerkUserId || c.id === mockUser.id);
        if (hit) return mockUser;
      }
      return null;
    }),
    findUnique: jest.fn(async () => mockUser),
    findMany: jest.fn(async () => [{ id: mockUser.id }]),
    update: jest.fn(async ({ data }) => ({ ...mockUser, ...data })),
  },
  tutoringSession: {
    findMany: jest.fn(async () => []),
  },
  doubtAnswer: {
    count: jest.fn(async () => 0),
  },
  badge: {
    upsert: jest.fn(async ({ where, create, update }) => {
      const existing = mockBadgesTable[where.id];
      const next = existing ? { ...existing, ...update } : { ...create };
      mockBadgesTable[where.id] = next;
      return next;
    }),
  },
  userBadge: {
    findMany: jest.fn(async ({ where }) => {
      return mockUserBadges
        .filter((ub) => ub.userId === where.userId)
        .map((ub) => ({
          ...ub,
          badge: mockBadgesTable[ub.badgeId] || { name: ub.badgeId, level: ub.metadata?.level || 1 },
        }));
    }),
    count: jest.fn(async ({ where }) => {
      return mockUserBadges.filter((ub) => {
        if (ub.userId !== where.userId) return false;
        if (where.badgeId && ub.badgeId !== where.badgeId) return false;
        const prefix = where.NOT?.auditWeek?.startsWith;
        if (prefix && typeof ub.auditWeek === 'string' && ub.auditWeek.startsWith(prefix)) return false;
        return true;
      }).length;
    }),
    upsert: jest.fn(async ({ where, create, update }) => {
      const key = where.userId_badgeId_auditWeek;
      const idx = mockUserBadges.findIndex(
        (ub) => ub.userId === key.userId && ub.badgeId === key.badgeId && ub.auditWeek === key.auditWeek,
      );
      if (idx >= 0) {
        mockUserBadges[idx] = { ...mockUserBadges[idx], ...update };
        return mockUserBadges[idx];
      }
      const created = {
        ...create,
        awardedAt: new Date(),
      };
      mockUserBadges.push(created);
      return created;
    }),
  },
  activityDay: {
    findMany: jest.fn(async () => []),
  },
  weeklyAuditRun: {
    upsert: jest.fn(async ({ create }) => ({
      id: 'run-1',
      status: 'RUNNING',
      lastUserId: null,
      ...create,
    })),
    update: jest.fn(async ({ data }) => ({ id: 'run-1', ...data })),
  },
  tokenTransaction: {
    findUnique: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: 'tx-weekly-1', ...data })),
  },
  $transaction: jest.fn(async (cb) => {
    if (typeof cb === 'function') return cb(mockPrisma);
    return Promise.all(cb);
  }),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/services/streakCalculator', () => ({
  calculateStreak: jest.fn(async () => ({
    currentStreak: 7,
    longestStreak: 7,
  })),
}));

const {
  calculateBadges,
  recordBadgeEarned,
  getBadgeHistory,
  BADGE_DEFINITIONS,
} = require('../src/services/badgeCalculator');
const { awardWeeklyReward, runWeeklyAudit, BONUS_TOKENS } = require('../src/services/weeklyWarriorService');
const { getAuditWeekDates } = require('../src/services/prismaStreakService');

const SEEDED_BADGE_IDS = [
  'first_step',
  'weekly_warrior',
  '7_day_streak',
  'spark_starter',
  'fortnight_focus',
  'monthly_master',
  'discipline_king',
  'century_legend',
  'master_tutor',
  'streak_champion',
  'session_pro',
  'study_scholar',
  'dsa_master',
  'late_night_learner',
  'problem_solver',
  'helpful_peer',
  'mentor',
  'top_rated',
  'social_butterfly',
  'wealthy_mind',
];

describe('20-Badge Inventory Alignment & UserBadge Persistence', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserBadges.length = 0;
    Object.keys(mockBadgesTable).forEach((k) => delete mockBadgesTable[k]);
  });

  it('has valid definitions for all 20 seeded badges', () => {
    expect(BADGE_DEFINITIONS).toHaveLength(20);

    const definedIds = BADGE_DEFINITIONS.map((b) => b.id);
    for (const expectedId of SEEDED_BADGE_IDS) {
      expect(definedIds).toContain(expectedId);
    }

    for (const def of BADGE_DEFINITIONS) {
      expect(typeof def.id).toBe('string');
      expect(typeof def.name).toBe('string');
      expect(typeof def.emoji).toBe('string');
      expect(typeof def.description).toBe('string');
      expect(typeof def.metric).toBe('string');
      expect(Array.isArray(def.thresholds)).toBe(true);
      expect(def.thresholds.length).toBeGreaterThan(0);
    }
  });

  it('persists newly unlocked badges into UserBadge and surfaces them in getBadgeHistory', async () => {
    const result = await calculateBadges('clerk-badge-user');

    expect(result.badges).toHaveLength(20);
    expect(result.totalEarned).toBeGreaterThanOrEqual(4); // streak_champion, spark_starter, 7_day_streak, wealthy_mind
    expect(result.earnedCount).toBe(result.earnedBadges.length);
    expect(result.totalEarned).toBe(result.earnedBadges.length);

    expect(mockPrisma.userBadge.upsert).toHaveBeenCalled();

    const history = await getBadgeHistory(mockUser.id);
    const earnedIds = history.map((h) => h.badgeId);
    expect(earnedIds).toContain('spark_starter');
    expect(earnedIds).toContain('7_day_streak');
    expect(earnedIds).toContain('streak_champion');
    expect(earnedIds).toContain('wealthy_mind');
    expect(result.badgeHistory).toEqual(history);
  });

  it('counts rated sessions beyond the 20-session history limit for Top Rated level 4', async () => {
    const sessions = Array.from({ length: 30 }, (_, index) => {
      const learnerId = `learner-${index + 1}`;
      return {
        id: `session-${index + 1}`,
        teacherId: mockUser.id,
        learnerId,
        status: 'COMPLETED',
        scheduledFor: new Date(`2026-12-${String(20 - Math.floor(index / 10)).padStart(2, '0')}T10:00:00.000Z`),
        title: 'Tutoring session',
        duration: 60,
        completionKey: JSON.stringify({ [`learner_${learnerId}`]: { rating: 5 } }),
      };
    });
    mockPrisma.tutoringSession.findMany.mockResolvedValueOnce(sessions);

    const result = await calculateBadges('clerk-badge-user', { persist: false });
    const topRated = result.badges.find((badge) => badge.id === 'top_rated');

    expect(result.metrics.ratedSessions).toBe(30);
    expect(topRated).toMatchObject({ level: 4, currentValue: 30, isMaxed: true });
    expect(result.sessionHistory).toHaveLength(20);
  });

  it('recordBadgeEarned creates a UserBadge record accessible via getBadgeHistory', async () => {
    const ok = await recordBadgeEarned('clerk-badge-user', 'master_tutor', 'Master Tutor', 2);
    expect(ok).toBe(true);

    const history = await getBadgeHistory(mockUser.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      badgeId: 'master_tutor',
      badgeName: 'Master Tutor',
      level: 2,
    });
  });

  it('weeklyWarriorService.runWeeklyAudit awards weekly_warrior badge and bonus tokens for perfect 7-day week', async () => {
    const weekDates = [
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ];
    mockPrisma.activityDay.findMany.mockResolvedValueOnce(
      weekDates.map((d) => ({ activityDate: new Date(`${d}T00:00:00.000Z`) })),
    );
    mockPrisma.user.findMany
      .mockResolvedValueOnce([{ id: mockUser.id }])
      .mockResolvedValueOnce([]);

    const runResult = await runWeeklyAudit({ weekDates, weekKey: `${weekDates[0]}_${weekDates[6]}` });

    expect(runResult.status).toBe('COMPLETED');
    expect(mockPrisma.userBadge.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: mockUser.id,
          badgeId: 'weekly_warrior',
        }),
      }),
    );
    expect(mockPrisma.tokenTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: mockUser.id,
          amount: BONUS_TOKENS,
          reason: 'weekly_warrior_bonus',
        }),
      }),
    );
  });

  it('getAuditWeekDates covers Monday through Sunday inclusive at Sunday 23:59 IST', () => {
    // 2026-11-22 23:59:00 IST === 2026-11-22T18:29:00.000Z (Sunday)
    const sundayLateIst = new Date('2026-11-22T18:29:00.000Z');
    expect(getAuditWeekDates(sundayLateIst)).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
  });

  it('awardWeeklyReward preserves >365-day longestStreak and totalActiveDays without cutoff', async () => {
    const weekDates = [
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ];
    // 20 consecutive days over 400 days ago + 7 days in the current audit week
    const oldRun = Array.from({ length: 20 }, (_, i) => {
      const day = String(i + 1).padStart(2, '0');
      return { activityDate: new Date(`2025-10-${day}T00:00:00.000Z`), activityTypes: ['app_open'] };
    });
    const recentRun = weekDates.map((d) => ({
      activityDate: new Date(`${d}T00:00:00.000Z`),
      activityTypes: ['app_open'],
    }));
    mockPrisma.activityDay.findMany.mockResolvedValueOnce([...oldRun, ...recentRun]);
    mockPrisma.user.findUnique.mockResolvedValueOnce({ longestStreak: 25, totalActiveDays: 40 });

    const res = await awardWeeklyReward({
      userId: mockUser.id,
      weekKey: `${weekDates[0]}_${weekDates[6]}`,
      weekDates,
      auditRunId: 'run-history',
    });

    expect(res.perfect).toBe(true);
    // Query must not apply a 365-day gte cutoff
    const queryWhere = mockPrisma.activityDay.findMany.mock.calls[0][0].where;
    expect(queryWhere.activityDate.gte).toBeUndefined();
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: mockUser.id },
        data: {
          currentStreak: 7,
          longestStreak: 25,
          totalActiveDays: 40,
        },
      }),
    );
  });

  it('awardWeeklyReward preserves shield-protected currentStreak instead of resetting to 0', async () => {
    const weekDates = [
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ];
    // Active Mon-Fri, freeze marker on Saturday, inactive Sunday
    mockPrisma.activityDay.findMany.mockResolvedValueOnce([
      { activityDate: new Date('2026-11-16T00:00:00.000Z'), activityTypes: ['app_open'] },
      { activityDate: new Date('2026-11-17T00:00:00.000Z'), activityTypes: ['app_open'] },
      { activityDate: new Date('2026-11-18T00:00:00.000Z'), activityTypes: ['app_open'] },
      { activityDate: new Date('2026-11-19T00:00:00.000Z'), activityTypes: ['app_open'] },
      { activityDate: new Date('2026-11-20T00:00:00.000Z'), activityTypes: ['app_open'] },
      { activityDate: new Date('2026-11-21T00:00:00.000Z'), activityTypes: ['streak_freeze'] },
    ]);
    mockPrisma.user.findUnique.mockResolvedValueOnce({ longestStreak: 5, totalActiveDays: 5 });

    const res = await awardWeeklyReward({
      userId: mockUser.id,
      weekKey: `${weekDates[0]}_${weekDates[6]}`,
      weekDates,
      auditRunId: 'run-shield',
    });

    expect(res.perfect).toBe(false);
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: mockUser.id },
        data: {
          currentStreak: 5,
          longestStreak: 5,
          totalActiveDays: 5,
        },
      }),
    );
  });
  it('counts distinct weekly_warrior audit weeks so levels 2 and 3 are reachable', async () => {
    const seedWeeks = (count) => {
      mockUserBadges.length = 0;
      for (let i = 0; i < count; i += 1) {
        mockUserBadges.push({
          userId: mockUser.id,
          badgeId: 'weekly_warrior',
          auditWeek: `2026-W${String(i + 1).padStart(2, '0')}`,
          metadata: { level: 1 },
          awardedAt: new Date(),
        });
      }
      // Synthetic tier rows from recordBadgeEarned must not double-count.
      mockUserBadges.push(
        { userId: mockUser.id, badgeId: 'weekly_warrior', auditWeek: 'tier_lv1', metadata: { level: 1 }, awardedAt: new Date() },
        { userId: mockUser.id, badgeId: 'weekly_warrior', auditWeek: 'tier_lv2', metadata: { level: 2 }, awardedAt: new Date() },
      );
    };

    seedWeeks(4);
    let result = await calculateBadges('clerk-badge-user', { persist: false });
    expect(result.metrics.weeklyWarriorCount).toBe(4);
    expect(result.badges.find((b) => b.id === 'weekly_warrior')).toMatchObject({ level: 2, currentValue: 4 });

    seedWeeks(12);
    result = await calculateBadges('clerk-badge-user', { persist: false });
    expect(result.metrics.weeklyWarriorCount).toBe(12);
    expect(result.badges.find((b) => b.id === 'weekly_warrior')).toMatchObject({ level: 3, currentValue: 12, isMaxed: true });

    // Display history stays deduplicated to one weekly_warrior entry.
    const history = await getBadgeHistory(mockUser.id);
    expect(history.filter((h) => h.badgeId === 'weekly_warrior')).toHaveLength(1);
  });

});
