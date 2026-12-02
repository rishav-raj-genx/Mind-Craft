import { useAuth } from '../context/AuthContext';
import { useProfile } from '../hooks/useUserProfile';
import { useStreak, useBadges } from '../hooks/useGamification';
import { useFollowing, usePeerMatches } from '../hooks/usePeerMatches';
import { useTrendingDoubts } from '../hooks/useDoubtForum';
import { Link, useNavigate } from 'react-router-dom';
import { Flame, Trophy, Star, Hash, ChevronRight, Plus, TrendingUp } from 'lucide-react';
import { getAvatarUrl } from '../utils/avatar';
import { motion, animate, useMotionValue, useTransform } from 'framer-motion';
import { useEffect } from 'react';

// ─── CountUp Component ────────────────────────────────────────────────────────
const CountUp = ({ to, duration = 1.5 }) => {
  const count = useMotionValue(0);
  const rounded = useTransform(count, Math.round);

  useEffect(() => {
    const animation = animate(count, to, { duration, ease: "easeOut" });
    return animation.stop;
  }, [to, duration, count]);

  return <motion.span>{rounded}</motion.span>;
};

const Home = () => {
  const { currentUser, userProfile } = useAuth();
  const navigate = useNavigate();
  const { data: profileResponse } = useProfile(currentUser?.uid);
  const { data: streakResponse } = useStreak(currentUser?.uid);
  const { data: badgesResponse } = useBadges(currentUser?.uid);
  const { data: matchesResponse } = usePeerMatches(currentUser?.uid);
  const { data: followingResponse } = useFollowing(currentUser?.uid);
  const { data: trendingResponse } = useTrendingDoubts();
  const profile = profileResponse?.data || profileResponse || userProfile || {};
  const streak = streakResponse?.data || streakResponse || { currentStreak: 0 };
  const badgeData = badgesResponse?.data || badgesResponse || {};
  const badgeCount = badgeData.earnedCount ?? (Array.isArray(badgeData.earnedBadges) ? badgeData.earnedBadges.length : (badgeData.totalEarned || 0));
  const topMates = (matchesResponse?.data || matchesResponse?.matches || []).slice(0, 3).map(item => ({
    ...(item.tutor || item.user || item),
    sharedSkills: item.sharedSkills || [],
    matchScore: item.matchScore || item.activityScore,
  }));
  const trendingTopics = trendingResponse?.data || [];
  const followedUsers = followingResponse?.data || [];
  const profileName = profile.name || '';

  // Color palette for trending topic pills
  const tagColors = [
    'text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800',
    'text-purple-700 dark:text-purple-400 bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800',
    'text-orange-700 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800',
    'text-cyan-700 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-900/20 border-cyan-200 dark:border-cyan-800',
    'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800',
    'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800',
  ];

  return (
    <div className="flex flex-col gap-8">
      {/* Welcome & Stats Banner */}
      <section className="bg-white dark:bg-surface-container rounded-xl p-6 relative overflow-hidden shadow-lg dark:shadow-[0px_10px_30px_rgba(0,0,0,0.4)] border border-gray-200 dark:border-surface-raised transition-colors duration-200">
        <div className="relative z-10 flex flex-col gap-4">
          <div>
            <h2 className="font-headline-lg-mobile text-headline-lg-mobile text-gray-900 dark:text-on-surface">Welcome Back, {(profileName || currentUser?.displayName || 'User').split(' ')[0]}!</h2>
            <p className="font-body-md text-body-md text-gray-600 dark:text-on-surface-variant mt-1">Ready to crush some concepts today?</p>
          </div>
          <div className="flex flex-wrap gap-4 mt-2">
            {/* Streak Pill — tappable, links to streak detail */}
            <button
              onClick={() => navigate('/streak')}
              aria-label="View daily streak details"
              className="flex items-center gap-2 bg-gray-50 dark:bg-surface-raised rounded-full py-2 px-4 shadow-sm border border-gray-200 dark:border-[#262626] hover:bg-gray-100 dark:hover:bg-surface-container-high transition-colors active:scale-95"
            >
              <motion.div
                animate={streak.currentStreak > 0 ? { y: [0, -3, 0] } : {}}
                transition={{ duration: 1, repeat: Infinity, repeatDelay: 1 }}
              >
                <Flame className="text-orange-500" size={20} />
              </motion.div>
              <span className="font-label-lg text-label-lg text-gray-900 dark:text-on-surface">
                <CountUp to={streak.currentStreak} /> Day Streak
              </span>
              <ChevronRight size={14} className="text-gray-400" />
            </button>
            {/* Badges Pill — tappable, links to badges page */}
            <button
              onClick={() => navigate('/badges')}
              aria-label="View badges and achievements"
              className="flex items-center gap-2 bg-purple-50 dark:bg-secondary-container/20 rounded-full py-2 px-4 shadow-sm border border-purple-200 dark:border-secondary-container hover:bg-purple-100 dark:hover:bg-secondary-container/30 transition-colors active:scale-95"
            >
              <Trophy className="text-purple-600" size={20} />
              <span className="font-label-lg text-label-lg text-purple-700 dark:text-secondary">{badgeCount} Badges</span>
              <ChevronRight size={14} className="text-purple-400" />
            </button>
          </div>
        </div>
        <div className="absolute -right-10 -bottom-10 w-40 h-40 bg-success-lime/20 dark:bg-success-lime/5 rounded-full blur-2xl pointer-events-none"></div>
      </section>

      {/* Top Rated Mates */}
      <section className="flex flex-col gap-4">
        <div className="flex justify-between items-end">
          <h3 className="font-headline-md text-headline-md text-gray-900 dark:text-on-surface">Top Recommended Mates</h3>
          <Link to="/find" className="font-label-md text-label-md text-green-700 dark:text-success-lime hover:underline">View All</Link>
        </div>
        <div className="flex gap-4 overflow-x-auto hide-scrollbar pb-4 -mx-margin-mobile px-margin-mobile snap-x">
          {topMates.map((mate, i) => (
            <div 
              key={i} 
              role="button"
              tabIndex={0}
              aria-label={`View profile of ${mate.name}`}
              className="min-w-[200px] bg-white dark:bg-surface-container rounded-xl p-4 flex flex-col items-center gap-3 snap-center border border-gray-200 dark:border-surface-raised shadow-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-surface-container-high transition-colors active:scale-[0.98]"
              onClick={() => navigate(`/profile/${mate.uid}`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`/profile/${mate.uid}`);
                }
              }}
            >
              <img alt="Mate Avatar" className="w-16 h-16 rounded-full object-cover border-2 border-focus-purple" src={mate.photoUrl || getAvatarUrl(mate.name)} />
              <div className="text-center">
                <h4 className="font-body-lg text-body-lg text-gray-900 dark:text-on-surface font-semibold">{mate.name}</h4>
                <p className="font-label-md text-label-md text-gray-600 dark:text-on-surface-variant truncate w-32">{mate.sharedSkills?.slice(0, 2).join(', ') || mate.department}</p>
              </div>
              <div className="flex items-center gap-1 bg-gray-50 dark:bg-surface-raised rounded-full py-1 px-3">
                <Star className="text-orange-500 fill-orange-500" size={14} />
                <span className="font-label-md text-label-md text-gray-900 dark:text-on-surface">{mate.averageRating || "New"}</span>
              </div>
              <div className="w-full bg-gray-200 dark:bg-surface-raised rounded-full h-2 mt-1 relative overflow-hidden">
                <div className="absolute top-0 left-0 h-full bg-success-lime rounded-full" style={{ width: `${Math.min(100, Math.max(35, (mate.matchScore || mate.activityScore || 4) * 12))}%` }}></div>
              </div>
            </div>
          ))}
          {topMates.length === 0 && (
            <div className="w-full bg-white dark:bg-surface-container rounded-xl p-8 flex flex-col items-center justify-center text-center border border-dashed border-gray-300 dark:border-surface-raised shadow-sm mx-4">
              <Star size={40} className="text-gray-300 dark:text-surface-raised mb-3" />
              <h4 className="font-headline-md text-gray-900 dark:text-on-surface">No matches yet!</h4>
              <p className="text-sm text-gray-500 dark:text-on-surface-variant mt-1">Go add some skills to your profile to find study mates.</p>
              <button onClick={() => navigate(currentUser?.uid ? `/profile/${currentUser.uid}` : '/profile')} aria-label="Edit Profile" className="mt-4 bg-focus-purple text-white font-label-md py-2 px-6 rounded-full hover:bg-purple-700 transition-colors">Edit Profile</button>
            </div>
          )}
        </div>
      </section>

      {/* Trending Syllabus Topics — Dynamic */}
      <section className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <TrendingUp size={20} className="text-green-600 dark:text-success-lime" />
          <h3 className="font-headline-md text-headline-md text-gray-900 dark:text-on-surface">Trending Topics</h3>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {trendingTopics.length > 0 ? trendingTopics.map((topic, i) => (
            <button
              key={topic.tag}
              onClick={() => navigate(`/forum?tag=${encodeURIComponent(topic.tag)}`)}
              className={`border rounded-full py-3 px-4 flex items-center justify-center gap-2 transition-colors tactile-press shadow-[0px_4px_0px_#e5e7eb] dark:shadow-[0px_4px_0px_#262626] ${tagColors[i % tagColors.length]}`}
            >
              <Hash size={16} />
              <span className="font-label-lg text-label-lg truncate">{topic.tag.replace('#', '')}</span>
              <span className="text-xs opacity-60">({topic.count})</span>
            </button>
          )) : (
            <div className="col-span-2 md:col-span-3 bg-white dark:bg-surface-container rounded-xl p-6 flex flex-col items-center justify-center text-center border border-dashed border-gray-300 dark:border-surface-raised shadow-sm">
              <Hash size={32} className="text-gray-300 dark:text-surface-raised mb-2" />
              <h4 className="font-headline-sm text-gray-900 dark:text-on-surface">No trending topics yet!</h4>
              <p className="text-sm text-gray-500 dark:text-on-surface-variant mt-1">Be the first to post a doubt in the forum.</p>
            </div>
          )}
        </div>
      </section>

      {/* Post a Doubt CTA */}
      <section className="mb-6">
        <button
          onClick={() => navigate('/forum')}
          className="w-full bg-focus-purple/10 dark:bg-secondary-container/20 hover:bg-focus-purple/20 dark:hover:bg-secondary-container/30 text-purple-700 dark:text-focus-purple font-label-lg text-label-lg rounded-2xl py-4 px-6 flex items-center justify-center gap-2 border border-purple-200 dark:border-secondary-container/40 transition-all active:scale-[0.98]"
        >
          <Plus size={20} />
          Post a Doubt
        </button>
      </section>

      {/* Followed Users */}
      {followedUsers.length > 0 && (
        <section className="mb-6">
          <h3 className="font-headline-md text-headline-md text-gray-900 dark:text-on-surface mb-3">Following</h3>
          <div className="flex gap-4 overflow-x-auto hide-scrollbar pb-2">
            {followedUsers.map(user => (
              <div 
                key={user.uid} 
                className="flex flex-col items-center gap-1 min-w-[72px] cursor-pointer"
                onClick={() => navigate(`/profile/${user.uid}`)}
              >
                <img 
                  src={user.photoUrl || getAvatarUrl(user.name)} 
                  alt={user.name} 
                  className="w-16 h-16 rounded-full border-2 border-purple-200 dark:border-secondary object-cover"
                />
                <span className="text-xs font-semibold text-gray-700 dark:text-on-surface-variant text-center truncate w-full px-1">{user.name.split(' ')[0]}</span>
              </div>
            ))}
          </div>
        </section>
      )}

    </div>
  );
};

export default Home;
