const CACHE_PREFIX = 'mindcraft-cache:';

export const readCache = (key, fallback) => {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${key}`);
    if (!raw) return fallback;
    return JSON.parse(raw).data ?? fallback;
  } catch {
    return fallback;
  }
};

export const writeCache = (key, data) => {
  try {
    localStorage.setItem(`${CACHE_PREFIX}${key}`, JSON.stringify({
      data,
      savedAt: Date.now(),
    }));
  } catch {
    // Ignore storage pressure/private-mode failures.
  }
};

export const clearCache = () => {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(CACHE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Ignore storage access failures.
  }
};
