const IST_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const istHourFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: IST_TIMEZONE,
  hour: 'numeric',
  hour12: false,
});

/**
 * Formats a Date (or ISO string / YYYY-MM-DD key) into YYYY-MM-DD in India Standard Time (Asia/Kolkata).
 * Day boundary flips strictly at 12:00:00 AM IST (18:30:00 UTC).
 */
function getIstDateKey(date = new Date()) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    return date.trim();
  }
  const target = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(target.getTime())) {
    return istDateFormatter.format(new Date());
  }
  return istDateFormatter.format(target);
}

/**
 * Converts a Date or date key into the canonical UTC-midnight Date used by Prisma @db.Date columns.
 */
function toIstActivityDate(date = new Date()) {
  const dateKey = getIstDateKey(date);
  return new Date(`${dateKey}T00:00:00.000Z`);
}

/**
 * Returns the day of week (0 = Sunday .. 6 = Saturday) in IST.
 */
function getIstDayOfWeek(date = new Date()) {
  return toIstActivityDate(date).getUTCDay();
}

/**
 * Returns the hour of day (0..23) in IST.
 */
function getIstHour(date = new Date()) {
  const target = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(target.getTime())) {
    return getIstHour(new Date());
  }
  const hour = Number.parseInt(istHourFormatter.format(target), 10);
  return Number.isFinite(hour) ? hour % 24 : 0;
}

module.exports = {
  IST_TIMEZONE,
  IST_OFFSET_MS,
  getIstDateKey,
  toIstDateString: getIstDateKey,
  toIstActivityDate,
  getIstDayOfWeek,
  getIstHour,
};
