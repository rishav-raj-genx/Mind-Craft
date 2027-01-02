/**
 * errorHandler.js — Global Error Handling Middleware
 *
 * Catches all unhandled errors thrown or passed via next(err) and
 * returns a structured JSON response. Also includes a validation
 * error formatter for express-validator results.
 */

const { validationResult } = require('express-validator');
const { redactSensitiveText, sanitizeErrorForLog } = require('../utils/logRedactor');

/**
 * Formats express-validator errors into a clean array.
 * Use at the top of any route handler that uses validation chains.
 *
 * @example
 *   const errors = formatValidationErrors(req);
 *   if (errors) return res.status(400).json(errors);
 */
function formatValidationErrors(req) {
  const result = validationResult(req);
  if (result.isEmpty()) return null;

  const isProd = process.env.NODE_ENV === 'production';
  return {
    success: false,
    error: 'Validation failed',
    details: result.array().map((e) => ({
      field:   e.path,
      message: e.msg,
      ...(isProd ? {} : { value: e.value }),
    })),
  };
}

/**
 * Express error-handling middleware (must have 4 parameters).
 * Place this LAST in the middleware chain.
 */
// eslint-disable-next-line no-unused-vars
function globalErrorHandler(err, _req, res, _next) {
  const isProd = process.env.NODE_ENV === 'production';

  if (typeof err.code === 'string' && err.code.startsWith('P')) {
    console.error('[Prisma error diagnostics]', isProd
      ? { code: err.code }
      : {
          code: err.code,
          meta: err.meta || null,
          message: redactSensitiveText(err.message),
        });
  }

  // Log the full error in non-production environments; strictly scrub in production
  if (!isProd) {
    console.error('❌ Unhandled error:', err);
  } else {
    console.error('❌ Error:', sanitizeErrorForLog(err));
  }

  // CORS rejection error
  if (err.message === 'CORS origin not allowed') {
    return res.status(403).json({
      success: false,
      error: 'CORS origin not allowed',
    });
  }

  // Multer file-size error
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      success: false,
      error: 'File too large. Maximum upload size is 10 MB.',
    });
  }

  // Multer unexpected field
  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({
      success: false,
      error: 'Unexpected file field in the request.',
    });
  }

  if (err.code === 'AUDIO_TOO_LARGE') {
    return res.status(413).json({
      success: false,
      error: err.message || 'Audio file is too large.',
      code: err.code,
    });
  }

  if (err.code === 'PROVIDER_TIMEOUT' || err.code === 'SARVAM_TIMEOUT') {
    const providerLabel = err.provider || (err.code === 'SARVAM_TIMEOUT' ? 'Sarvam AI' : 'AI');
    return res.status(504).json({
      success: false,
      error: `The ${providerLabel} service timed out. Please try again.`,
      code: err.code,
    });
  }

  if (err.name === 'ProviderRequestError') {
    const statusCode = err.providerStatus === 400 || err.providerStatus === 401
      || err.providerStatus === 403 || err.providerStatus === 413
      || err.providerStatus === 415
      ? err.providerStatus
      : (err.statusCode || 503);
    const providerLabel = err.provider || 'Upstream AI service';
    return res.status(statusCode).json({
      success: false,
      error: statusCode < 500
        ? `${providerLabel} rejected the request. Please check the submitted data.`
        : `${providerLabel} is temporarily unavailable. Please try again.`,
      code: err.code,
    });
  }

  // Prisma database errors
  if (err.code && typeof err.code === 'string' && err.code.startsWith('P')) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target)
        ? err.meta.target.join(', ')
        : (err.meta?.target || err.meta?.modelName || 'record');
      return res.status(409).json({
        success: false,
        code: err.code,
        error: `Duplicate record conflict on ${target}`,
      });
    }
    if (err.code === 'P2000') {
      const column = err.meta?.column_name || err.meta?.target || err.meta?.field_name || 'input field';
      return res.status(400).json({
        success: false,
        code: err.code,
        error: `Input value is too long for ${column}`,
      });
    }
    if (err.code === 'P2028') {
      return res.status(503).json({
        success: false,
        code: err.code,
        error: 'Database transaction timed out, please retry',
      });
    }
    if (err.code === 'P2025') {
      return res.status(404).json({
        success: false,
        code: err.code,
        error: !isProd && err.meta?.cause ? `Record not found: ${err.meta.cause}` : 'Record not found.',
      });
    }
    if (err.code === 'P2034') {
      return res.status(409).json({
        success: false,
        code: err.code,
        error: 'A concurrent database update conflicted. Please retry.',
      });
    }
    if (err.code === 'P2003') {
      const field = err.meta?.field_name || err.meta?.constraint || 'related record';
      return res.status(400).json({
        success: false,
        code: err.code,
        error: `Invalid reference on ${field}`,
      });
    }
    const detail = err.meta?.cause
      || (err.meta?.target ? `field ${Array.isArray(err.meta.target) ? err.meta.target.join(', ') : err.meta.target}` : null)
      || (process.env.NODE_ENV !== 'production' ? err.message : null);
    return res.status(400).json({
      success: false,
      code: err.code,
      error: detail ? `Database error (${err.code}): ${detail}` : `Database error (${err.code})`,
    });
  }

  // Default 500
  const statusCode = err.statusCode || err.status || 500;
  res.status(statusCode).json({
    success: false,
    error:
      statusCode < 500
        ? err.message || 'Bad request'
        : process.env.NODE_ENV === 'production'
          ? 'An internal server error occurred.'
          : err.message || 'Unknown error',
  });
}

/**
 * Catch-all 404 handler for undefined routes.
 * Place this BEFORE globalErrorHandler.
 */
function notFoundHandler(_req, res) {
  res.status(404).json({
    success: false,
    error: 'The requested endpoint does not exist.',
  });
}

module.exports = {
  formatValidationErrors,
  globalErrorHandler,
  notFoundHandler,
};
