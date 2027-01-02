import api from '../config/api';
import { invalidateBadgeRelatedQueries, queryClient } from '../config/queryClient';

export const matchService = {
  getMatches: async (uid, filters = {}) => {
    const params = filters && typeof filters === 'object' ? filters : {};
    const response = await api.get(`/match/${uid}`, { params });
    return response.data;
  },

  getBroadMatches: async (uid) => {
    const response = await api.get(`/match/${uid}/broad`);
    return response.data;
  },

  sendRequest: async (matchRequest) => {
    const response = await api.post('/match/request', matchRequest);
    return response.data;
  },

  acceptRequest: async (requestId) => {
    const response = await api.post('/match/accept', { requestId });
    queryClient.invalidateQueries({ queryKey: ['matches'] });
    invalidateBadgeRelatedQueries();
    return response.data;
  },

  declineRequest: async (requestId) => {
    const response = await api.post('/match/decline', { requestId });
    return response.data;
  },

  getRequests: async (uid) => {
    const response = await api.get(`/match/requests/${uid}`);
    return response.data;
  },

  getMatchRequests: async (uid) => {
    const response = await api.get(`/match/requests/${uid}`);
    return response.data;
  },

  searchByIntent: async (transcript) => {
    const response = await api.post('/match/intent', { transcript });
    return response.data;
  },
};
