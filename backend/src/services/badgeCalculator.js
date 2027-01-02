const { prisma } = require('../config/prisma');
const { calculateStreak } = require('./streakCalculator');
const { resolveUser } = require('../utils/userResolver');
const { getIstHour } = require('../utils/istDate');

const BADGE_DEFINITIONS = [
  { id: 'first_step', name: 'First Step', emoji: '👋', description: 'Completed your Mindcraft profile and joined the community', metric: 'profileCompleted', thresholds: [1], tokenReward: 10, color: 'from-emerald-500/20 to-teal-400/10', borderColor: 'border-emerald-400/30', iconColor: 'text-emerald-500' },
  { id: 'streak_champion', name: 'Streak Champion', emoji: '🔥', description: 'Maintain a daily streak', metric: 'longestStreak', thresholds: [1, 7, 30, 100], tokenReward: 15, color: 'from-orange-500/20 to-orange-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'session_pro', name: 'Session Pro', emoji: '📚', description: 'Complete tutoring sessions', metric: 'totalSessions', thresholds: [1, 5, 15, 50], tokenReward: 20, color: 'from-green-500/20 to-success-lime/10', borderColor: 'border-success-lime/30', iconColor: 'text-success-lime' },
  { id: 'study_scholar', name: 'Study Scholar', emoji: '⏱️', description: 'Log study hours in completed sessions', metric: 'studyHours', thresholds: [1, 10, 25, 100], tokenReward: 20, color: 'from-sky-500/20 to-cyan-400/10', borderColor: 'border-sky-400/30', iconColor: 'text-sky-500' },
  { id: 'dsa_master', name: 'DSA Master', emoji: '💻', description: 'DSA-related sessions', metric: 'dsaSessions', thresholds: [3, 10, 25], tokenReward: 25, color: 'from-green-500/20 to-success-lime/10', borderColor: 'border-success-lime/30', iconColor: 'text-green-600' },
  { id: 'late_night_learner', name: 'Late Night Learner', emoji: '🌙', description: 'Sessions after midnight', metric: 'lateNightSessions', thresholds: [1, 5, 15], tokenReward: 15, color: 'from-purple-500/20 to-focus-purple/10', borderColor: 'border-focus-purple/30', iconColor: 'text-focus-purple' },
  { id: 'problem_solver', name: 'Problem Solver', emoji: '🐛', description: 'Answer doubts in the forum', metric: 'doubtsAnswered', thresholds: [1, 5, 15, 30], tokenReward: 20, color: 'from-orange-500/20 to-orange-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'helpful_peer', name: 'Helpful Peer', emoji: '💡', description: 'Post doubts and deliver accepted solutions', metric: 'doubtsEngagement', thresholds: [1, 5, 15], tokenReward: 20, color: 'from-amber-500/20 to-yellow-400/10', borderColor: 'border-amber-400/30', iconColor: 'text-amber-500' },
  { id: 'mentor', name: 'Mentor', emoji: '🎓', description: 'Teach sessions as a tutor', metric: 'sessionsTaught', thresholds: [3, 10, 30], tokenReward: 25, color: 'from-blue-500/20 to-blue-400/10', borderColor: 'border-blue-400/30', iconColor: 'text-blue-600' },
  { id: 'top_rated', name: 'Top Rated', emoji: '⭐', description: 'Earn high ratings (avg ≥ 4.0)', metric: 'ratedSessions', thresholds: [1, 5, 15, 30], tokenReward: 25, color: 'from-yellow-500/20 to-yellow-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'social_butterfly', name: 'Social Butterfly', emoji: '🤝', description: 'Connect and study with peer mates', metric: 'peerConnections', thresholds: [1, 3, 10, 25], tokenReward: 20, color: 'from-pink-500/20 to-pink-400/10', borderColor: 'border-pink-400/30', iconColor: 'text-pink-500' },
  { id: 'wealthy_mind', name: 'Wealthy Mind', emoji: '🪙', description: 'Accumulate Mind Tokens', metric: 'mindTokens', thresholds: [100, 500, 1000], tokenReward: 25, color: 'from-yellow-500/20 to-yellow-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'weekly_warrior', name: 'Weekly Warrior', emoji: '⚡', description: 'Maintained a perfect 7-day study streak this week', metric: 'weeklyWarriorCount', thresholds: [1, 4, 12], tokenReward: 50, color: 'from-amber-500/20 to-yellow-400/10', borderColor: 'border-amber-400/30', iconColor: 'text-amber-500' },
  { id: 'spark_starter', name: 'Spark Starter', emoji: '🌱', description: 'Achieved a 3-day daily consistency streak', metric: 'longestStreak', thresholds: [3], tokenReward: 15, color: 'from-emerald-500/20 to-green-400/10', borderColor: 'border-emerald-400/30', iconColor: 'text-emerald-500' },
  { id: '7_day_streak', name: '7-Day Streak', emoji: '🔥', description: 'Achieved a consecutive 7-day study streak', metric: 'longestStreak', thresholds: [7], tokenReward: 25, color: 'from-orange-500/20 to-red-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'fortnight_focus', name: 'Fortnight Focus', emoji: '🔥', description: 'Achieved a 14-day study streak', metric: 'longestStreak', thresholds: [14], tokenReward: 35, color: 'from-red-500/20 to-orange-400/10', borderColor: 'border-red-400/30', iconColor: 'text-red-500' },
  { id: 'monthly_master', name: 'Monthly Master', emoji: '🏆', description: 'Achieved a 30-day consistency streak', metric: 'longestStreak', thresholds: [30], tokenReward: 50, color: 'from-yellow-500/20 to-amber-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'discipline_king', name: 'Discipline King', emoji: '💎', description: 'Achieved a 60-day consistency streak', metric: 'longestStreak', thresholds: [60], tokenReward: 75, color: 'from-cyan-500/20 to-blue-400/10', borderColor: 'border-cyan-400/30', iconColor: 'text-cyan-500' },
  { id: 'century_legend', name: 'Century Legend', emoji: '👑', description: 'Achieved an epic 100-day consistency streak', metric: 'longestStreak', thresholds: [100], tokenReward: 150, color: 'from-purple-500/20 to-yellow-400/10', borderColor: 'border-purple-400/30', iconColor: 'text-purple-500' },
  { id: 'master_tutor', name: 'Master Tutor', emoji: '🎖️', description: 'Recognized master tutor with exceptional feedback across sessions', metric: 'sessionsTaught', thresholds: [10, 25, 50], tokenReward: 50, color: 'from-indigo-500/20 to-purple-400/10', borderColor: 'border-indigo-400/30', iconColor: 'text-indigo-500' },
];

const BADGE_DEFINITION_MAP = new Map(BADGE_DEFINITIONS.map((def) => [def.id, def]));

function getTierForLevel(level, maxLevel = 1) {
  if (!level || level <= 0) return 'locked';
  if (level >= 4) return 'platinum';
  if (level === 3 || (maxLevel === 1 && level >= 1)) return 'gold';
  if (level === 2) return 'silver';
  return 'bronze';
}

function computeBadge(definition, metrics) {
  const {
    id,
    name,
    emoji,
    description,
    metric,
    thresholds,
    tokenReward = 15,
    color,
    borderColor,
    iconColor,
  } = definition;
  const currentValue = Number(metrics[metric]) || 0;
  let level = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (currentValue >= thresholds[i]) level = i + 1;
  }
  const maxLevel = thresholds.length;
  const isMaxed = level >= maxLevel;
  const unlocked = level > 0;
  const nextThreshold = isMaxed ? thresholds[maxLevel - 1] : thresholds[level];
  const prevThreshold = level > 0 ? thresholds[level - 1] : 0;
  const progress = isMaxed
    ? 100
    : (nextThreshold - prevThreshold > 0
      ? Math.max(0, Math.min(100, Math.round(((currentValue - prevThreshold) / (nextThreshold - prevThreshold)) * 100)))
      : 0);

  return {
    id,
    slug: id,
    name,
    emoji,
    icon: emoji,
    description,
    tier: getTierForLevel(level, maxLevel),
    level,
    maxLevel,
    unlocked,
    isMaxed,
    currentValue,
    current: currentValue,
    nextThreshold,
    target: nextThreshold,
    prevThreshold,
    progress,
    tokenReward,
    color,
    borderColor,
    iconColor,
    progressLabel: `${currentValue}/${nextThreshold}`,
  };
}

function formatEarnedBadgeEntry({ badge, persisted, fallbackName, fallbackAwardedAt }) {
  const def = badge || BADGE_DEFINITION_MAP.get(persisted?.badgeId);
  const badgeId = def?.id || persisted?.badgeId;
  const level = Math.max(def?.level || 0, persisted?.level || 1);
  const maxLevel = def?.maxLevel || def?.thresholds?.length || 1;
  const name = def?.name || persisted?.badgeName || fallbackName || badgeId;
  const emoji = def?.emoji || persisted?.emoji || '🏆';

  return {
    id: badgeId,
    slug: badgeId,
    badgeId,
    name,
    badgeName: name,
    description: def?.description || '',
    icon: emoji,
    emoji,
    tier: getTierForLevel(level, maxLevel),
    level,
    maxLevel,
    unlocked: true,
    earnedAt: persisted?.earnedAt || fallbackAwardedAt || null,
    tokenReward: def?.tokenReward || 15,
  };
}

function mergeEarnedBadges(computedBadges, persistedHistory = []) {
  const persistedByBadgeId = new Map();
  for (const entry of persistedHistory) {
    const existing = persistedByBadgeId.get(entry.badgeId);
    if (!existing || (entry.level || 1) >= (existing.level || 1)) {
      persistedByBadgeId.set(entry.badgeId, entry);
    }
  }

  const earnedBadges = [];
  const seen = new Set();

  for (const badge of computedBadges) {
    const persisted = persistedByBadgeId.get(badge.id);
    if (badge.unlocked || persisted) {
      seen.add(badge.id);
      earnedBadges.push(formatEarnedBadgeEntry({ badge, persisted }));
    }
  }

  for (const [badgeId, persisted] of persistedByBadgeId.entries()) {
    if (!seen.has(badgeId)) {
      earnedBadges.push(formatEarnedBadgeEntry({ persisted }));
    }
  }

  return earnedBadges;
}

async function emitBadgeUnlockedNotification(user, badge, level) {
  const payload = {
    type: 'badge:unlocked',
    badgeId: badge.id,
    slug: badge.id,
    name: badge.name,
    emoji: badge.emoji,
    icon: badge.emoji,
    description: badge.description,
    tier: getTierForLevel(level, badge.maxLevel),
    level,
    tokenReward: badge.tokenReward || 15,
    earnedAt: new Date().toISOString(),
  };

  try {
    const { emitToUser } = require('../config/socket');
    if (typeof emitToUser === 'function') {
      emitToUser(user.id, 'badge:unlocked', payload);
    }
  } catch (_err) {
    // Non-blocking when Socket.io server is not initialized (e.g. unit tests)
  }

  try {
    const { broadcastToGlobal } = require('./chatService');
    if (typeof broadcastToGlobal === 'function' && user.clerkUserId) {
      await broadcastToGlobal(user.clerkUserId, {
        type: 'global_notification',
        subType: 'badge_unlocked',
        notification: {
          title: `Badge Unlocked: ${badge.name} ${badge.emoji || '🏆'}`,
          body: `You reached Level ${level} on ${badge.name}!`,
        },
        data: {
          ...payload,
          route: '/badges',
        },
        timestamp: Date.now(),
      });
    }
  } catch (_err) {
    // Non-blocking notification fallback
  }
}

async function awardBadgeTokenBonus(user, badge, level) {
  const rewardAmount = Number(badge.tokenReward) || 0;
  if (rewardAmount <= 0) return null;

  try {
    const { awardTokens } = require('./tokenEconomy');
    if (typeof awardTokens !== 'function') return null;
    if (!prisma.tokenTransaction?.findFirst || !prisma.activityDay?.upsert) return null;

    return await awardTokens(user.clerkUserId || user.id, rewardAmount, 'badge_unlocked', {
      badgeId: badge.id,
      badgeName: badge.name,
      level,
      idempotencyKey: `badge_${user.id}_${badge.id}_lv${level}`,
    });
  } catch (_err) {
    return null;
  }
}

async function getSessionMetrics(userId) {
  const sessions = prisma.tutoringSession?.findMany
    ? await prisma.tutoringSession.findMany({
        where: {
          OR: [{ teacherId: userId }, { learnerId: userId }],
          status: 'COMPLETED',
        },
        orderBy: { scheduledFor: 'desc' },
      }).catch(() => [])
    : [];

  const teacherSessions = sessions.filter((s) => s.teacherId === userId);
  const learnerSessions = sessions.filter((s) => s.learnerId === userId);

  const dsaKeywords = ['dsa', 'data structure', 'algorithm', 'data structures'];
  const dsaSessions = sessions.filter(
    (s) => s.title && dsaKeywords.some((k) => s.title.toLowerCase().includes(k)),
  ).length;

  const lateNightSessions = sessions.filter((s) => {
    if (!s.scheduledFor) return false;
    const hour = getIstHour(s.scheduledFor);
    return hour >= 0 && hour < 5;
  }).length;

  const totalMinutes = sessions.reduce((sum, s) => sum + (Number(s.duration) || 60), 0);
  const studyHours = Math.round((totalMinutes / 60) * 10) / 10;

  const mateSet = new Set();
  teacherSessions.forEach((s) => mateSet.add(s.learnerId));
  learnerSessions.forEach((s) => mateSet.add(s.teacherId));

  const getSessionRating = (s) => {
    if (!s.completionKey) return 0;
    try {
      const parsed = JSON.parse(s.completionKey);
      const isTeacher = s.teacherId === userId;
      const entry = isTeacher
        ? (parsed[`learner_${s.learnerId}`] || (parsed.rating ? { rating: parsed.rating } : null))
        : parsed[`teacher_${s.teacherId}`];
      return Number(entry?.rating) || 0;
    } catch (_e) {
      return 0;
    }
  };

  const ratedSessionsCount = sessions.reduce(
    (count, session) => count + (getSessionRating(session) > 0 ? 1 : 0),
    0,
  );
  const recentSessions = sessions.slice(0, 20).map((s) => {
    const sessionRating = getSessionRating(s);
    return {
      sessionId: s.id,
      skill: s.title || 'General',
      scheduledAt: s.scheduledFor ? new Date(s.scheduledFor).getTime() : 0,
      mode: s.mode === 'IN_PERSON' ? 'In-Person' : 'Online',
      rating: sessionRating,
      role: s.teacherId === userId ? 'teacher' : 'learner',
    };
  });

  return {
    totalSessions: sessions.length,
    sessionsTaught: teacherSessions.length,
    studyHours,
    dsaSessions,
    lateNightSessions,
    ratedSessions: ratedSessionsCount,
    uniqueMates: mateSet.size,
    recentSessions,
  };
}

async function getBadgeHistory(userId) {
  if (!prisma.userBadge?.findMany) return [];
  const userBadges = await prisma.userBadge.findMany({
    where: { userId },
    include: { badge: true },
    orderBy: { awardedAt: 'desc' },
    take: 100,
  }).catch(() => []);

  const deduped = new Map();
  for (const ub of userBadges) {
    const level = ub.metadata?.level || ub.badge?.level || 1;
    const def = BADGE_DEFINITION_MAP.get(ub.badgeId);
    const existing = deduped.get(ub.badgeId);
    if (!existing || level >= existing.level) {
      deduped.set(
        ub.badgeId,
        formatEarnedBadgeEntry({
          persisted: {
            badgeId: ub.badgeId,
            badgeName: ub.badge?.name || def?.name || ub.badgeId,
            level,
            earnedAt: ub.awardedAt ? new Date(ub.awardedAt).toISOString() : new Date().toISOString(),
          },
        }),
      );
    }
  }

  return Array.from(deduped.values());
}

async function recordBadgeEarned(uid, badgeId, badgeName, level = 1) {
  const user = await resolveUser(uid);
  if (!user) return false;

  try {
    const def = BADGE_DEFINITION_MAP.get(badgeId);
    await prisma.badge.upsert({
      where: { id: badgeId },
      update: {
        name: badgeName,
        level,
        ...(def?.emoji ? { emoji: def.emoji } : {}),
        ...(def?.description ? { description: def.description } : {}),
      },
      create: {
        id: badgeId,
        name: badgeName,
        level,
        emoji: def?.emoji || null,
        description: def?.description || null,
      },
    });

    const auditWeek = `tier_lv${level}`;
    await prisma.userBadge.upsert({
      where: { userId_badgeId_auditWeek: { userId: user.id, badgeId, auditWeek } },
      update: { metadata: { level } },
      create: { userId: user.id, badgeId, auditWeek, metadata: { level } },
    });
    return true;
  } catch (_err) {
    return false;
  }
}

async function calculateBadges(uid, { persist = true, user: providedUser = null, streakData: providedStreakData = null } = {}) {
  const user = providedUser || await resolveUser(uid);
  if (!user) {
    const defaultMetrics = {
      profileCompleted: 0,
      currentStreak: 0,
      longestStreak: 0,
      totalSessions: 0,
      studyHours: 0,
      dsaSessions: 0,
      lateNightSessions: 0,
      sessionsTaught: 0,
      ratedSessions: 0,
      averageRating: 0,
      uniqueMates: 0,
      peerConnections: 0,
      doubtsPosted: 0,
      doubtsAnswered: 0,
      acceptedAnswers: 0,
      doubtsEngagement: 0,
      mindTokens: 0,
      weeklyWarriorCount: 0,
    };
    const defaultBadges = BADGE_DEFINITIONS.map((def) => computeBadge(def, defaultMetrics));
    return {
      badges: defaultBadges,
      earnedBadges: [],
      earnedCount: 0,
      totalEarned: 0,
      totalSessions: 0,
      sessionHistory: [],
      badgeHistory: [],
      metrics: defaultMetrics,
    };
  }

  const [
    sessionMetrics,
    doubtsPosted,
    doubtsAnswered,
    acceptedAnswers,
    acceptedMatchesCount,
    streakData,
    initialBadgeHistory,
    weeklyWarriorCount,
  ] = await Promise.all([
    getSessionMetrics(user.id).catch(() => ({
      totalSessions: 0,
      sessionsTaught: 0,
      studyHours: 0,
      dsaSessions: 0,
      lateNightSessions: 0,
      ratedSessions: 0,
      uniqueMates: 0,
      recentSessions: [],
    })),
    prisma.doubt?.count
      ? prisma.doubt.count({ where: { authorId: user.id, deletedAt: null } }).catch(() => 0)
      : Promise.resolve(0),
    prisma.doubtAnswer?.count
      ? prisma.doubtAnswer.count({ where: { authorId: user.id, deletedAt: null } }).catch(() => 0)
      : Promise.resolve(0),
    prisma.doubtAnswer?.count
      ? prisma.doubtAnswer.count({ where: { authorId: user.id, isAccepted: true, deletedAt: null } }).catch(() => 0)
      : Promise.resolve(0),
    prisma.matchRequest?.count
      ? prisma.matchRequest.count({
          where: {
            status: 'ACCEPTED',
            OR: [{ requesterId: user.id }, { recipientId: user.id }],
          },
        }).catch(() => 0)
      : Promise.resolve(0),
    providedStreakData
      ? Promise.resolve(providedStreakData)
      : calculateStreak(user.clerkUserId, { user }).catch(() => ({
          currentStreak: user.currentStreak || 0,
          longestStreak: user.longestStreak || 0,
        })),
    getBadgeHistory(user.id).catch(() => []),
    // Count actual weekly audit wins directly: getBadgeHistory deduplicates
    // by badgeId for display, so deriving this from it caps the count at 1
    // and makes Weekly Warrior levels 2 (4 weeks) and 3 (12 weeks)
    // unreachable. Exclude synthetic tier_lv* rows from recordBadgeEarned.
    prisma.userBadge?.count
      ? prisma.userBadge.count({
          where: {
            userId: user.id,
            badgeId: 'weekly_warrior',
            NOT: { auditWeek: { startsWith: 'tier_lv' } },
          },
        }).catch(() => 0)
      : Promise.resolve(0),
  ]);

  const effectiveSessions = Math.max(sessionMetrics.totalSessions, user.totalSessions || 0);
  const effectiveRating = Number(user.averageRating) || 0;

  const metrics = {
    profileCompleted: user.profileComplete ? 1 : 0,
    currentStreak: Math.max(streakData.currentStreak || 0, user.currentStreak || 0),
    longestStreak: Math.max(streakData.longestStreak || 0, user.longestStreak || 0, streakData.currentStreak || 0, user.currentStreak || 0),
    totalSessions: effectiveSessions,
    studyHours: Math.max(sessionMetrics.studyHours, effectiveSessions > 0 && sessionMetrics.totalSessions === 0 ? effectiveSessions : 0),
    dsaSessions: sessionMetrics.dsaSessions,
    lateNightSessions: sessionMetrics.lateNightSessions,
    sessionsTaught: sessionMetrics.sessionsTaught,
    ratedSessions: effectiveRating >= 4.0 ? sessionMetrics.ratedSessions : 0,
    averageRating: effectiveRating,
    uniqueMates: sessionMetrics.uniqueMates,
    peerConnections: Math.max(sessionMetrics.uniqueMates, acceptedMatchesCount),
    doubtsPosted,
    doubtsAnswered,
    acceptedAnswers,
    doubtsEngagement: doubtsPosted + acceptedAnswers,
    mindTokens: user.mindTokens || 0,
    weeklyWarriorCount,
  };

  const badges = BADGE_DEFINITIONS.map((def) => computeBadge(def, metrics));

  const recordedLevels = new Map();
  for (const entry of initialBadgeHistory) {
    const prev = recordedLevels.get(entry.badgeId) || 0;
    if ((entry.level || 1) > prev) {
      recordedLevels.set(entry.badgeId, entry.level || 1);
    }
  }

  let didRecord = false;
  if (persist) {
    for (const badge of badges) {
      if (badge.level > 0) {
        const recordedLevel = recordedLevels.get(badge.id) || 0;
        if (badge.level > recordedLevel) {
          const ok = await recordBadgeEarned(user.clerkUserId || uid, badge.id, badge.name, badge.level);
          if (ok) {
            didRecord = true;
            await awardBadgeTokenBonus(user, badge, badge.level);
            await emitBadgeUnlockedNotification(user, badge, badge.level);
          }
        }
      }
    }
  }

  const persistedHistory = didRecord ? await getBadgeHistory(user.id) : initialBadgeHistory;
  const earnedBadges = mergeEarnedBadges(badges, persistedHistory);
  const earnedCount = earnedBadges.length;

  return {
    badges,
    earnedBadges,
    earnedCount,
    totalEarned: earnedCount,
    totalSessions: metrics.totalSessions,
    sessionHistory: sessionMetrics.recentSessions,
    badgeHistory: earnedBadges,
    metrics,
  };
}

async function evaluateAndPersistBadges(uid, options = {}) {
  return calculateBadges(uid, { ...options, persist: true });
}

module.exports = {
  calculateBadges,
  evaluateAndPersistBadges,
  recordBadgeEarned,
  getBadgeHistory,
  computeBadge,
  BADGE_DEFINITIONS,
};
