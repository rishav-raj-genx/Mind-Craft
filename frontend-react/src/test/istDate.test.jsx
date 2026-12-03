import { describe, it, expect } from 'vitest';
import { getIstDateString } from '../utils/istDate';

describe('Frontend IST Midnight (12:00 AM India Time) Date Boundary', () => {
  it('flips day at 12:00:00 AM IST (18:30:00 UTC)', () => {
    const beforeMidnightIst = new Date('2026-12-02T18:29:59.000Z'); // 23:59:59 IST Dec 2
    const atMidnightIst = new Date('2026-12-02T18:30:00.000Z');     // 00:00:00 IST Dec 3

    expect(getIstDateString(beforeMidnightIst)).toBe('2026-12-02');
    expect(getIstDateString(atMidnightIst)).toBe('2026-12-03');
  });
});
