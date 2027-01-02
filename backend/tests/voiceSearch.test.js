const express = require('express');
const request = require('supertest');

jest.mock('../src/middleware/auth', () => ({
  requireAuth: (req, _res, next) => {
    req.user = { clerkUserId: 'user-clerk-1', uid: 'user-clerk-1' };
    next();
  },
}));

jest.mock('../src/services/sarvamAI', () => ({
  transcribeAudio: jest.fn().mockResolvedValue({ transcript: 'learn python' }),
  SUPPORTED_LANGUAGES: {
    'hi-IN': 'Hindi',
    'en-IN': 'English (India)',
  },
}));

jest.mock('../src/services/intentParser', () => ({
  extractSkillIntent: jest.fn().mockReturnValue({ skill: 'Python', confidence: 0.95, method: 'regex' }),
}));

jest.mock('../src/services/matchingEngine', () => ({
  findMatches: jest.fn().mockResolvedValue([]),
}));

const voiceSearchRoutes = require('../src/routes/voiceSearch');
const { globalErrorHandler } = require('../src/middleware/errorHandler');
const { transcribeAudio } = require('../src/services/sarvamAI');
const { MAX_AUDIO_SIZE_BYTES } = require('../src/utils/constants');

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

const createValidWebmBuffer = (size) => {
  const buffer = Buffer.alloc(size, 0x61);
  buffer[0] = 0x1a;
  buffer[1] = 0x45;
  buffer[2] = 0xdf;
  buffer[3] = 0xa3;
  return buffer;
};

describe('Voice Search Route & Codec Support', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
    app.use('/api/voice-search', voiceSearchRoutes);
    app.use(globalErrorHandler);
  });

  it('HIGH-33: accepts audio/webm;codecs=opus uploads from Chrome/Firefox without 415', async () => {
    const res = await request(app)
      .post('/api/voice-search')
      .field('languageCode', 'hi-IN')
      .attach('audio', Buffer.from('fake webm opus audio bytes'), {
        filename: 'recording.webm',
        contentType: 'audio/webm;codecs=opus',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.transcript).toBe('learn python');
  });

  it('rejects unsupported audio media type with HTTP 415', async () => {
    const res = await request(app)
      .post('/api/voice-search')
      .field('languageCode', 'hi-IN')
      .attach('audio', Buffer.from('fake video'), {
        filename: 'video.mp4',
        contentType: 'video/mp4',
      });

    expect(res.status).toBe(415);
  });

  it('allows multipart Content-Length slightly above MAX_AUDIO_SIZE_BYTES (within 64 KiB overhead)', async () => {
    // Use MAX_AUDIO_SIZE_BYTES - 1 because busboy emits 'limit' when fileSize === fileSizeLimit;
    // multipart framing still pushes Content-Length above MAX_AUDIO_SIZE_BYTES.
    const res = await request(app)
      .post('/api/voice-search')
      .field('languageCode', 'en-IN')
      .attach('audio', createValidWebmBuffer(MAX_AUDIO_SIZE_BYTES - 1), {
        filename: 'max-size.webm',
        contentType: 'audio/webm',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(transcribeAudio).toHaveBeenCalledTimes(1);
  });

  it('rejects multipart Content-Length above MAX_AUDIO_SIZE_BYTES + 64 KiB at the pre-check', async () => {
    const res = await request(app)
      .post('/api/voice-search')
      .set('Content-Type', 'multipart/form-data; boundary=----testbound')
      .set('Content-Length', String(MAX_AUDIO_SIZE_BYTES + MULTIPART_OVERHEAD_BYTES + 1))
      .send('------testbound--');

    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/Audio file too large/i);
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it('still enforces multer fileSize limit at MAX_AUDIO_SIZE_BYTES even when Content-Length passes pre-check', async () => {
    const res = await request(app)
      .post('/api/voice-search')
      .field('languageCode', 'en-IN')
      .attach('audio', createValidWebmBuffer(MAX_AUDIO_SIZE_BYTES + 1), {
        filename: 'too-large.webm',
        contentType: 'audio/webm',
      });

    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/File too large\. Maximum upload size is 10 MB\./i);
    expect(transcribeAudio).not.toHaveBeenCalled();
  });
});
