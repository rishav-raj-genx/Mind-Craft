const { prisma } = require('../config/prisma');
const { getIstDateKey, toIstActivityDate } = require('../utils/istDate');

const FREEZE_ACTIVITY_TYPE = 'streak_freeze';

function isFreezeOnlyActivityTypes(types) {
  return Array.isArray(types)
    && types.length > 0
    && types.every((type) => type === FREEZE_ACTIVITY_TYPE);
}

/**
 * Returns the 7 IST date keys ending on `now`'s IST date inclusive ([today - 6 .. today]).
 * When invoked on Sunday 23:59 IST, this covers Monday through Sunday inclusive.
 */
function getAuditWeekDates(now = new Date()) {
  const today = toIstActivityDate(getIstDateKey(now));
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - (6 - index));
    return getIstDateKey(date);
  });
}

function getCurrentStreak(activeDates, now = new Date()) {
  const active = new Set(activeDates);
  const today = getIstDateKey(now);
  const yesterday = getIstDateKey(new Date(now.getTime() - 86400000));
  let current = active.has(today) ? today : (active.has(yesterday) ? yesterday : null);
  if (!current) return 0;

  let streak = 0;
  while (current && active.has(current)) {
    streak += 1;
    const previous = toIstActivityDate(current);
    previous.setUTCDate(previous.getUTCDate() - 1);
    current = getIstDateKey(previous);
  }
  return streak;
}

function getLongestStreak(activeDates) {
  const sorted = [...new Set(activeDates)].sort();
  let longest = 0;
  let current = 0;
  let previous;
  for (const value of sorted) {
    if (previous) {
      const difference = (toIstActivityDate(value) - toIstActivityDate(previous)) / 86400000;
      current = difference === 1 ? current + 1 : 1;
    } else {
      current = 1;
    }
    longest = Math.max(longest, current);
    previous = value;
  }
  return longest;
}

function calculateStreak(activeDates, now = new Date()) {
  const normalized = activeDates.map((value) => getIstDateKey(value));
  return {
    currentStreak: getCurrentStreak(normalized, now),
    longestStreak: getLongestStreak(normalized),
    totalActiveDays: new Set(normalized).size,
  };
}

async function getUserStreak(userId, { now = new Date(), days = 365 } = {}) {
  const cutoff = new Date(now.getTime() - days * 86400000);
  const rows = await prisma.activityDay.findMany({
    where: { userId, activityDate: { gte: cutoff } },
    select: { activityDate: true, activityTypes: true },
    orderBy: { activityDate: 'asc' },
  });
  const activeDates = rows
    .filter((row) => !isFreezeOnlyActivityTypes(row.activityTypes))
    .map((row) => row.activityDate);
  return calculateStreak(activeDates, now);
}

module.exports = {
  FREEZE_ACTIVITY_TYPE,
  isFreezeOnlyActivityTypes,
  calculateStreak,
  getAuditWeekDates,
  getUserStreak,
  getIstDateKey,
  toIstDateString: getIstDateKey,
};
