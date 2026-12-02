import api from '../config/api';

export const gamificationService = {
  getTokens: async (uid) => {
    const response = await api.get(`/tokens/${uid}`);
    return response.data;
  },

  getStreak: async (uid) => {
    const response = await api.get(`/streak/${uid}`);
    return response.data;
  },

  /**
   * Records a daily check-in (app open). Idempotent — safe to call
   * multiple times per day. Returns full streak data including badges.
   */
  checkIn: async () => {
    const response = await api.post('/streak/checkin');
    return response.data;
  },

  /**
   * Gets dynamic badge progress for a user.
   * Returns badges, totalEarned, sessionHistory, badgeHistory.
   */
  getBadges: async (uid) => {
    const response = await api.get(`/badges/${uid}`);
    const payload = response.data;
    const data = payload?.data || payload;
    if (data && typeof data === 'object' && Array.isArray(data.earnedBadges)) {
      const earnedCount = data.earnedCount ?? data.earnedBadges.length;
      return {
        ...payload,
        data: {
          ...data,
          earnedCount,
          totalEarned: earnedCount,
        },
      };
    }
    return payload;
  },

  getLeaderboard: async () => {
    const response = await api.get('/leaderboard');
    return response.data;
  },

  awardForumTokens: async (questionId = '') => {
    const response = await api.post('/tokens/award/forum', { questionId });
    return response.data;
  },
  
  awardSessionTokens: async (teacherUid, learnerUid, sessionId) => {
    const response = await api.post('/tokens/award/session', { teacherUid, learnerUid, sessionId });
    return response.data;
  }
};
