const express = require('express');
const request = require('supertest');

let mockUser = { id: 'db-user-1', clerkUserId: 'clerk-user-1', uid: 'clerk-user-1' };
let mockAuthenticated = true;

jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    if (!mockAuthenticated) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    req.user = mockUser;
    next();
  },
}));

const mockFindMatches = jest.fn();
jest.mock('../src/services/matchingEngine', () => ({
  findMatches: (...args) => mockFindMatches(...args),
  findBroadMatches: jest.fn().mockResolvedValue([]),
  findAnyMatches: jest.fn().mockResolvedValue([]),
}));

jest.mock('../src/config/prisma', () => ({ prisma: {} }));
jest.mock('../src/utils/userResolver', () => ({ resolveUser: jest.fn() }));
jest.mock('../src/services/chatService', () => ({ broadcastToGlobal: jest.fn() }));
jest.mock('../src/services/badgeCalculator', () => ({ evaluateAndPersistBadges: jest.fn() }));

const matchRoutes = require('../src/routes/match');
const { globalErrorHandler } = require('../src/middleware/errorHandler');

describe('POST /api/match/intent (text-only intent matching)', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticated = true;
    mockUser = { id: 'db-user-1', clerkUserId: 'clerk-user-1', uid: 'clerk-user-1' };
    app = express();
    app.use(express.json());
    app.use('/api/match', matchRoutes);
    app.use(globalErrorHandler);
  });

  it('requires authentication', async () => {
    mockAuthenticated = false;
    const res = await request(app)
      .post('/api/match/intent')
      .send({ transcript: 'learn python' });

    expect(res.status).toBe(401);
    expect(mockFindMatches).not.toHaveBeenCalled();
  });

  it('rejects empty, non-string, or oversized transcripts with 400', async () => {
    for (const payload of [
      {},
      { transcript: '' },
      { transcript: 'a' },
      { transcript: 12345 },
      { transcript: 'x'.repeat(501) },
    ]) {
      const res = await request(app).post('/api/match/intent').send(payload);
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }
    expect(mockFindMatches).not.toHaveBeenCalled();
  });

  it('extracts vernacular Hindi/Hinglish skill intent and queries findMatches', async () => {
    const matches = [{ uid: 'tutor-1', name: 'Priya', sharedSkills: ['Mathematics'] }];
    mockFindMatches.mockResolvedValueOnce(matches);

    const res = await request(app)
      .post('/api/match/intent')
      .send({ transcript: 'mujhe ganit seekhna hai' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      transcript: 'mujhe ganit seekhna hai',
      detectedSkill: 'Mathematics',
      matchMethod: 'vernacular_map',
      matches,
    });
    expect(mockFindMatches).toHaveBeenCalledWith('clerk-user-1', {
      limit: 10,
      skillFilter: 'Mathematics',
    });
  });

  it('returns empty matches when no skill is detected', async () => {
    const res = await request(app)
      .post('/api/match/intent')
      .send({ transcript: 'hello good morning' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.detectedSkill).toBeNull();
    expect(res.body.data.matches).toEqual([]);
    expect(mockFindMatches).not.toHaveBeenCalled();
  });
});
