export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Returns YYYY-MM-DD in India Standard Time (IST, UTC+05:30).
 * Flips at 12:00:00 AM IST (18:30:00 UTC) regardless of browser timezone.
 */
export function getIstDateString(date = new Date()) {
  const target = date instanceof Date ? date : new Date(date);
  return new Date(target.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
