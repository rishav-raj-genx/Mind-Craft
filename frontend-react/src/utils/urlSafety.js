const SOCIAL_PLATFORM_CONFIG = {
  linkedin: { domain: 'linkedin.com', prefix: 'https://www.linkedin.com/in/' },
  github: { domain: 'github.com', prefix: 'https://github.com/' },
  leetcode: { domain: 'leetcode.com', prefix: 'https://leetcode.com/u/' },
  codeforces: { domain: 'codeforces.com', prefix: 'https://codeforces.com/profile/' },
  codechef: { domain: 'codechef.com', prefix: 'https://www.codechef.com/users/' },
};

const SAFE_IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

export function isAllowedDomainUrl(rawValue, domain) {
  if (!rawValue) return true;
  const trimmed = String(rawValue).trim();
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

export function getSafeHttpsUrl(rawValue, fallback = '#') {
  if (!rawValue) return fallback;
  try {
    const parsed = new URL(String(rawValue).trim());
    return parsed.protocol === 'https:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

export function getSafeWebUrl(rawValue, fallback = '') {
  if (!rawValue) return fallback;
  try {
    const parsed = new URL(String(rawValue).trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

export function getSafeMediaUrl(rawValue, fallback = '') {
  if (!rawValue) return fallback;
  const trimmed = String(rawValue).trim();
  if (SAFE_IMAGE_DATA_URI_RE.test(trimmed)) return trimmed;
  return getSafeHttpsUrl(trimmed, fallback);
}

export function getSafeSocialUrl(platform, value = '') {
  const raw = String(value).trim().replace(/^@+/, '');
  const config = SOCIAL_PLATFORM_CONFIG[platform];
  if (!raw || !config) return '#';

  if (/^https?:\/\//i.test(raw)) {
    return isAllowedDomainUrl(raw, config.domain) ? raw : '#';
  }

  const handle = raw
    .replace(/^www\./i, '')
    .replace(/^(linkedin\.com\/in\/|linkedin\.com\/pub\/|github\.com\/|leetcode\.com\/u\/|leetcode\.com\/|codeforces\.com\/profile\/|codechef\.com\/users\/)/i, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '');

  return handle ? `${config.prefix}${encodeURIComponent(handle)}` : '#';
}
