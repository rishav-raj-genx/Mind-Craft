import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cwd } from 'node:process';
import { describe, it, expect } from 'vitest';

// The PWA manifest declares icons/icon-192.png and icons/icon-512.png, and
// vite-plugin-pwa precaches every PNG under public/. The files must really be
// small PNGs of the declared sizes. Vitest runs from the frontend-react root.
const PUBLIC_DIR = join(cwd(), 'public');
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readPng(relPath) {
  return readFileSync(join(PUBLIC_DIR, relPath));
}

function isPng(buf) {
  return PNG_SIGNATURE.every((byte, i) => buf[i] === byte);
}

describe('PWA icon assets', () => {
  it('icon-192.png is a PNG', () => {
    expect(isPng(readPng('icons/icon-192.png'))).toBe(true);
  });

  it('icon-192.png is 192x192', () => {
    const buf = readPng('icons/icon-192.png');
    expect(buf.readUInt32BE(16)).toBe(192); // IHDR width
    expect(buf.readUInt32BE(20)).toBe(192); // IHDR height
  });

  it('icon-192.png is under 30 KB', () => {
    expect(readPng('icons/icon-192.png').length < 30 * 1024).toBe(true);
  });

  it('icon-512.png is a 512x512 PNG', () => {
    const buf = readPng('icons/icon-512.png');
    expect(isPng(buf)).toBe(true);
    expect(buf.readUInt32BE(16)).toBe(512); // IHDR width
    expect(buf.readUInt32BE(20)).toBe(512); // IHDR height
  });

  it('icon-512.png is under 80 KB', () => {
    expect(readPng('icons/icon-512.png').length < 80 * 1024).toBe(true);
  });

  it('favicon.png is a PNG under 30 KB', () => {
    const buf = readPng('favicon.png');
    expect(isPng(buf)).toBe(true);
    expect(buf.length < 30 * 1024).toBe(true);
  });
});
