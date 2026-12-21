import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';

// Node 26 exposes an experimental global localStorage that is unavailable
// unless a storage file is configured. Provide deterministic in-memory storage
// for jsdom tests instead of relying on the host Node runtime's implementation.
const storage = new Map();
const localStorageMock = {
  get length() {
    return storage.size;
  },
  clear() {
    storage.clear();
  },
  getItem(key) {
    const normalizedKey = String(key);
    return storage.has(normalizedKey) ? storage.get(normalizedKey) : null;
  },
  key(index) {
    return Array.from(storage.keys())[index] ?? null;
  },
  removeItem(key) {
    storage.delete(String(key));
  },
  setItem(key, value) {
    storage.set(String(key), String(value));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: localStorageMock,
});
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: localStorageMock,
});

beforeEach(() => {
  localStorage.clear();
});
