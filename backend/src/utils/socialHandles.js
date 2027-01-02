const SOCIAL_HANDLE_FIELDS = [
  'linkedinUsername',
  'githubUsername',
  'leetcodeUsername',
  'codeforcesUsername',
  'codechefUsername',
];

const MAX_SOCIAL_HANDLE_LENGTH = 200;

function normalizeSocialHandle(value) {
  if (typeof value !== 'string') return null;
  const handle = value.trim().replace(/^@+/, '').trim();
  return handle && handle.length <= MAX_SOCIAL_HANDLE_LENGTH ? handle : null;
}

/**
 * Columns to write for the handles present in a request body. Handles that were not
 * sent are left out (kept as they are); empty or invalid ones become null (cleared).
 */
function pickSocialHandles(payload = {}) {
  return Object.fromEntries(
    SOCIAL_HANDLE_FIELDS
      .filter((field) => payload[field] !== undefined)
      .map((field) => [field, normalizeSocialHandle(payload[field])]),
  );
}

/** Handles as returned by the API: always present, empty string when not set. */
function formatSocialHandles(user = {}) {
  return Object.fromEntries(SOCIAL_HANDLE_FIELDS.map((field) => [field, user[field] || '']));
}

module.exports = {
  SOCIAL_HANDLE_FIELDS,
  MAX_SOCIAL_HANDLE_LENGTH,
  pickSocialHandles,
  formatSocialHandles,
};
