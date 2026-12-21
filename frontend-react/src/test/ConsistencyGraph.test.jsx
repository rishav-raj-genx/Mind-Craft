import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import ConsistencyGraph from '../components/ConsistencyGraph';

describe('ConsistencyGraph Component', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders title, subtitle, day-of-week labels, and legend', () => {
    render(
      <ConsistencyGraph
        title="Contribution Heatmap"
        subtitle="Last 365 Days"
        activeDates={[]}
      />
    );

    expect(screen.getByText('Contribution Heatmap')).toBeInTheDocument();
    expect(screen.getByText('Last 365 Days')).toBeInTheDocument();

    // Day of week labels
    expect(screen.getByText('Mon')).toBeInTheDocument();
    expect(screen.getByText('Wed')).toBeInTheDocument();
    expect(screen.getByText('Fri')).toBeInTheDocument();

    // Legend
    expect(screen.getByText('Less')).toBeInTheDocument();
    expect(screen.getByText('More')).toBeInTheDocument();
    expect(screen.getByTestId('active-days-summary')).toHaveTextContent('0 active days in the past year');
  });

  it('renders correctly with activeDates and activityDays', () => {
    // Current IST date to ensure active count falls within the past year
    const nowLocal = new Date();
    const utcMs = nowLocal.getTime() + (nowLocal.getTimezoneOffset() * 60000);
    const today = new Date(utcMs + (5.5 * 60 * 60 * 1000));
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

    render(
      <ConsistencyGraph
        activeDates={[todayStr]}
        activityDays={[{ date: yesterdayStr, count: 3 }]}
      />
    );

    expect(screen.getByTestId('active-days-summary')).toHaveTextContent('2 active days in the past year');
  });

  it('does not rebuild the calendar grid when callers pass fresh empty-array fallbacks', () => {
    const streakData = { activeDates: [], activityDays: [] };
    const dateFormatSpy = vi.spyOn(Date.prototype, 'toLocaleDateString');
    const { rerender } = render(
      <ConsistencyGraph activeDates={[]} activityDays={[]} streakData={streakData} />
    );
    const initialFormatCalls = dateFormatSpy.mock.calls.length;

    rerender(
      <ConsistencyGraph activeDates={[]} activityDays={[]} streakData={streakData} />
    );

    expect(initialFormatCalls).toBeGreaterThan(0);
    expect(dateFormatSpy).toHaveBeenCalledTimes(initialFormatCalls);
    dateFormatSpy.mockRestore();
  });

  it('snaps the initial scroll position to the latest week without smooth scrolling', () => {
    const originalScrollTo = HTMLElement.prototype.scrollTo;
    const originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    const scrollTo = vi.fn();
    HTMLElement.prototype.scrollTo = scrollTo;
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get: () => 848,
    });

    try {
      render(<ConsistencyGraph />);
      const scrollContainer = document.querySelector('.overflow-x-auto');

      expect(scrollTo).toHaveBeenCalledWith({ left: 848, behavior: 'auto' });
      expect(scrollContainer.className).not.toContain('scroll-smooth');
    } finally {
      HTMLElement.prototype.scrollTo = originalScrollTo;
      if (originalScrollWidth) {
        Object.defineProperty(HTMLElement.prototype, 'scrollWidth', originalScrollWidth);
      } else {
        delete HTMLElement.prototype.scrollWidth;
      }
    }
  });

  it('marks Dec 3 active at 2:30 AM IST (2026-12-02T21:00:00Z) and renders a single non-native hover tooltip', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T21:00:00.000Z'));

    render(
      <ConsistencyGraph
        activeDates={['2026-12-03']}
        activityDays={[{ date: '2026-12-03', count: 1 }]}
      />
    );

    expect(screen.getByTestId('active-days-summary')).toHaveTextContent('1 active day in the past year');

    const dec3Cell = screen.getByLabelText('Dec 3, 2026 — 1 activity');
    expect(dec3Cell).not.toHaveAttribute('title');

    fireEvent.mouseEnter(dec3Cell);
    const tooltips = screen.getAllByRole('tooltip');
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0]).toHaveTextContent('Dec 3, 2026 — 1 activity');

    fireEvent.mouseLeave(dec3Cell);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
