export const IST_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const istTimePartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: IST_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Returns YYYY-MM-DD in India Standard Time (Asia/Kolkata).
 * Flips strictly at 12:00:00 AM IST (18:30:00 UTC) regardless of browser timezone.
 */
export function getIstDateKey(date = new Date()) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    return date.trim();
  }
  const target = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(target.getTime())) {
    return istDateFormatter.format(new Date());
  }
  return istDateFormatter.format(target);
}

export const getIstDateString = getIstDateKey;

/**
 * Returns milliseconds remaining until the next 12:00:00 AM IST boundary.
 */
export function msUntilNextIstMidnight(now = new Date()) {
  const target = now instanceof Date ? now : new Date(now);
  const parts = Object.fromEntries(
    istTimePartsFormatter.formatToParts(target).map((p) => [p.type, p.value]),
  );
  const hour = Number.parseInt(parts.hour, 10) % 24;
  const minute = Number.parseInt(parts.minute, 10);
  const second = Number.parseInt(parts.second, 10);
  const msIntoDay = ((hour * 3600) + (minute * 60) + second) * 1000 + target.getMilliseconds();
  const remaining = 86400000 - msIntoDay;
  return remaining > 0 ? remaining : 86400000;
}
