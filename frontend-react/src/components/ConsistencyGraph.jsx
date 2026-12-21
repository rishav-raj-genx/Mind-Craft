import { useMemo, useRef, useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { BarChart2 } from 'lucide-react';
import { getIstDateKey } from '../utils/istDate';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EMPTY_ARRAY = Object.freeze([]);

function extractIstDateKey(value) {
  if (!value) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    return getIstDateKey(trimmed);
  }
  if (value instanceof Date) {
    return getIstDateKey(value);
  }
  const raw = value.date ?? value.activityDate;
  if (!raw) return '';
  return extractIstDateKey(raw);
}

/**
 * Maps activity count to a 5-level intensity level (0 to 4), or -1 for future days.
 */
function getIntensityLevel(count, isFuture) {
  if (isFuture) return -1;
  if (!count || count <= 0) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  return 4;
}

/**
 * Returns Tailwind classNames for each cell level in both light and dark modes.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function getCellColorClass(level) {
  switch (level) {
    case -1:
      return 'bg-transparent border border-dashed border-gray-200 dark:border-white/5 opacity-0 pointer-events-none';
    case 0:
      return 'bg-slate-100 dark:bg-[#1E1E2F] border border-slate-200/80 dark:border-[#2D2D44] hover:border-slate-400 dark:hover:border-slate-500';
    case 1:
      return 'bg-[#4C1D95] dark:bg-[#2E1065] border border-[#3B0764] hover:scale-110';
    case 2:
      return 'bg-[#7C3AED] dark:bg-[#6D28D9] border border-[#6D28D9] dark:border-[#7C3AED] hover:scale-110';
    case 3:
      return 'bg-[#BC84EE] dark:bg-[#A855F7] border border-[#A855F7] dark:border-[#BC84EE] hover:scale-110';
    case 4:
      return 'bg-[#DCFD8B] dark:bg-[#DCFD8B] border border-[#bef264] dark:border-[#DCFD8B] shadow-[0_0_6px_rgba(220,253,139,0.4)] dark:shadow-[0_0_10px_rgba(220,253,139,0.7)] hover:scale-110 text-slate-900';
    default:
      return 'bg-slate-100 dark:bg-[#1E1E2F] border border-slate-200/80 dark:border-[#2D2D44]';
  }
}

/**
 * ConsistencyGraph — Shared GitHub-style 52-week activity contribution heatmap.
 */
export default function ConsistencyGraph({
  activeDates = EMPTY_ARRAY,
  activityDays = EMPTY_ARRAY,
  streakData = null,
  title = 'Consistency Graph',
  subtitle = 'Past year',
  showCard = true,
  className = '',
}) {
  const scrollContainerRef = useRef(null);
  const [tooltip, setTooltip] = useState(null);

  const showTooltip = useCallback((event, text) => {
    if (!text) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 80), Math.max(80, viewportWidth - 80));
    const showBelow = rect.top < 48;
    setTooltip({
      text,
      x,
      y: showBelow ? rect.bottom + 8 : rect.top - 8,
      placement: showBelow ? 'bottom' : 'top',
    });
  }, []);

  const hideTooltip = useCallback(() => {
    setTooltip(null);
  }, []);

  // Ignore unstable empty-array fallbacks from callers so unchanged data stays memoized.
  const resolvedActivityDays = activityDays.length > 0
    ? activityDays
    : (streakData?.activityDays || EMPTY_ARRAY);
  const resolvedActiveDates = activeDates.length > 0
    ? activeDates
    : (streakData?.activeDates || EMPTY_ARRAY);

  // Normalize incoming activity data into a Map<YYYY-MM-DD, count>
  const activityMap = useMemo(() => {
    const map = new Map();

    if (resolvedActivityDays.length > 0) {
      for (const item of resolvedActivityDays) {
        if (!item) continue;
        const dateKey = extractIstDateKey(item);
        if (dateKey) {
          const count = typeof item.count === 'number'
            ? item.count
            : (Array.isArray(item.activityTypes) && item.activityTypes.length > 0 ? item.activityTypes.length : 1);
          map.set(dateKey, Math.max(map.get(dateKey) || 0, count));
        }
      }
    }

    for (const d of resolvedActiveDates) {
      if (!d) continue;
      const dateKey = extractIstDateKey(d);
      if (dateKey && !map.has(dateKey)) {
        map.set(dateKey, 1);
      }
    }

    return map;
  }, [resolvedActiveDates, resolvedActivityDays]);

  // Build 53-week (Sun-Sat) calendar grid ending on the upcoming Saturday of today (IST)
  const { columns, monthHeaders, totalActiveCount } = useMemo(() => {
    const todayStr = getIstDateKey();
    const today = new Date(`${todayStr}T00:00:00.000Z`);

    // Advance to upcoming Saturday (end of week) in IST
    const endDate = new Date(today);
    while (endDate.getUTCDay() !== 6) {
      endDate.setUTCDate(endDate.getUTCDate() + 1);
    }

    // Go back 52 full weeks (53 total columns) aligned to Sunday in IST
    const startDate = new Date(endDate);
    startDate.setUTCDate(endDate.getUTCDate() - (53 * 7) + 1);
    while (startDate.getUTCDay() !== 0) {
      startDate.setUTCDate(startDate.getUTCDate() - 1);
    }

    const cols = [];
    let activeInYearCount = 0;
    const currDate = new Date(startDate);

    while (currDate <= endDate) {
      const week = [];
      for (let row = 0; row < 7; row++) {
        const y = currDate.getUTCFullYear();
        const m = currDate.getUTCMonth();
        const d = currDate.getUTCDate();
        const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const isFuture = dateStr > todayStr;
        const count = activityMap.get(dateStr) || 0;

        if (!isFuture && count > 0) {
          activeInYearCount++;
        }

        const level = getIntensityLevel(count, isFuture);
        const formattedDate = currDate.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        });

        const tooltipText = isFuture
          ? ''
          : count > 0
          ? `${formattedDate} — ${count} ${count === 1 ? 'activity' : 'activities'}`
          : `No activity on ${formattedDate}`;

        week.push({
          date: dateStr,
          level,
          count,
          isFuture,
          formattedDate,
          tooltipText,
        });

        currDate.setUTCDate(currDate.getUTCDate() + 1);
      }

      cols.push(week);
    }

    // Month headers: place labels at month boundaries with >= 3 weeks separation
    const monthHeaderCandidates = [];
    let lastPlacedMonthKey = -1;
    let lastPlacedCol = -10;

    for (let c = 0; c < cols.length; c++) {
      const week = cols[c];
      let firstOfMonthDay = week.find((day) => {
        const parts = day.date.split('-');
        return parseInt(parts[2], 10) === 1;
      });

      if (c === 0 && !firstOfMonthDay) {
        // Only show start month if next month boundary is at least 3 weeks away
        const hasNextMonthSoon = cols.slice(1, 3).some((w) =>
          w.some((day) => parseInt(day.date.split('-')[2], 10) === 1)
        );
        if (!hasNextMonthSoon) {
          firstOfMonthDay = week[0];
        }
      }

      if (firstOfMonthDay) {
        const [y, m] = firstOfMonthDay.date.split('-').map(Number);
        const monthKey = y * 12 + (m - 1);
        if (monthKey !== lastPlacedMonthKey && (c - lastPlacedCol >= 3) && (cols.length - c >= 2)) {
          monthHeaderCandidates.push({
            col: c,
            label: MONTH_NAMES[m - 1],
          });
          lastPlacedMonthKey = monthKey;
          lastPlacedCol = c;
        }
      }
    }

    return {
      columns: cols,
      monthHeaders: monthHeaderCandidates,
      totalActiveCount: activeInYearCount,
    };
  }, [activityMap]);

  // Auto-scroll to the end (most recent month/today) on mount or data changes
  useEffect(() => {
    if (scrollContainerRef.current) {
      const { scrollWidth, scrollTo } = scrollContainerRef.current;
      if (typeof scrollTo === 'function') {
        scrollTo.call(scrollContainerRef.current, { left: scrollWidth, behavior: 'auto' });
      } else {
        // Keep the initial jump immediate in environments without Element.scrollTo.
        scrollContainerRef.current.scrollLeft = scrollWidth;
      }
    }
  }, [columns]);

  const content = (
    <div className="flex flex-col w-full">
      {/* Header bar */}
      <div className="flex justify-between items-center mb-5">
        <div className="flex items-center gap-2">
          <BarChart2 size={20} className="text-[#DCFD8B]" />
          <h3 className="font-bold text-gray-900 dark:text-white text-base sm:text-lg">
            {title}
          </h3>
        </div>
        {subtitle && (
          <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">
            {subtitle}
          </span>
        )}
      </div>

      {/* Heatmap Area */}
      <div
        ref={scrollContainerRef}
        onScroll={hideTooltip}
        className="w-full overflow-x-auto pb-2 select-none hide-scrollbar"
      >
        <div className="min-w-max flex flex-col py-1">
          {/* Month labels row */}
          <div className="flex items-center mb-2 pl-8">
            <div className="relative h-4 w-full" style={{ width: `${columns.length * 16}px` }}>
              {monthHeaders.map((mh) => (
                <span
                  key={`${mh.col}-${mh.label}`}
                  className="absolute text-[11px] font-semibold text-gray-500 dark:text-gray-400 tracking-tight select-none pointer-events-none"
                  style={{ left: `${mh.col * 16}px` }}
                >
                  {mh.label}
                </span>
              ))}
            </div>
          </div>

          {/* Grid with day-of-week labels */}
          <div className="flex gap-1.5 items-start">
            {/* Day of week labels (Mon, Wed, Fri) aligned with rows 1, 3, 5 */}
            <div className="flex flex-col gap-[3px] w-6 shrink-0 pt-[1px] select-none text-[10px] font-medium text-gray-400 dark:text-gray-500">
              <span className="h-[13px] leading-[13px]" aria-hidden="true" />
              <span className="h-[13px] leading-[13px]">Mon</span>
              <span className="h-[13px] leading-[13px]" aria-hidden="true" />
              <span className="h-[13px] leading-[13px]">Wed</span>
              <span className="h-[13px] leading-[13px]" aria-hidden="true" />
              <span className="h-[13px] leading-[13px]">Fri</span>
              <span className="h-[13px] leading-[13px]" aria-hidden="true" />
            </div>

            {/* Weeks columns */}
            <div className="flex gap-[3px]">
              {columns.map((week, cIdx) => (
                <div key={cIdx} className="flex flex-col gap-[3px]">
                  {week.map((cell, rIdx) => {
                    if (cell.level === -1) {
                      return <div key={`${cIdx}-${rIdx}`} className="w-[13px] h-[13px] opacity-0 pointer-events-none" />;
                    }

                    return (
                      <div
                        key={`${cIdx}-${rIdx}`}
                        tabIndex={0}
                        aria-label={cell.tooltipText}
                        onMouseEnter={(e) => showTooltip(e, cell.tooltipText)}
                        onMouseLeave={hideTooltip}
                        onFocus={(e) => showTooltip(e, cell.tooltipText)}
                        onBlur={hideTooltip}
                        className={`w-[13px] h-[13px] rounded-[2.5px] cursor-pointer transition-all duration-150 focus:outline-none focus:ring-1 focus:ring-focus-purple ${getCellColorClass(cell.level)}`}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Footer bar: Total active days summary + 5-level legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3 border-t border-gray-100 dark:border-white/5 text-xs text-gray-500 dark:text-gray-400">
        <span className="font-medium" data-testid="active-days-summary">
          <strong className="text-gray-800 dark:text-white font-semibold">
            {totalActiveCount}
          </strong>{' '}
          active {totalActiveCount === 1 ? 'day' : 'days'} in the past year
        </span>

        {/* 5-Level Intensity Legend */}
        <div className="flex items-center gap-1.5 font-medium ml-auto">
          <span className="text-[11px]">Less</span>
          <div className="flex gap-[3px] items-center">
            <div className={`w-3 h-3 rounded-[2px] ${getCellColorClass(0)}`} title="No activity" />
            <div className={`w-3 h-3 rounded-[2px] ${getCellColorClass(1)}`} title="1 activity" />
            <div className={`w-3 h-3 rounded-[2px] ${getCellColorClass(2)}`} title="2 activities" />
            <div className={`w-3 h-3 rounded-[2px] ${getCellColorClass(3)}`} title="3–4 activities" />
            <div className={`w-3 h-3 rounded-[2px] ${getCellColorClass(4)}`} title="5+ activities" />
          </div>
          <span className="text-[11px]">More</span>
        </div>
      </div>

      {tooltip && typeof document !== 'undefined' && createPortal(
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[9999] flex flex-col items-center"
          style={{
            left: `${tooltip.x}px`,
            top: `${tooltip.y}px`,
            transform: tooltip.placement === 'top' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
          }}
        >
          {tooltip.placement === 'bottom' && (
            <div className="w-1.5 h-1.5 bg-gray-900/95 dark:bg-[#12121E]/95 rotate-45 -mb-0.5 border-l border-t border-gray-700/60 dark:border-white/10" />
          )}
          <div className="bg-gray-900/95 dark:bg-[#12121E]/95 text-white text-[11px] font-medium py-1 px-2.5 rounded-md shadow-xl whitespace-nowrap border border-gray-700/60 dark:border-white/10 backdrop-blur-sm">
            {tooltip.text}
          </div>
          {tooltip.placement === 'top' && (
            <div className="w-1.5 h-1.5 bg-gray-900/95 dark:bg-[#12121E]/95 rotate-45 -mt-0.5 border-r border-b border-gray-700/60 dark:border-white/10" />
          )}
        </div>,
        document.body,
      )}
    </div>
  );

  if (!showCard) {
    return <div className={`w-full ${className}`}>{content}</div>;
  }

  return (
    <section
      className={`bg-white dark:bg-[#1C1C2E] border border-slate-200 dark:border-transparent rounded-[28px] sm:rounded-[32px] p-5 sm:p-6 shadow-sm dark:shadow-lg transition-colors overflow-hidden ${className}`}
    >
      {content}
    </section>
  );
}
