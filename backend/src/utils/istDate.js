const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Formats a Date into YYYY-MM-DD in India Standard Time (IST, UTC+05:30).
 * Day boundary flips at 00:00:00 IST (18:30:00 UTC).
 */
function toIstDateString(date = new Date()) {
  const target = date instanceof Date ? date : new Date(date);
  return new Date(target.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Returns the day of week (0 = Sunday .. 6 = Saturday) in IST.
 */
function getIstDayOfWeek(date = new Date()) {
  const target = date instanceof Date ? date : new Date(date);
  return new Date(target.getTime() + IST_OFFSET_MS).getUTCDay();
}

module.exports = {
  IST_OFFSET_MS,
  toIstDateString,
  getIstDayOfWeek,
};
