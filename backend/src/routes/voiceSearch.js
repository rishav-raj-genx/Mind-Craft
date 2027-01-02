/**
 * voiceSearch.js — Sarvam AI Vernacular Voice Search Route
 *
 * Receives audio blobs via multipart upload, validates MIME type and
 * file size at the API gate, transcribes via Sarvam AI, extracts the
 * skill intent, and feeds it into the peer matching engine.
 *
 * Endpoints:
 *   POST /api/voice-search — Upload audio → transcript → skill → matches
 */

const path = require('node:path');
const express = require('express');
const multer  = require('multer');
const rateLimit = require('express-rate-limit');
const router  = express.Router();

const { requireAuth } = require('../middleware/auth');
const { transcribeAudio, SUPPORTED_LANGUAGES } = require('../services/sarvamAI');
const { extractSkillIntent }  = require('../services/intentParser');
const { findMatches }         = require('../services/matchingEngine');
const {
  ALLOWED_AUDIO_MIMES,
  MAX_AUDIO_SIZE_BYTES,
} = require('../utils/constants');

// Rate limiting on voice search uploads (HIGH-10)
const voiceSearchLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // Limit each user / IP to 10 requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => req.user?.uid || req.user?.clerkUserId || req.ip,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: 'Too many voice search requests. Please wait a minute before trying again.',
    });
  },
});

const isAllowedAudioMime = (mime) => {
  if (!mime) return false;
  const normalized = mime.toLowerCase().trim();
  const baseType = normalized.split(';')[0].trim();
  return ALLOWED_AUDIO_MIMES.includes(normalized) || ALLOWED_AUDIO_MIMES.includes(baseType);
};

function isDisallowedContentSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return true;
  const headText = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<svg') ||
    headText.startsWith('<script') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<?php') ||
    headText.startsWith('#!')
  ) {
    return true;
  }
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];
  // Reject ELF, PE/MZ, PDF, ZIP, PNG, JPEG, GIF disguised as audio
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true; // ELF
  if (b0 === 0x4d && b1 === 0x5a) return true; // MZ
  if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) return true; // %PDF
  if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) return true; // PK zip
  if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return true; // PNG
  if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return true; // JPEG
  if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) return true; // GIF8
  return false;
}

function hasBinaryBytes(buffer) {
  for (let i = 0; i < Math.min(buffer.length, 64); i += 1) {
    const byte = buffer[i];
    if (byte === 0 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte >= 0x7f) {
      return true;
    }
  }
  return false;
}

function matchesAudioMagicBytes(buffer, baseMime) {
  if (buffer.length < 4) return false;
  if (baseMime === 'audio/wav' || baseMime === 'audio/x-wav' || baseMime === 'audio/wave') {
    return buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WAVE';
  }
  if (baseMime === 'audio/ogg') {
    return buffer.subarray(0, 4).toString('ascii') === 'OggS';
  }
  if (baseMime === 'audio/webm') {
    return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  }
  if (baseMime === 'audio/mpeg' || baseMime === 'audio/mp3') {
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isSync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    return isId3 || isSync;
  }
  if (baseMime === 'audio/mp4') {
    return buffer.length >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  return true;
}

function validateAudioBuffer(buffer, baseMime) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, status: 400, error: 'Empty audio file provided.' };
  }
  if (isDisallowedContentSignature(buffer)) {
    return { valid: false, status: 415, error: 'File content does not match an accepted audio format.' };
  }
  if (hasBinaryBytes(buffer) && !matchesAudioMagicBytes(buffer, baseMime)) {
    return { valid: false, status: 415, error: 'Audio container signature does not match declared MIME type.' };
  }
  return { valid: true };
}

function sanitizeUploadFilename(originalname, fallbackExt) {
  const base = path.basename(String(originalname || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..' || !base.includes('.')) {
    return `voice-query${fallbackExt}`;
  }
  return base.slice(0, 120);
}

// ── Multer configuration with strict validation ───────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AUDIO_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (isAllowedAudioMime(file.mimetype)) {
      cb(null, true);
    } else {
      const err = new Error(
        `Invalid audio format: "${file.mimetype}". ` +
        `Accepted formats: audio/webm, audio/webm;codecs=opus, audio/wav, audio/mpeg, audio/ogg`,
      );
      err.statusCode = 415; // Unsupported Media Type
      cb(err, false);
    }
  },
});

// Allow modest multipart boundary/header overhead in the Content-Length pre-check;
// multer strictly enforces fileSize: MAX_AUDIO_SIZE_BYTES on the audio part itself.
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/**
 * MIME-type and file-size verification middleware.
 *
 * Runs BEFORE the multer upload to catch oversized or wrongly-typed
 * requests at the API gate with clean error messages.
 */
function validateAudioHeaders(req, res, next) {
  const contentType = req.headers['content-type'] || '';

  if (!contentType.includes('multipart/form-data')) {
    return res.status(400).json({
      success: false,
      error: 'Request must be multipart/form-data with an audio file.',
    });
  }

  // Check Content-Length if provided
  const contentLength = parseInt(req.headers['content-length'], 10);
  if (contentLength && contentLength > MAX_AUDIO_SIZE_BYTES + MULTIPART_OVERHEAD_BYTES) {
    return res.status(413).json({
      success: false,
      error: `Audio file too large. Maximum size: ${MAX_AUDIO_SIZE_BYTES / (1024 * 1024)} MB.`,
    });
  }

  next();
}

// ── POST /api/voice-search ────────────────────────────────────────────
router.post(
  '/',
  requireAuth,
  voiceSearchLimiter,
  validateAudioHeaders,
  upload.single('audio'),
  async (req, res, next) => {
    try {
      // ── Validate file presence ──────────────────────────────────
      if (!req.file) {
        return res.status(400).json({
          success: false,
          error: 'No audio file provided. Send as multipart field named "audio".',
        });
      }

      const languageCode = req.body.languageCode || 'hi-IN';

      // Validate language code
      if (!SUPPORTED_LANGUAGES[languageCode]) {
        return res.status(400).json({
          success: false,
          error: `Unsupported language: "${languageCode}". Supported: ${Object.keys(SUPPORTED_LANGUAGES).join(', ')}`,
        });
      }

      const cleanMime = (req.file.mimetype || 'audio/webm').split(';')[0].trim().toLowerCase();
      const bufferCheck = validateAudioBuffer(req.file.buffer, cleanMime);
      if (!bufferCheck.valid) {
        return res.status(bufferCheck.status).json({
          success: false,
          error: bufferCheck.error,
        });
      }

      let ext = '.webm';
      if (cleanMime === 'audio/wav' || cleanMime === 'audio/x-wav' || cleanMime === 'audio/wave') {
        ext = '.wav';
      } else if (cleanMime === 'audio/mpeg' || cleanMime === 'audio/mp3') {
        ext = '.mp3';
      } else if (cleanMime === 'audio/ogg') {
        ext = '.ogg';
      } else if (cleanMime === 'audio/mp4') {
        ext = '.m4a';
      }

      const originalName = sanitizeUploadFilename(req.file.originalname, ext);

      // ── Step 1: Transcribe audio via Sarvam AI (zero persistence) ─
      const transcription = await transcribeAudio(
        req.file.buffer,
        originalName,
        cleanMime,
        { languageCode },
      );
      // Immediately wipe raw voice audio from memory after transcription
      if (Buffer.isBuffer(req.file.buffer)) {
        req.file.buffer.fill(0);
      }
      req.file.buffer = null;

      // ── Step 2: Extract skill intent from transcript ────────────
      const intent = extractSkillIntent(transcription.transcript);

      // ── Step 3: Query matching engine if skill detected ─────────
      let matches = [];
      if (intent.skill) {
        try {
          matches = await findMatches(req.user.uid, {
            limit: 10,
            skillFilter: intent.skill,
          });
        } catch (err) {
          console.warn('⚠️  Match query skipped:', err.message);
        }
      }

      res.json({
        success: true,
        data: {
          transcript: transcription.transcript,
          language:   SUPPORTED_LANGUAGES[languageCode],
          detectedSkill: intent.skill,
          confidence:    intent.confidence,
          matchMethod:   intent.method,
          matches,
        },
      });
    } catch (err) {
      next(err);
    } finally {
      if (req.file?.buffer) {
        if (Buffer.isBuffer(req.file.buffer)) {
          req.file.buffer.fill(0);
        }
        req.file.buffer = null;
      }
    }
  },
);

// ── GET /api/voice-search/languages ───────────────────────────────────
router.get('/languages', (_req, res) => {
  res.json({
    success: true,
    data:    SUPPORTED_LANGUAGES,
  });
});

module.exports = router;
