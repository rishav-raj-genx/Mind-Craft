import { describe, it, expect } from 'vitest';
import { getIstDateKey, getIstDateString } from '../utils/istDate';

describe('Frontend IST Midnight (12:00 AM India Time) Date Boundary', () => {
  it('flips day at 12:00:00 AM IST (18:30:00 UTC) and returns 2026-12-03 at 2:30 AM IST', () => {
    const beforeMidnightIst = new Date('2026-12-02T18:29:59.000Z'); // 23:59:59 IST Dec 2
    const atMidnightIst = new Date('2026-12-02T18:30:00.000Z');     // 00:00:00 IST Dec 3
    const earlyMorningIst = new Date('2026-12-02T21:00:00.000Z');   // 02:30:00 IST Dec 3

    expect(getIstDateKey(beforeMidnightIst)).toBe('2026-12-02');
    expect(getIstDateKey(atMidnightIst)).toBe('2026-12-03');
    expect(getIstDateKey(earlyMorningIst)).toBe('2026-12-03');
    expect(getIstDateString(earlyMorningIst)).toBe('2026-12-03');
  });
});
