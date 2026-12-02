import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useBadges } from '../hooks/useGamification';
import {
  ArrowLeft, Flame, Code, Moon, Bug, BookOpen, GraduationCap,
  Trophy, Star, Users, Loader2, ChevronDown, ChevronUp, Coins,
  Zap, Sprout, Gem, Crown, Award, Footprints, Clock, Lightbulb,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

// ─── Badge Icon Mapper ────────────────────────────────────────────────────────
const BADGE_ICONS = {
  first_step: Footprints,
  streak_champion: Flame,
  session_pro: BookOpen,
  study_scholar: Clock,
  dsa_master: Code,
  late_night_learner: Moon,
  problem_solver: Bug,
  helpful_peer: Lightbulb,
  mentor: GraduationCap,
  top_rated: Star,
  social_butterfly: Users,
  wealthy_mind: Coins,
  weekly_warrior: Zap,
  spark_starter: Sprout,
  '7_day_streak': Flame,
  fortnight_focus: Flame,
  monthly_master: Trophy,
  discipline_king: Gem,
  century_legend: Crown,
  master_tutor: Award,
};

// ─── Badge unlock shimmer overlay ─────────────────────────────────────────────
const ShimmerBadge = ({ level }) =>
  level > 0 ? (
    <motion.span
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ type: 'spring', stiffness: 400, damping: 12 }}
      className="absolute -top-2 -right-2 bg-success-lime text-green-900 text-[9px] font-bold px-2 py-0.5 rounded-full shadow-[0_0_12px_rgba(220,253,139,0.5)] border border-success-lime/60 uppercase tracking-wide"
    >
      Lv.{level}
    </motion.span>
  ) : null;

// ─── Badge card animation variants ─────────────────────────────────────────────
const cardVariants = {
  hidden: { opacity: 0, y: 30, scale: 0.93 },
  visible: (i) => ({
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      delay: i * 0.05,
      duration: 0.4,
      type: 'spring',
      stiffness: 280,
      damping: 22,
    },
  }),
};

// ─── Progress bar animation ────────────────────────────────────────────────────
const AnimatedProgressBar = ({ progress, delay = 0 }) => (
  <div className="w-full bg-gray-200 dark:bg-surface-raised rounded-full h-2.5 overflow-hidden">
    <motion.div
      className="h-full rounded-full bg-gradient-to-r from-success-lime to-focus-purple"
      initial={{ width: 0 }}
      animate={{ width: `${progress}%` }}
      transition={{ duration: 0.8, delay, ease: 'easeOut' }}
    />
  </div>
);

// ─── Format timestamp ─────────────────────────────────────────────────────────
const formatDate = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

function resolveUnifiedEarnedBadges(badgeData, badges) {
  if (Array.isArray(badgeData?.earnedBadges)) {
    return badgeData.earnedBadges;
  }

  const byId = new Map();
  const badgeMap = new Map((badges || []).map((b) => [b.id, b]));

  for (const b of badges || []) {
    if (b.unlocked || b.level > 0) {
      byId.set(b.id, {
        id: b.id,
        slug: b.slug || b.id,
        name: b.name,
        description: b.description || '',
        icon: b.icon || b.emoji || '🏆',
        emoji: b.emoji || b.icon || '🏆',
        tier: b.tier || 'bronze',
        level: b.level || 1,
        earnedAt: b.earnedAt || null,
        tokenReward: b.tokenReward ?? 15,
      });
    }
  }

  for (const h of badgeData?.badgeHistory || []) {
    const id = h.badgeId || h.id;
    if (!id) continue;
    const def = badgeMap.get(id);
    const existing = byId.get(id);
    byId.set(id, {
      id,
      slug: id,
      name: h.name || h.badgeName || def?.name || id,
      description: h.description || def?.description || '',
      icon: h.icon || h.emoji || def?.emoji || '🏆',
      emoji: h.emoji || h.icon || def?.emoji || '🏆',
      tier: h.tier || def?.tier || 'bronze',
      level: Math.max(existing?.level || 0, h.level || 1),
      earnedAt: h.earnedAt || existing?.earnedAt || null,
      tokenReward: h.tokenReward ?? def?.tokenReward ?? 15,
    });
  }

  return Array.from(byId.values());
}

// ─── Session History Panel ─────────────────────────────────────────────────────
const SessionHistoryPanel = ({ sessions, onClose }) => (
  <motion.div
    initial={{ opacity: 0, height: 0 }}
    animate={{ opacity: 1, height: 'auto' }}
    exit={{ opacity: 0, height: 0 }}
    transition={{ duration: 0.3 }}
    className="overflow-hidden"
  >
    <div className="mt-4 pt-4 border-t border-gray-200 dark:border-surface-raised">
      <div className="flex justify-between items-center mb-3">
        <h4 className="font-label-lg text-label-lg text-gray-700 dark:text-on-surface">Session History</h4>
        <button onClick={onClose} aria-label="Close session history" className="text-gray-400 hover:text-gray-600 dark:hover:text-on-surface-variant">
          <ChevronUp size={16} />
        </button>
      </div>
      {sessions.length === 0 ? (
        <p className="font-body-sm text-body-sm text-gray-400 dark:text-on-surface-variant italic">No sessions yet. Start studying to earn this badge!</p>
      ) : (
        <div className="flex flex-col gap-2 max-h-[200px] overflow-y-auto">
          {sessions.map((s, i) => (
            <div key={s.sessionId || i} className="flex items-center gap-3 py-2 px-3 bg-gray-50 dark:bg-surface-raised/50 rounded-xl">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                s.role === 'teacher' ? 'bg-blue-100 dark:bg-blue-500/20' : 'bg-green-100 dark:bg-green-500/20'
              }`}>
                {s.role === 'teacher'
                  ? <GraduationCap size={14} className="text-blue-600 dark:text-blue-400" />
                  : <BookOpen size={14} className="text-green-600 dark:text-green-400" />}
              </div>
              <div className="flex-1 min-w-0">
                <span className="font-body-sm text-body-sm text-gray-800 dark:text-on-surface truncate block">{s.skill}</span>
                <span className="font-label-md text-[10px] text-gray-400 dark:text-on-surface-variant">{formatDate(s.scheduledAt)} · {s.mode}</span>
              </div>
              {s.rating > 0 && (
                <div className="flex items-center gap-1">
                  <Star size={12} className="text-yellow-500 fill-yellow-500" />
                  <span className="font-label-md text-[11px] text-gray-600 dark:text-on-surface-variant">{s.rating}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  </motion.div>
);

// ─── Earned Badges Grid Panel ──────────────────────────────────────────────────
const EarnedBadgesPanel = ({ earnedBadges, onClose }) => (
  <motion.div
    initial={{ opacity: 0, height: 0 }}
    animate={{ opacity: 1, height: 'auto' }}
    exit={{ opacity: 0, height: 0 }}
    transition={{ duration: 0.3 }}
    className="overflow-hidden"
  >
    <div className="mt-4 pt-4 border-t border-gray-200 dark:border-surface-raised">
      <div className="flex justify-between items-center mb-3">
        <h4 className="font-label-lg text-label-lg text-gray-700 dark:text-on-surface">
          Badges Earned ({earnedBadges.length})
        </h4>
        <button onClick={onClose} aria-label="Close badges earned" className="text-gray-400 hover:text-gray-600 dark:hover:text-on-surface-variant">
          <ChevronUp size={16} />
        </button>
      </div>
      {earnedBadges.length === 0 ? (
        <p className="font-body-sm text-body-sm text-gray-400 dark:text-on-surface-variant italic">
          No badges earned yet. Keep going!
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[340px] overflow-y-auto pr-1">
          {earnedBadges.map((b, i) => {
            const IconComp = BADGE_ICONS[b.id || b.slug] || Trophy;
            const formattedEarnedDate = b.earnedAt ? formatDate(b.earnedAt) : '';
            const reward = Number(b.tokenReward) || 15;

            return (
              <div
                key={b.id || b.slug || i}
                data-testid={`earned-badge-card-${b.id || b.slug || i}`}
                className="relative flex flex-col gap-2.5 p-3.5 rounded-2xl bg-gradient-to-br from-purple-50/80 via-white to-lime-50/70 dark:from-surface-raised dark:via-surface-container dark:to-purple-950/20 border border-purple-200/80 dark:border-success-lime/25 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="w-11 h-11 rounded-xl bg-white dark:bg-surface-container-high border border-purple-200/70 dark:border-success-lime/40 shadow-[0_0_16px_rgba(124,58,237,0.18)] dark:shadow-[0_0_16px_rgba(220,253,139,0.22)] flex items-center justify-center flex-shrink-0">
                    <span className="text-xl leading-none">
                      {b.icon || b.emoji || <IconComp size={20} className="text-focus-purple" />}
                    </span>
                  </div>
                  <span className="bg-success-lime text-green-950 text-[10px] font-bold px-2.5 py-0.5 rounded-full border border-success-lime/70 uppercase tracking-wider shadow-[0_0_10px_rgba(220,253,139,0.45)]">
                    LV.{b.level || 1}
                  </span>
                </div>

                <div className="min-w-0">
                  <h5 className="font-body-md text-sm font-bold text-gray-900 dark:text-on-surface truncate">
                    {b.name || b.badgeName}
                  </h5>
                  {b.description && (
                    <p className="font-body-sm text-xs text-gray-500 dark:text-on-surface-variant line-clamp-2 mt-0.5">
                      {b.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 mt-auto border-t border-gray-200/70 dark:border-surface-raised text-[11px]">
                  <span className="text-gray-500 dark:text-on-surface-variant font-medium">
                    {formattedEarnedDate ? `Earned ${formattedEarnedDate}` : 'Unlocked'}
                  </span>
                  <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-500/15 px-2 py-0.5 rounded-full">
                    🪙 +{reward}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  </motion.div>
);

const FILTER_OPTIONS = [
  { id: 'all', label: 'All' },
  { id: 'unlocked', label: 'Unlocked' },
  { id: 'in_progress', label: 'In Progress' },
];

// ─── Page ─────────────────────────────────────────────────────────────────────
const BadgeProgress = () => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const { data: badgesResponse, isLoading } = useBadges(currentUser?.uid);
  const badgeData = badgesResponse?.data || badgesResponse || null;
  const loading = isLoading && !badgeData;

  const [expandedBadge, setExpandedBadge] = useState(null);
  const [showSessions, setShowSessions] = useState(false);
  const [showBadgeHistory, setShowBadgeHistory] = useState(false);
  const [activeFilter, setActiveFilter] = useState('all');

  const badges = useMemo(() => badgeData?.badges || [], [badgeData]);
  const earnedBadges = useMemo(
    () => resolveUnifiedEarnedBadges(badgeData, badges),
    [badgeData, badges],
  );
  const totalEarned = earnedBadges.length;
  const totalSessions = badgeData?.totalSessions || 0;
  const sessionHistory = badgeData?.sessionHistory || [];

  const filteredBadges = useMemo(() => {
    if (activeFilter === 'unlocked') {
      return badges.filter((b) => b.unlocked || b.level > 0);
    }
    if (activeFilter === 'in_progress') {
      return badges.filter((b) => !(b.unlocked || b.level > 0));
    }
    return badges;
  }, [activeFilter, badges]);

  // ── Loading State ─────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 pt-24 sm:pt-28">
        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}>
          <Loader2 size={32} className="text-focus-purple" />
        </motion.div>
        <span className="text-gray-500 dark:text-on-surface-variant font-body-md">Loading badges…</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 pt-24 sm:pt-28">
      {/* Header */}
      <header className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} aria-label="Go back" className="p-2 -ml-2 rounded-full hover:bg-gray-100 dark:hover:bg-surface-container transition-colors">
          <ArrowLeft size={20} className="text-gray-700 dark:text-on-surface" />
        </button>
        <h2 className="font-headline-md text-headline-md text-gray-900 dark:text-on-surface">Your Badges</h2>
      </header>

      {/* Hero Stats */}
      <motion.section
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="bg-white dark:bg-surface-container-low rounded-[24px] p-8 shadow-lg dark:shadow-[0px_10px_30px_rgba(0,0,0,0.3)] transition-colors relative overflow-hidden"
      >
        <div className="absolute top-0 right-0 w-40 h-40 bg-focus-purple/10 rounded-full blur-3xl pointer-events-none" />

        <h2 className="font-headline-lg text-headline-lg text-gray-900 dark:text-on-surface mb-2">My Progress</h2>
        <p className="font-body-md text-body-md text-gray-500 dark:text-on-surface-variant mb-6">Keep up the momentum to unlock your next badge.</p>

        <div className="grid grid-cols-2 gap-4">
          {/* Sessions Attended — tappable */}
          <motion.button
            onClick={() => { setShowSessions(!showSessions); setShowBadgeHistory(false); }}
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.1, type: 'spring', stiffness: 300, damping: 20 }}
            className="bg-gray-50 dark:bg-surface-container rounded-2xl p-5 flex flex-col items-center justify-center gap-2 border border-gray-200 dark:border-surface-raised hover:bg-gray-100 dark:hover:bg-surface-container-high transition-colors"
          >
            <motion.span
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.3 }}
              className="font-headline-lg text-[36px] font-bold text-green-700 dark:text-success-lime tabular-nums"
            >
              {totalSessions}
            </motion.span>
            <span className="font-label-md text-label-md text-gray-500 dark:text-on-surface-variant uppercase tracking-wider text-center">Sessions</span>
            <ChevronDown size={14} className={`text-gray-400 transition-transform ${showSessions ? 'rotate-180' : ''}`} />
          </motion.button>

          {/* Badges Earned — tappable */}
          <motion.button
            onClick={() => { setShowBadgeHistory(!showBadgeHistory); setShowSessions(false); }}
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.18, type: 'spring', stiffness: 300, damping: 20 }}
            className="bg-gray-50 dark:bg-surface-container rounded-2xl p-5 flex flex-col items-center justify-center gap-2 border border-gray-200 dark:border-surface-raised hover:bg-gray-100 dark:hover:bg-surface-container-high transition-colors"
          >
            <motion.span
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.38 }}
              data-testid="badges-earned-count"
              className="font-headline-lg text-[36px] font-bold text-focus-purple tabular-nums"
            >
              {totalEarned}
            </motion.span>
            <span className="font-label-md text-label-md text-gray-500 dark:text-on-surface-variant uppercase tracking-wider text-center">Badges Earned</span>
            <ChevronDown size={14} className={`text-gray-400 transition-transform ${showBadgeHistory ? 'rotate-180' : ''}`} />
          </motion.button>
        </div>

        {/* Expandable Session History */}
        <AnimatePresence>
          {showSessions && (
            <SessionHistoryPanel sessions={sessionHistory} onClose={() => setShowSessions(false)} />
          )}
        </AnimatePresence>

        {/* Expandable Earned Badges Grid */}
        <AnimatePresence>
          {showBadgeHistory && (
            <EarnedBadgesPanel earnedBadges={earnedBadges} onClose={() => setShowBadgeHistory(false)} />
          )}
        </AnimatePresence>
      </motion.section>

      {/* Badge List & Filter Pills */}
      <section className="flex flex-col gap-3 pb-24">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <h3 className="font-headline-md text-headline-md text-gray-900 dark:text-on-surface">All Badges</h3>
          <div className="flex items-center gap-2" role="tablist" aria-label="Badge filters">
            {FILTER_OPTIONS.map((opt) => {
              const isSelected = activeFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveFilter(opt.id)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-colors border ${
                    isSelected
                      ? 'bg-focus-purple text-white border-focus-purple shadow-sm'
                      : 'bg-white dark:bg-surface-container text-gray-600 dark:text-on-surface-variant border-gray-200 dark:border-surface-raised hover:bg-gray-50 dark:hover:bg-surface-container-high'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {filteredBadges.length === 0 ? (
          <div className="text-center py-12 text-gray-400 dark:text-on-surface-variant bg-white dark:bg-surface-container rounded-2xl border border-dashed border-gray-200 dark:border-surface-raised">
            <Trophy size={48} className="mx-auto mb-3 opacity-30" />
            <p className="font-body-md">
              {activeFilter === 'unlocked'
                ? 'No badges unlocked yet. Keep going!'
                : activeFilter === 'in_progress'
                  ? 'Incredible! You have unlocked every badge.'
                  : 'No badge data available yet.'}
            </p>
          </div>
        ) : (
          filteredBadges.map((badge, idx) => {
            const IconComp = BADGE_ICONS[badge.id] || Trophy;
            const isExpanded = expandedBadge === badge.id;
            const currentVal = badge.current ?? badge.currentValue ?? 0;
            const targetVal = badge.target ?? badge.nextThreshold ?? 1;
            const progressLabel = badge.progressLabel || `${currentVal}/${targetVal}`;

            return (
              <motion.div
                key={badge.id}
                custom={idx}
                variants={cardVariants}
                initial="hidden"
                animate="visible"
                whileHover={{ scale: 1.015, boxShadow: '0 8px 30px rgba(0,0,0,0.10)' }}
                onClick={() => setExpandedBadge(isExpanded ? null : badge.id)}
                className="bg-white dark:bg-surface-container rounded-2xl p-5 border border-gray-200 dark:border-surface-raised shadow-sm cursor-pointer relative"
              >
                <ShimmerBadge level={badge.level} />

                <div className="flex items-center gap-4">
                  <motion.div
                    whileHover={{ rotate: [0, -8, 8, -4, 0] }}
                    transition={{ duration: 0.5 }}
                    className={`w-14 h-14 rounded-xl bg-gradient-to-br ${badge.color} flex items-center justify-center border ${badge.borderColor} flex-shrink-0`}
                  >
                    <span className="text-2xl">{badge.emoji || badge.icon || <IconComp size={24} />}</span>
                  </motion.div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <h4 className="font-body-lg text-body-lg text-gray-900 dark:text-on-surface font-bold truncate">{badge.name}</h4>
                      {badge.isMaxed && (
                        <motion.span
                          initial={{ opacity: 0, scale: 0.5 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ delay: idx * 0.05 + 0.2, type: 'spring' }}
                          className="bg-yellow-100 dark:bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 px-2 py-0.5 rounded-full font-label-md text-[10px] border border-yellow-300 dark:border-yellow-500/30 flex-shrink-0"
                        >
                          MAX ✨
                        </motion.span>
                      )}
                    </div>
                    <p className="font-body-sm text-body-sm text-gray-500 dark:text-on-surface-variant truncate">{badge.description}</p>

                    <div className="mt-3">
                      <div className="flex justify-between items-center mb-1">
                        <span className="font-label-md text-label-md text-gray-500 dark:text-on-surface-variant">{progressLabel}</span>
                        <span className="font-label-md text-label-md text-gray-400 dark:text-on-surface-variant">
                          Level {badge.level}/{badge.maxLevel}
                        </span>
                      </div>
                      <AnimatedProgressBar progress={badge.progress} delay={idx * 0.05 + 0.2} />
                    </div>
                  </div>
                </div>

                <AnimatePresence>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.25 }}
                      className="overflow-hidden"
                    >
                      <div className="mt-4 pt-4 border-t border-gray-200 dark:border-surface-raised flex flex-col gap-2">
                        <div className="flex justify-between">
                          <span className="font-body-sm text-body-sm text-gray-500 dark:text-on-surface-variant">Current</span>
                          <span className="font-body-sm text-body-sm text-gray-800 dark:text-on-surface font-semibold">{currentVal}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="font-body-sm text-body-sm text-gray-500 dark:text-on-surface-variant">Next Milestone</span>
                          <span className="font-body-sm text-body-sm text-gray-800 dark:text-on-surface font-semibold">
                            {badge.isMaxed ? 'All levels earned!' : `Reach ${targetVal} for Level ${(badge.level || 0) + 1}`}
                          </span>
                        </div>
                        {(badge.unlocked || badge.level > 0) && (
                          <div className="flex justify-between">
                            <span className="font-body-sm text-body-sm text-gray-500 dark:text-on-surface-variant">Status</span>
                            <span className="font-body-sm text-body-sm text-success-lime font-semibold">Earned ✓</span>
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })
        )}
      </section>
    </div>
  );
};

export default BadgeProgress;
