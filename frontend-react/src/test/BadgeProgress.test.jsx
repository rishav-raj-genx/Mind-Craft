import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import BadgeProgress from '../pages/BadgeProgress';
import * as authContext from '../context/AuthContext';
import * as gamificationHooks from '../hooks/useGamification';

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../hooks/useGamification', () => ({
  useBadges: vi.fn(),
}));

const ALL_20_BADGES = [
  { id: 'first_step', slug: 'first_step', name: 'First Step', emoji: '👋', icon: '👋', description: 'Completed your Mindcraft profile and joined the community', level: 1, maxLevel: 1, unlocked: true, isMaxed: true, current: 1, target: 1, currentValue: 1, nextThreshold: 1, progress: 100, progressLabel: '1/1', tokenReward: 10, color: 'from-emerald-500/20 to-teal-400/10', borderColor: 'border-emerald-400/30', iconColor: 'text-emerald-500' },
  { id: 'streak_champion', slug: 'streak_champion', name: 'Streak Champion', emoji: '🔥', icon: '🔥', description: 'Maintain a daily streak', level: 1, maxLevel: 4, unlocked: true, isMaxed: false, current: 1, target: 7, currentValue: 1, nextThreshold: 7, progress: 0, progressLabel: '1/7', tokenReward: 15, color: 'from-orange-500/20 to-orange-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'session_pro', slug: 'session_pro', name: 'Session Pro', emoji: '📚', icon: '📚', description: 'Complete tutoring sessions', level: 0, maxLevel: 4, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 20, color: 'from-green-500/20 to-success-lime/10', borderColor: 'border-success-lime/30', iconColor: 'text-success-lime' },
  { id: 'study_scholar', slug: 'study_scholar', name: 'Study Scholar', emoji: '⏱️', icon: '⏱️', description: 'Log study hours in completed sessions', level: 0, maxLevel: 4, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 20, color: 'from-sky-500/20 to-cyan-400/10', borderColor: 'border-sky-400/30', iconColor: 'text-sky-500' },
  { id: 'dsa_master', slug: 'dsa_master', name: 'DSA Master', emoji: '💻', icon: '💻', description: 'DSA-related sessions', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 3, currentValue: 0, nextThreshold: 3, progress: 0, progressLabel: '0/3', tokenReward: 25, color: 'from-green-500/20 to-success-lime/10', borderColor: 'border-success-lime/30', iconColor: 'text-green-600' },
  { id: 'late_night_learner', slug: 'late_night_learner', name: 'Late Night Learner', emoji: '🌙', icon: '🌙', description: 'Sessions after midnight', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 15, color: 'from-purple-500/20 to-focus-purple/10', borderColor: 'border-focus-purple/30', iconColor: 'text-focus-purple' },
  { id: 'problem_solver', slug: 'problem_solver', name: 'Problem Solver', emoji: '🐛', icon: '🐛', description: 'Answer doubts in the forum', level: 0, maxLevel: 4, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 20, color: 'from-orange-500/20 to-orange-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'helpful_peer', slug: 'helpful_peer', name: 'Helpful Peer', emoji: '💡', icon: '💡', description: 'Post doubts and deliver accepted solutions', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 20, color: 'from-amber-500/20 to-yellow-400/10', borderColor: 'border-amber-400/30', iconColor: 'text-amber-500' },
  { id: 'mentor', slug: 'mentor', name: 'Mentor', emoji: '🎓', icon: '🎓', description: 'Teach sessions as a tutor', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 3, currentValue: 0, nextThreshold: 3, progress: 0, progressLabel: '0/3', tokenReward: 25, color: 'from-blue-500/20 to-blue-400/10', borderColor: 'border-blue-400/30', iconColor: 'text-blue-600' },
  { id: 'top_rated', slug: 'top_rated', name: 'Top Rated', emoji: '⭐', icon: '⭐', description: 'Earn high ratings (avg ≥ 4.0)', level: 0, maxLevel: 4, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 25, color: 'from-yellow-500/20 to-yellow-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'social_butterfly', slug: 'social_butterfly', name: 'Social Butterfly', emoji: '🤝', icon: '🤝', description: 'Connect and study with peer mates', level: 0, maxLevel: 4, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 20, color: 'from-pink-500/20 to-pink-400/10', borderColor: 'border-pink-400/30', iconColor: 'text-pink-500' },
  { id: 'wealthy_mind', slug: 'wealthy_mind', name: 'Wealthy Mind', emoji: '🪙', icon: '🪙', description: 'Accumulate Mind Tokens', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 25, target: 100, currentValue: 25, nextThreshold: 100, progress: 25, progressLabel: '25/100', tokenReward: 25, color: 'from-yellow-500/20 to-yellow-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'weekly_warrior', slug: 'weekly_warrior', name: 'Weekly Warrior', emoji: '⚡', icon: '⚡', description: 'Maintained a perfect 7-day study streak this week', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 1, currentValue: 0, nextThreshold: 1, progress: 0, progressLabel: '0/1', tokenReward: 50, color: 'from-amber-500/20 to-yellow-400/10', borderColor: 'border-amber-400/30', iconColor: 'text-amber-500' },
  { id: 'spark_starter', slug: 'spark_starter', name: 'Spark Starter', emoji: '🌱', icon: '🌱', description: 'Achieved a 3-day daily consistency streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 3, currentValue: 1, nextThreshold: 3, progress: 33, progressLabel: '1/3', tokenReward: 15, color: 'from-emerald-500/20 to-green-400/10', borderColor: 'border-emerald-400/30', iconColor: 'text-emerald-500' },
  { id: '7_day_streak', slug: '7_day_streak', name: '7-Day Streak', emoji: '🔥', icon: '🔥', description: 'Achieved a consecutive 7-day study streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 7, currentValue: 1, nextThreshold: 7, progress: 14, progressLabel: '1/7', tokenReward: 25, color: 'from-orange-500/20 to-red-400/10', borderColor: 'border-orange-400/30', iconColor: 'text-orange-500' },
  { id: 'fortnight_focus', slug: 'fortnight_focus', name: 'Fortnight Focus', emoji: '🔥', icon: '🔥', description: 'Achieved a 14-day study streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 14, currentValue: 1, nextThreshold: 14, progress: 7, progressLabel: '1/14', tokenReward: 35, color: 'from-red-500/20 to-orange-400/10', borderColor: 'border-red-400/30', iconColor: 'text-red-500' },
  { id: 'monthly_master', slug: 'monthly_master', name: 'Monthly Master', emoji: '🏆', icon: '🏆', description: 'Achieved a 30-day consistency streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 30, currentValue: 1, nextThreshold: 30, progress: 3, progressLabel: '1/30', tokenReward: 50, color: 'from-yellow-500/20 to-amber-400/10', borderColor: 'border-yellow-400/30', iconColor: 'text-yellow-500' },
  { id: 'discipline_king', slug: 'discipline_king', name: 'Discipline King', emoji: '💎', icon: '💎', description: 'Achieved a 60-day consistency streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 60, currentValue: 1, nextThreshold: 60, progress: 2, progressLabel: '1/60', tokenReward: 75, color: 'from-cyan-500/20 to-blue-400/10', borderColor: 'border-cyan-400/30', iconColor: 'text-cyan-500' },
  { id: 'century_legend', slug: 'century_legend', name: 'Century Legend', emoji: '👑', icon: '👑', description: 'Achieved an epic 100-day consistency streak', level: 0, maxLevel: 1, unlocked: false, isMaxed: false, current: 1, target: 100, currentValue: 1, nextThreshold: 100, progress: 1, progressLabel: '1/100', tokenReward: 150, color: 'from-purple-500/20 to-yellow-400/10', borderColor: 'border-purple-400/30', iconColor: 'text-purple-500' },
  { id: 'master_tutor', slug: 'master_tutor', name: 'Master Tutor', emoji: '🎖️', icon: '🎖️', description: 'Recognized master tutor with exceptional feedback across sessions', level: 0, maxLevel: 3, unlocked: false, isMaxed: false, current: 0, target: 10, currentValue: 0, nextThreshold: 10, progress: 0, progressLabel: '0/10', tokenReward: 50, color: 'from-indigo-500/20 to-purple-400/10', borderColor: 'border-indigo-400/30', iconColor: 'text-indigo-500' },
];

const TWO_EARNED_BADGES = [
  {
    id: 'first_step',
    slug: 'first_step',
    name: 'First Step',
    description: 'Completed your Mindcraft profile and joined the community',
    icon: '👋',
    emoji: '👋',
    tier: 'gold',
    level: 1,
    earnedAt: '2026-12-02T10:00:00.000Z',
    tokenReward: 10,
    unlocked: true,
  },
  {
    id: 'streak_champion',
    slug: 'streak_champion',
    name: 'Streak Champion',
    description: 'Maintain a daily streak',
    icon: '🔥',
    emoji: '🔥',
    tier: 'bronze',
    level: 1,
    earnedAt: '2026-12-02T10:00:00.000Z',
    tokenReward: 15,
    unlocked: true,
  },
];

describe('BadgeProgress Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authContext.useAuth.mockReturnValue({
      currentUser: { uid: 'clerk-user-1', name: 'Tester' },
    });
    gamificationHooks.useBadges.mockReturnValue({
      isLoading: false,
      data: {
        data: {
          badges: ALL_20_BADGES,
          earnedBadges: TWO_EARNED_BADGES,
          earnedCount: 2,
          totalEarned: 2,
          totalSessions: 0,
          sessionHistory: [],
          badgeHistory: TWO_EARNED_BADGES,
        },
      },
    });
  });

  it('renders all 20 badges in the catalog with top navbar clearance', () => {
    const { container } = render(
      <MemoryRouter>
        <BadgeProgress />
      </MemoryRouter>,
    );

    expect(container.firstChild).toHaveClass('pt-24');
    ALL_20_BADGES.forEach((badge) => {
      expect(screen.getByText(badge.name)).toBeInTheDocument();
    });
  });

  it('renders the 2 earned badge cards when earnedCount is 2 and never shows empty state', () => {
    render(
      <MemoryRouter>
        <BadgeProgress />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('badges-earned-count')).toHaveTextContent('2');

    fireEvent.click(screen.getByText('Badges Earned'));

    expect(screen.queryByText(/No badges earned yet/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('earned-badge-card-first_step')).toBeInTheDocument();
    expect(screen.getByTestId('earned-badge-card-streak_champion')).toBeInTheDocument();
    expect(screen.getAllByText('LV.1')).toHaveLength(2);
    expect(screen.getByText('🪙 +10')).toBeInTheDocument();
    expect(screen.getByText('🪙 +15')).toBeInTheDocument();
  });

  it('shows empty state only when earnedBadges is empty', () => {
    gamificationHooks.useBadges.mockReturnValue({
      isLoading: false,
      data: {
        data: {
          badges: ALL_20_BADGES.map((b) => ({ ...b, level: 0, unlocked: false })),
          earnedBadges: [],
          earnedCount: 0,
          totalEarned: 0,
          totalSessions: 0,
          sessionHistory: [],
          badgeHistory: [],
        },
      },
    });

    render(
      <MemoryRouter>
        <BadgeProgress />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('badges-earned-count')).toHaveTextContent('0');
    fireEvent.click(screen.getByText('Badges Earned'));
    expect(screen.getByText('No badges earned yet. Keep going!')).toBeInTheDocument();
  });

  it('filters All Badges between All, Unlocked, and In Progress', () => {
    render(
      <MemoryRouter>
        <BadgeProgress />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Unlocked' }));
    expect(screen.getByText('First Step')).toBeInTheDocument();
    expect(screen.getByText('Streak Champion')).toBeInTheDocument();
    expect(screen.queryByText('Session Pro')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'In Progress' }));
    expect(screen.queryByText('First Step')).not.toBeInTheDocument();
    expect(screen.getByText('Session Pro')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    expect(screen.getByText('First Step')).toBeInTheDocument();
    expect(screen.getByText('Session Pro')).toBeInTheDocument();
  });
});
