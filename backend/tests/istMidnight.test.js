const { toIstDateString, getIstDayOfWeek } = require('../src/utils/istDate');
const streakService = require('../src/services/streakService');

describe('IST Midnight (12:00 AM Asia/Kolkata) Day Boundary', () => {
  it('treats 23:59:59 IST (18:29:59 UTC) as current day and 00:00:00 IST (18:30:00 UTC) as next day', () => {
    const beforeMidnightIst = new Date('2026-12-02T18:29:59.000Z'); // 2026-12-02 23:59:59 IST
    const atMidnightIst = new Date('2026-12-02T18:30:00.000Z');     // 2026-12-03 00:00:00 IST

    expect(toIstDateString(beforeMidnightIst)).toBe('2026-12-02');
    expect(toIstDateString(atMidnightIst)).toBe('2026-12-03');
    expect(streakService.toDateString(beforeMidnightIst)).toBe('2026-12-02');
    expect(streakService.toDateString(atMidnightIst)).toBe('2026-12-03');

    // 2026-12-02 is Wednesday (3), 2026-12-03 is Thursday (4)
    expect(getIstDayOfWeek(beforeMidnightIst)).toBe(3);
    expect(getIstDayOfWeek(atMidnightIst)).toBe(4);
  });

  it('computes active streak and consistency grid aligned to 12:00 AM IST', () => {
    const atMidnightIst = new Date('2026-12-02T18:30:00.000Z'); // 2026-12-03 00:00:00 IST
    const activeDates = new Set(['2026-12-02', '2026-12-03']);

    const { currentStreak } = streakService.computeCurrentStreakWithShields(activeDates, atMidnightIst, 2);
    expect(currentStreak).toBe(2);

    const grid = streakService.buildConsistencyGrid(activeDates, atMidnightIst);
    expect(grid[grid.length - 1]).toMatchObject({
      date: '2026-12-03',
      active: true,
      dayOfWeek: 4, // Thursday in IST
    });
  });
});
