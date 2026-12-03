import { describe, it, expect, beforeEach } from 'vitest';
import { readCache, writeCache, clearCache } from '../utils/cache';

describe('Frontend auth & cache clearing', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clearCache removes all mindcraft-cache entries without deleting unrelated keys', () => {
    writeCache('chat-history:thread-1', [{ text: 'private message' }]);
    writeCache('chat-detail:thread-1', { partner: { name: 'Alice' } });
    localStorage.setItem('unrelated-theme', 'dark');

    expect(readCache('chat-history:thread-1', [])).toHaveLength(1);

    clearCache();

    expect(readCache('chat-history:thread-1', [])).toEqual([]);
    expect(readCache('chat-detail:thread-1', null)).toBeNull();
    expect(localStorage.getItem('unrelated-theme')).toBe('dark');
  });
});
