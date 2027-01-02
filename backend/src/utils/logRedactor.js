const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const CLERK_OR_WEBHOOK_KEY_RE = /\b(?:sk|pk|whsec)_(?:live|test)?_[A-Za-z0-9+/=_-]{8,}|\bwhsec_[A-Za-z0-9+/=_-]{8,}/g;
const GOOGLE_API_KEY_RE = /\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z._-]{20,})\b/g;
const CONN_STRING_CRED_RE = /\b(postgres(?:ql)?|rediss?):\/\/([^:@\s]+):([^@\s]+)@/gi;
const KEY_VALUE_SECRET_RE = /\b(api-subscription-key|x-goog-api-key|x-api-key|authorization|password|secret|token)\s*[:=]\s*(['"]?)([^\s'",;}{]+)\2/gi;

function redactSensitiveText(input) {
  if (input === undefined || input === null) return '';
  return String(input)
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(CLERK_OR_WEBHOOK_KEY_RE, '[REDACTED_KEY]')
    .replace(GOOGLE_API_KEY_RE, '[REDACTED_KEY]')
    .replace(CONN_STRING_CRED_RE, '$1://[REDACTED]@')
    .replace(KEY_VALUE_SECRET_RE, '$1=[REDACTED]');
}

function sanitizeErrorForLog(err) {
  if (!err || typeof err !== 'object') {
    return { message: redactSensitiveText(err) };
  }
  return {
    name: err.name || 'Error',
    code: err.code || undefined,
    statusCode: err.statusCode || err.status || undefined,
    message: redactSensitiveText(err.message || 'Unknown error'),
  };
}

module.exports = {
  redactSensitiveText,
  sanitizeErrorForLog,
};
