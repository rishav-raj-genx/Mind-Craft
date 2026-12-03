jest.mock('../src/config/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
  },
}));

const express = require('express');
const request = require('supertest');
const crypto = require('node:crypto');
const { requireAuth } = require('../src/middleware/auth');
const { socketAuth } = require('../src/middleware/socketAuth');

function createUnsignedOrForgedJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'forged-kid' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.randomBytes(32).toString('base64url');
  return `${header}.${body}.${sig}`;
}

describe('Phase 1 Real Cryptographic JWT Rejection (@clerk/express)', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.get('/private', requireAuth, (req, res) => {
      res.json({ success: true, user: req.user });
    });
  });

  it('rejects a forged RS256 JWT against real verifyToken with 401', async () => {
    const forged = createUnsignedOrForgedJwt({
      sub: 'user_attacker',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });

    const res = await request(app)
      .get('/private')
      .set('Authorization', `Bearer ${forged}`);

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects malformed Authorization headers (empty, wrong scheme, extra segments) with 401', async () => {
    const headers = ['', 'Basic dXNlcjpwYXNz', 'Bearer', 'Bearer   ', 'Bearer part1 part2'];
    for (const authHeader of headers) {
      const req = request(app).get('/private');
      if (authHeader) req.set('Authorization', authHeader);
      const res = await req;
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    }
  });

  it('rejects forged JWT in Socket.io handshake via real socketAuth', async () => {
    const forged = createUnsignedOrForgedJwt({
      sub: 'user_attacker',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });

    await expect(
      new Promise((resolve) => {
        socketAuth({ handshake: { auth: { token: forged } } }, (err) => resolve(err));
      }),
    ).resolves.toMatchObject({
      data: { code: 'AUTH_INVALID' },
    });
  });
});
