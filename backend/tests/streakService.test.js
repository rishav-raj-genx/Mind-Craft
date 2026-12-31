const USER_ID = '11111111-1111-4111-8111-111111111111';
const CLERK_ID = 'clerk_user_streak_1';

const dbActivityDays = new Map();

const mockPrisma = {
  user: {
    findFirst: jest.fn(async () => ({ id: USER_ID, clerkUserId: CLERK_ID })),
    findUnique: jest.fn(async () => ({ id: USER_ID, clerkUserId: CLERK_ID })),
    update: jest.fn(async () => ({})),
  },
  activityDay: {
    findMany: jest.fn(async ({ where }) => Array.from(dbActivityDays.values())
      .filter((row) => row.userId === where.userId)
      .sort((a, b) => a.activityDate - b.activityDate)),
    findUnique: jest.fn(async ({ where }) => {
      const key = `${where.userId_activityDate.userId}:${where.userId_activityDate.activityDate.toISOString().slice(0, 10)}`;
      return dbActivityDays.get(key) || null;
    }),
    upsert: jest.fn(async ({ where, create, update }) => {
      const dateIso = where.userId_activityDate.activityDate.toISOString().slice(0, 10);
      const key = `${where.userId_activityDate.userId}:${dateIso}`;
      const existing = dbActivityDays.get(key);
      if (existing) {
        const nextTypes = update?.activityTypes?.set ?? existing.activityTypes;
        const updated = { ...existing, activityTypes: nextTypes };
        dbActivityDays.set(key, updated);
        return updated;
      }
      const created = { ...create };
      dbActivityDays.set(key, created);
      return created;
    }),
  },
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
}));

const { toIstActivityDate } = require('../src/utils/istDate');
const streakService = require('../src/services/streakService');
const prismaStreakService = require('../src/services/prismaStreakService');

function seedActiveDay(dateStr, activityTypes = ['app_open']) {
  dbActivityDays.set(`${USER_ID}:${dateStr}`, {
    userId: USER_ID,
    activityDate: toIstActivityDate(dateStr),
    activityTypes,
  });
}

describe('streakService freeze shield persistence and badge progress consistency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    dbActivityDays.clear();
  });

  it('persists consumed freeze shields across subsequent days and prevents infinite reuse', async () => {
    // Active Nov 23 and Nov 24, missed Nov 25, checked in Nov 26
    seedActiveDay('2026-11-23');
    seedActiveDay('2026-11-24');
    seedActiveDay('2026-11-26');

    const day4 = new Date('2026-11-26T12:00:00Z');
    const first = await streakService.calculateStreak(CLERK_ID, { now: day4 });

    expect(first.streakFreezes).toBe(1);
    expect(first.currentStreak).toBe(3);
    expect(first.totalActiveDays).toBe(3);
    expect(dbActivityDays.get(`${USER_ID}:2026-11-25`)).toMatchObject({
      activityTypes: [streakService.FREEZE_ACTIVITY_TYPE],
    });

    // Repeated call on the same day must be idempotent and keep shield count at 1
    const repeat = await streakService.calculateStreak(CLERK_ID, { now: day4 });
    expect(repeat.streakFreezes).toBe(1);
    expect(repeat.currentStreak).toBe(3);
    expect(repeat.totalActiveDays).toBe(3);

    // Subsequent active day (Nov 27) keeps the consumed shield decremented
    seedActiveDay('2026-11-27');
    const day5 = new Date('2026-11-27T12:00:00Z');
    const nextDay = await streakService.calculateStreak(CLERK_ID, { now: day5 });
    expect(nextDay.streakFreezes).toBe(1);
    expect(nextDay.currentStreak).toBe(4);
    expect(nextDay.totalActiveDays).toBe(4);

    // Missed Nov 28, active Nov 29 -> consumes second shield (0 left)
    seedActiveDay('2026-11-29');
    const day7 = new Date('2026-11-29T12:00:00Z');
    const secondGap = await streakService.calculateStreak(CLERK_ID, { now: day7 });
    expect(secondGap.streakFreezes).toBe(0);
    expect(secondGap.currentStreak).toBe(5);
    expect(secondGap.totalActiveDays).toBe(5);
    expect(dbActivityDays.get(`${USER_ID}:2026-11-28`)).toMatchObject({
      activityTypes: [streakService.FREEZE_ACTIVITY_TYPE],
    });

    // Missed Nov 30, active Dec 1 -> no shields left, streak resets to 1
    seedActiveDay('2026-12-01');
    const day9 = new Date('2026-12-01T12:00:00Z');
    const exhausted = await streakService.calculateStreak(CLERK_ID, { now: day9 });
    expect(exhausted.streakFreezes).toBe(0);
    expect(exhausted.currentStreak).toBe(1);
    expect(dbActivityDays.get(`${USER_ID}:2026-11-30`)).toBeUndefined();
  });

  it('does not consume a shield on consecutive missed days after a persisted freeze', async () => {
    seedActiveDay('2026-11-23');
    seedActiveDay('2026-11-24');

    // Day 4 inactive, yesterday (Nov 25) is frozen -> consumes 1 shield
    const day4 = new Date('2026-11-26T12:00:00Z');
    const frozen = await streakService.calculateStreak(CLERK_ID, { now: day4 });
    expect(frozen.streakFreezes).toBe(1);
    expect(frozen.currentStreak).toBe(2);

    // Day 5 still inactive -> N-2 is only a freeze marker, so no second shield is deducted
    const day5 = new Date('2026-11-27T12:00:00Z');
    const dormant = await streakService.calculateStreak(CLERK_ID, { now: day5 });
    expect(dormant.streakFreezes).toBe(1);
    expect(dormant.currentStreak).toBe(0);
    expect(dbActivityDays.get(`${USER_ID}:2026-11-26`)).toBeUndefined();
  });

  it('reverts shield consumption in memory when persisting the freeze day fails', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    seedActiveDay('2026-11-23');
    seedActiveDay('2026-11-24');
    seedActiveDay('2026-11-26');
    mockPrisma.activityDay.upsert.mockRejectedValueOnce(new Error('DB write failed'));

    const res = await streakService.calculateStreak(CLERK_ID, {
      now: new Date('2026-11-26T12:00:00Z'),
    });

    expect(res.streakFreezes).toBe(2);
    expect(res.currentStreak).toBe(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('excludes freeze-only ActivityDay rows from prismaStreakService totals', async () => {
    seedActiveDay('2026-11-24');
    seedActiveDay('2026-11-25', [streakService.FREEZE_ACTIVITY_TYPE]);
    seedActiveDay('2026-11-26');

    const res = await prismaStreakService.getUserStreak(USER_ID, {
      now: new Date('2026-11-26T12:00:00Z'),
    });
    expect(res.totalActiveDays).toBe(2);
    expect(res.longestStreak).toBe(1);
    expect(res.currentStreak).toBe(1);
  });

  it('keeps computeBadges progress non-negative and aligned with currentStreak when currentStreak < longestStreak', () => {
    // longestStreak=10 earns 3-day and 7-day badges; next unearned badge is 14-day
    const rebuilt = streakService.computeBadges(2, 10, 12);
    expect(rebuilt.earned.map((b) => b.days)).toEqual([3, 7]);
    expect(rebuilt.next.days).toBe(14);
    expect(rebuilt.daysToNext).toBe(12);
    expect(rebuilt.progress).toBe(Math.round((2 / 14) * 100));

    const reset = streakService.computeBadges(0, 10, 10);
    expect(reset.earned.map((b) => b.days)).toEqual([3, 7]);
    expect(reset.next.days).toBe(14);
    expect(reset.daysToNext).toBe(14);
    expect(reset.progress).toBe(0);

    const active = streakService.computeBadges(10, 10, 10);
    expect(active.next.days).toBe(14);
    expect(active.daysToNext).toBe(4);
    expect(active.progress).toBe(Math.round((10 / 14) * 100));

    const maxed = streakService.computeBadges(100, 100, 100);
    expect(maxed.next).toBeNull();
    expect(maxed.daysToNext).toBe(0);
    expect(maxed.progress).toBe(100);
  });

  it('skips prisma.user.update when calculated streak counters match the loaded user', async () => {
    seedActiveDay('2026-11-25');
    seedActiveDay('2026-11-26');
    const unchangedUser = {
      id: USER_ID,
      clerkUserId: CLERK_ID,
      currentStreak: 2,
      longestStreak: 2,
      totalActiveDays: 2,
    };

    const res = await streakService.calculateStreak(CLERK_ID, {
      user: unchangedUser,
      now: new Date('2026-11-26T12:00:00Z'),
    });

    expect(res.currentStreak).toBe(2);
    expect(res.longestStreak).toBe(2);
    expect(res.totalActiveDays).toBe(2);
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('runs prisma.user.update when any calculated streak counter differs from loaded user', async () => {
    seedActiveDay('2026-11-25');
    seedActiveDay('2026-11-26');
    const staleUser = {
      id: USER_ID,
      clerkUserId: CLERK_ID,
      currentStreak: 1,
      longestStreak: 1,
      totalActiveDays: 1,
    };

    await streakService.calculateStreak(CLERK_ID, {
      user: staleUser,
      now: new Date('2026-11-26T12:00:00Z'),
    });

    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: {
        currentStreak: 2,
        longestStreak: 2,
        totalActiveDays: 2,
      },
    });
  });
});
