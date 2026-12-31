/**
 * streakService.js — Daily Consistency Streak Service
 *
 * Tracks user daily check-in activity, computes streaks without arbitrary cutoffs,
 * and handles freeze shield consumption accurately.
 */

const { prisma } = require('../config/prisma');
const { resolveUser } = require('../utils/userResolver');
const { getIstDateKey, getIstDayOfWeek, toIstActivityDate } = require('../utils/istDate');
const { FREEZE_ACTIVITY_TYPE, isFreezeOnlyActivityTypes } = require('./prismaStreakService');
const { invalidateProfileCache } = require('./profileCache');
const { invalidateAuthUserCache } = require('./authUserCache');

const BADGE_MILESTONES = [
  { days: 3, name: 'Spark Starter', emoji: '🌱', icon: 'Sprout', level: 1, freezeReward: 1 },
  { days: 7, name: 'Week Warrior', emoji: '⚡', icon: 'Zap', level: 2, freezeReward: 1 },
  { days: 14, name: 'Fortnight Focus', emoji: '🔥', icon: 'Flame', level: 3, freezeReward: 1 },
  { days: 30, name: 'Monthly Master', emoji: '🏆', icon: 'Trophy', level: 4, freezeReward: 1 },
  { days: 60, name: 'Discipline King', emoji: '💎', icon: 'Diamond', level: 5, freezeReward: 1 },
  { days: 100, name: 'Century Legend', emoji: '👑', icon: 'Crown', level: 6, freezeReward: 2 },
];

function toDateString(date = new Date()) {
  return getIstDateKey(date);
}

async function recordCheckIn(uid, now = new Date(), options = {}) {
  const user = options.user || await resolveUser(uid);
  if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

  const dateStr = getIstDateKey(now);
  const activityDate = toIstActivityDate(dateStr);
  const existing = await prisma.activityDay.findUnique({
    where: { userId_activityDate: { userId: user.id, activityDate } },
    select: { activityTypes: true },
  });

  const activityTypes = Array.from(new Set([...(existing?.activityTypes || []), 'app_open']));
  await prisma.activityDay.upsert({
    where: { userId_activityDate: { userId: user.id, activityDate } },
    update: { activityTypes: { set: activityTypes } },
    create: { userId: user.id, activityDate, activityTypes },
  });

  if (!existing && typeof invalidateProfileCache === 'function') {
    await invalidateProfileCache(user.id);
  }

  return { alreadyCheckedIn: Boolean(existing), dateKey: dateStr };
}

async function calculateStreak(uid, options = {}) {
  const user = options.user || await resolveUser(uid);
  if (!user) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      activeDates: [],
      grid: [],
      badges: [],
      streakFreezes: 0,
      totalActiveDays: 0,
    };
  }

  const now = options.now instanceof Date ? options.now : new Date();
  // Track true continuous daily activity without artificial 90-day reset floor
  const rows = await prisma.activityDay.findMany({
    where: { userId: user.id },
    select: { activityDate: true, activityTypes: true },
    orderBy: { activityDate: 'asc' },
  });

  const dayMap = new Map();
  const frozenDateSet = new Set();
  for (const row of rows) {
    const date = getIstDateKey(row.activityDate);
    const types = Array.isArray(row.activityTypes) ? row.activityTypes : [];
    if (isFreezeOnlyActivityTypes(types)) {
      if (!dayMap.has(date)) frozenDateSet.add(date);
      continue;
    }
    frozenDateSet.delete(date);
    const nonFreezeTypes = types.filter((type) => type !== FREEZE_ACTIVITY_TYPE);
    const existingDay = dayMap.get(date);
    if (existingDay) {
      const mergedTypes = Array.from(new Set([...existingDay.activityTypes, ...nonFreezeTypes]));
      existingDay.activityTypes = mergedTypes;
      existingDay.count = mergedTypes.length > 0 ? mergedTypes.length : existingDay.count;
    } else {
      dayMap.set(date, {
        date,
        count: nonFreezeTypes.length > 0 ? nonFreezeTypes.length : 1,
        activityTypes: nonFreezeTypes,
      });
    }
  }
  const activityDays = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  const activeDates = activityDays.map((a) => a.date);
  const activeDateSet = new Set(activeDates);
  const longestStreak = computeLongestStreak(activeDates);
  const totalActiveDays = activeDates.length;
  const earnedStreakFreezes = computeStreakFreezes(longestStreak);
  const availableStreakFreezes = Math.max(0, earnedStreakFreezes - frozenDateSet.size);

  let { currentStreak, streakFreezes, consumedFreezeDate } = computeCurrentStreakWithShields(
    activeDateSet,
    now,
    availableStreakFreezes,
    frozenDateSet,
  );

  if (consumedFreezeDate && typeof prisma.activityDay?.upsert === 'function') {
    const freezeDate = toIstActivityDate(consumedFreezeDate);
    try {
      await prisma.activityDay.upsert({
        where: { userId_activityDate: { userId: user.id, activityDate: freezeDate } },
        update: {},
        create: {
          userId: user.id,
          activityDate: freezeDate,
          activityTypes: [FREEZE_ACTIVITY_TYPE],
        },
      });
      frozenDateSet.add(consumedFreezeDate);
    } catch (err) {
      console.warn('[StreakService] Failed to persist freeze shield consumption:', err?.message || err);
      ({ currentStreak } = computeCurrentStreakWithShields(activeDateSet, now, 0, frozenDateSet));
      streakFreezes = availableStreakFreezes;
    }
  }

  const effectiveLongest = Math.max(longestStreak, currentStreak);
  const grid = buildConsistencyGrid(activeDateSet, now);
  const badges = computeBadges(currentStreak, effectiveLongest, totalActiveDays);

  // Sync latest streak to User record only when counters changed
  const hasStreakChanged =
    user.currentStreak !== currentStreak ||
    user.longestStreak !== effectiveLongest ||
    user.totalActiveDays !== totalActiveDays;

  if (hasStreakChanged) {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        currentStreak,
        longestStreak: effectiveLongest,
        totalActiveDays,
      },
    }).catch(() => { });
    if (typeof invalidateProfileCache === 'function') {
      await invalidateProfileCache(user.id);
    }
    if (typeof invalidateAuthUserCache === 'function') {
      await invalidateAuthUserCache(user.clerkUserId);
    }
  }

  return {
    currentStreak,
    longestStreak: effectiveLongest,
    activeDates,
    activityDays,
    recentActiveDates: getLast35ActiveDates(activeDateSet, now),
    grid,
    badges,
    streakFreezes,
    totalActiveDays,
  };
}

function computeStreakFreezes(longestStreak) {
  let freezes = 2;
  for (const milestone of BADGE_MILESTONES) {
    if (longestStreak >= milestone.days) {
      freezes += milestone.freezeReward;
    }
  }
  return freezes;
}

function countConsecutive(activeDateSet, startDateStr, frozenDateSet = new Set()) {
  let count = 0;
  const current = new Date(startDateStr + 'T00:00:00Z');
  while (true) {
    const dateStr = toDateString(current);
    if (activeDateSet.has(dateStr)) {
      count++;
    } else if (!frozenDateSet.has(dateStr)) {
      break;
    }
    current.setUTCDate(current.getUTCDate() - 1);
  }
  return count;
}

/**
 * Computes current streak with accurate freeze shield deduction:
 * Only deducts a shield if user was active on day N-2, inactive and unfrozen on N-1, and has shields > 0.
 * Previously persisted freeze dates bridge gaps without consuming additional shields.
 */
function computeCurrentStreakWithShields(activeDateSet, now, initialFreezes = 2, frozenDateSet = new Set()) {
  const today = toDateString(now);
  const yesterday = toDateString(new Date(now.getTime() - 86400000));
  const dayBeforeYesterday = toDateString(new Date(now.getTime() - 2 * 86400000));

  let streakFreezes = initialFreezes;
  let currentStreak = 0;
  let consumedFreezeDate = null;

  const isActiveToday = activeDateSet.has(today);
  const isActiveYesterday = activeDateSet.has(yesterday);
  const isFrozenYesterday = !isActiveYesterday && frozenDateSet.has(yesterday);
  const isActiveNMinus2 = activeDateSet.has(dayBeforeYesterday);

  // Only deduct a new shield if active on N-2, missed N-1 without a persisted freeze, and shields > 0
  const qualifiesForFreeze = isActiveNMinus2 && !isActiveYesterday && !isFrozenYesterday && streakFreezes > 0;

  if (isActiveToday) {
    if (isActiveYesterday || isFrozenYesterday) {
      currentStreak = countConsecutive(activeDateSet, today, frozenDateSet);
    } else if (qualifiesForFreeze) {
      streakFreezes -= 1;
      consumedFreezeDate = yesterday;
      currentStreak = 1 + countConsecutive(activeDateSet, dayBeforeYesterday, frozenDateSet);
    } else {
      // Dormant on both N-2 and N-1, or had 0 shields: starts fresh today
      currentStreak = 1;
    }
  } else {
    if (isActiveYesterday) {
      currentStreak = countConsecutive(activeDateSet, yesterday, frozenDateSet);
    } else if (isFrozenYesterday) {
      currentStreak = countConsecutive(activeDateSet, dayBeforeYesterday, frozenDateSet);
    } else if (qualifiesForFreeze) {
      streakFreezes -= 1;
      consumedFreezeDate = yesterday;
      currentStreak = countConsecutive(activeDateSet, dayBeforeYesterday, frozenDateSet);
    } else {
      // Inactive today and yesterday without freeze shield coverage: streak reset
      currentStreak = 0;
    }
  }

  return { currentStreak, streakFreezes, consumedFreezeDate };
}

function computeCurrentStreak(activeDateSet, now) {
  return computeCurrentStreakWithShields(activeDateSet, now, 0).currentStreak;
}

function computeLongestStreak(sortedDates) {
  if (sortedDates.length === 0) return 0;
  let longest = 1;
  let current = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const prev = new Date(sortedDates[i - 1] + 'T00:00:00Z');
    const curr = new Date(sortedDates[i] + 'T00:00:00Z');
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      current++;
      longest = Math.max(longest, current);
    } else if (diffDays > 1) {
      current = 1;
    }
  }
  return longest;
}

function computeBadges(currentStreak, longestStreak, totalActiveDays) {
  const bestStreak = Math.max(currentStreak, longestStreak);
  const earned = BADGE_MILESTONES.filter((b) => bestStreak >= b.days);
  const remaining = BADGE_MILESTONES.filter((b) => bestStreak < b.days);
  const next = remaining.length > 0 ? remaining[0] : null;
  const daysToNext = next ? Math.max(0, next.days - currentStreak) : 0;

  let progress = 0;
  if (next) {
    // Measure progress consistently against currentStreak (0..next.days) so progress never goes negative
    const completed = Math.max(0, Math.min(next.days, currentStreak));
    progress = next.days > 0 ? Math.max(0, Math.min(100, Math.round((completed / next.days) * 100))) : 0;
  } else {
    progress = 100;
  }

  return { earned, next, daysToNext, progress, totalActiveDays };
}

function buildConsistencyGrid(activeDateSet, now) {
  const grid = [];
  const totalCells = 35;
  const nowMs = now.getTime();
  for (let i = totalCells - 1; i >= 0; i--) {
    const d = new Date(nowMs - i * 86400000);
    const dateStr = toDateString(d);
    const dayOfWeek = getIstDayOfWeek(d);
    const weekIndex = Math.floor((totalCells - 1 - i) / 7);
    grid.push({ date: dateStr, active: activeDateSet.has(dateStr), dayOfWeek, weekIndex });
  }
  return grid;
}

function getLast35ActiveDates(activeDateSet, now) {
  const result = [];
  const nowMs = now.getTime();
  for (let i = 34; i >= 0; i--) {
    const d = new Date(nowMs - i * 86400000);
    const dateStr = toDateString(d);
    if (activeDateSet.has(dateStr)) {
      result.push(dateStr);
    }
  }
  return result;
}

module.exports = {
  calculateStreak,
  recordCheckIn,
  BADGE_MILESTONES,
  FREEZE_ACTIVITY_TYPE,
  isFreezeOnlyActivityTypes,
  computeStreakFreezes,
  computeCurrentStreak,
  computeCurrentStreakWithShields,
  computeLongestStreak,
  computeBadges,
  buildConsistencyGrid,
  getLast35ActiveDates,
  toDateString,
  getIstDateKey,
};
