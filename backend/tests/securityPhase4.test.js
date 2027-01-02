const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');

jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
  createClerkClient: jest.fn(() => ({ users: {} })),
  clerkClient: { users: {} },
}));

jest.mock('../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    user: { findUnique: jest.fn(), findFirst: jest.fn() },
  },
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: { ping: jest.fn().mockResolvedValue('PONG') },
    publisher: null,
    subscriber: null,
  })),
  closeRedis: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/workers/chatPersistenceWorker', () => ({
  startChatPersistenceWorker: jest.fn(),
  closeChatPersistenceWorker: jest.fn().mockResolvedValue(),
  isChatPersistenceWorkerRunning: jest.fn(() => false),
}));

const { app } = require('../server');
const { redactSensitiveText, sanitizeErrorForLog } = require('../src/utils/logRedactor');
const { formatValidationErrors, globalErrorHandler } = require('../src/middleware/errorHandler');

describe('Phase 4 Infrastructure, Headers, Rate Limiting & Log Redaction', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('configures trust proxy = 1 and hardened Helmet HTTP security headers on Express', async () => {
    expect(app.get('trust proxy')).toBe(1);

    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
  });

  it('rejects oversized JSON payloads (> 3 MB) with HTTP 413', async () => {
    const oversizedPayload = JSON.stringify({ data: 'x'.repeat(3.2 * 1024 * 1024) });
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(oversizedPayload);

    expect(res.status).toBe(413);
  });

  it('rate-limits repeated requests on auth endpoints via authActionLimiter', async () => {
    for (let i = 0; i < 30; i += 1) {
      await request(app).post('/api/auth/login').send({});
    }
    const blocked = await request(app).post('/api/auth/login').send({});
    expect(blocked.status).toBe(429);
    expect(blocked.body.success).toBe(false);
  });

  it('redacts Bearer JWTs, Clerk/webhook secrets, Gemini/API keys, and DB/Redis credentials from logs', () => {
    const raw =
      'Failed connecting to postgresql://admin:SuperSecretPass@db.neon.tech/mindcraft and ' +
      'rediss://default:RedisSecret99@upstash.io:6379 with Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.sig12345678 ' +
      'sk_live_abc123456789 whsec_xyz987654321 api-subscription-key=legacy_api_secret ' +
      'x-goog-api-key=gemini_secret_key AIzaSyFakeGeminiKey1234567890abcdefGHIJ AQ.FakeAuthKey1234567890abcdefghijKL';

    const scrubbed = redactSensitiveText(raw);
    expect(scrubbed).not.toContain('SuperSecretPass');
    expect(scrubbed).not.toContain('RedisSecret99');
    expect(scrubbed).not.toContain('eyJhbGciOiJSUzI1NiJ9');
    expect(scrubbed).not.toContain('sk_live_abc123456789');
    expect(scrubbed).not.toContain('whsec_xyz987654321');
    expect(scrubbed).not.toContain('legacy_api_secret');
    expect(scrubbed).not.toContain('gemini_secret_key');
    expect(scrubbed).not.toContain('AIzaSyFakeGeminiKey1234567890abcdefGHIJ');
    expect(scrubbed).not.toContain('AQ.FakeAuthKey1234567890abcdefghijKL');
    expect(scrubbed).toContain('[REDACTED]');
    expect(scrubbed).toContain('[REDACTED_KEY]');

    const sanitizedErr = sanitizeErrorForLog({
      name: 'AxiosError',
      code: 'ECONNREFUSED',
      statusCode: 502,
      message: 'Authorization: Bearer secret-jwt-token',
      config: { headers: { Authorization: 'Bearer secret-jwt-token' } },
    });
    expect(sanitizedErr).not.toHaveProperty('config');
    expect(sanitizedErr.message).not.toContain('secret-jwt-token');
  });

  it('omits stack traces, raw error messages, and Prisma meta.cause in production HTTP error responses', async () => {
    process.env.NODE_ENV = 'production';
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const testApp = express();
      testApp.get('/boom', (_req, _res, next) => {
        next(new Error('Internal DB failure postgresql://user:pass@host/db'));
      });
      testApp.get('/prisma-not-found', (_req, _res, next) => {
        next(Object.assign(new Error('Prisma P2025'), { code: 'P2025', meta: { cause: 'secret table detail' } }));
      });
      testApp.use(globalErrorHandler);

      const res1 = await request(testApp).get('/boom');
      expect(res1.status).toBe(500);
      expect(res1.body.error).toBe('An internal server error occurred.');
      expect(res1.body.stack).toBeUndefined();
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain('user:pass@host');

      const res2 = await request(testApp).get('/prisma-not-found');
      expect(res2.status).toBe(404);
      expect(res2.body.error).toBe('Record not found.');
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('defines hardened security headers and CSP in frontend-react/vercel.json', () => {
    const vercelPath = path.resolve(__dirname, '../../frontend-react/vercel.json');
    const vercelConfig = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
    const rootHeaders = vercelConfig.headers.find((h) => h.source === '/(.*)')?.headers || [];
    const byKey = Object.fromEntries(rootHeaders.map((h) => [h.key, h.value]));

    expect(byKey['Strict-Transport-Security']).toContain('max-age=31536000');
    expect(byKey['X-Content-Type-Options']).toBe('nosniff');
    expect(byKey['X-Frame-Options']).toBe('DENY');
    expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(byKey['Permissions-Policy']).toContain('microphone=(self)');
    expect(byKey['Permissions-Policy']).toContain('camera=()');
    expect(byKey['Permissions-Policy']).toContain('geolocation=()');
    expect(byKey['Content-Security-Policy']).toContain("object-src 'none'");
    expect(byKey['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(byKey['Content-Security-Policy']).toContain('https://*.clerk.accounts.dev');
    expect(byKey['Content-Security-Policy']).toContain('https://*.onrender.com');
    expect(byKey['Content-Security-Policy']).toContain('wss://*.onrender.com');
    expect(byKey['Content-Security-Policy']).toContain('https://meet.jit.si');
  });

  it('exports formatValidationErrors cleanly', () => {
    expect(typeof formatValidationErrors).toBe('function');
  });
});
