import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { sessionService } from '../services/sessionService';
import { ArrowLeft, Calendar, Clock, MapPin, Video, User, CheckCircle, XCircle, CalendarPlus, ExternalLink, Star, X } from 'lucide-react';
import { motion } from 'framer-motion';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import RatingModal from '../components/RatingModal';
import { getSafeHttpsUrl } from '../utils/urlSafety';

const getDefaultSessionStart = () =>
  new Date(Math.ceil((Date.now() + 60 * 60 * 1000) / 900000) * 900000);

const getInitialRescheduleDate = (session) => {
  const ts = session?.scheduledAt ? Number(session.scheduledAt) : 0;
  if (ts > Date.now()) {
    return new Date(ts);
  }
  return getDefaultSessionStart();
};

const getApiErrorMessage = (err, fallback) =>
  err?.response?.data?.error || err?.message || fallback;

const timeAgo = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const timeStr = (ts) => {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
};

// ─── Add to Calendar Button ────────────────────────────────────────────────────
const AddToCalendarBtn = ({ session }) => {
  const [added, setAdded] = useState(false);

  const handleAdd = async () => {
    try {
      setAdded(true);
      const response = await sessionService.exportToCalendar(session.sessionId);
      if (response.success && response.data && response.data.htmlLink) {
        window.open(response.data.htmlLink, '_blank', 'noopener,noreferrer');
      } else {
        alert('Failed to get calendar link from backend.');
      }
    } catch (err) {
      console.error('Error fetching calendar link:', err);
      alert('Failed to get calendar link from backend.');
    } finally {
      setTimeout(() => setAdded(false), 3000);
    }
  };

  return (
    <motion.button
      onClick={handleAdd}
      whileTap={{ scale: 0.94 }}
      className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border transition-all ${
        added
          ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 border-green-300 dark:border-green-700'
          : 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-300 border-blue-200 dark:border-blue-700 hover:bg-blue-100 dark:hover:bg-blue-900/40'
      }`}
    >
      {added ? (
        <>
          <CheckCircle size={13} />
          Opening Calendar...
        </>
      ) : (
        <>
          <CalendarPlus size={13} />
          Add to Calendar
          <ExternalLink size={11} className="opacity-60" />
        </>
      )}
    </motion.button>
  );
};

// ─── Reschedule Modal ──────────────────────────────────────────────────────────
const RescheduleModal = ({ session, onClose, onSubmit }) => {
  const [scheduledAt, setScheduledAt] = useState(() => getInitialRescheduleDate(session));
  const [duration, setDuration] = useState(() => Number(session?.duration) || 60);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!session) return null;

  const handleSave = async () => {
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
      setError('Please pick a future date and time.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await onSubmit(session.sessionId, scheduledAt.getTime(), duration);
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to reschedule session.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reschedule-modal-title"
        className="bg-white dark:bg-[#1C1C2E] rounded-3xl p-6 max-w-sm w-full shadow-2xl border border-gray-200 dark:border-gray-800 relative"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close reschedule modal"
          className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 dark:hover:text-white transition-colors"
        >
          <X size={20} />
        </button>
        <h3 id="reschedule-modal-title" className="font-bold text-lg text-gray-900 dark:text-white mb-1">
          Reschedule Session
        </h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-5">{session.skill}</p>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col relative z-[200]">
            <label htmlFor="reschedule-datetime" className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
              New Date &amp; Time
            </label>
            <DatePicker
              id="reschedule-datetime"
              selected={scheduledAt}
              onChange={(date) => setScheduledAt(date)}
              showTimeSelect
              dateFormat="MMMM d, yyyy h:mm aa"
              className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl py-3 px-4 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-[#7C3AED]"
              minDate={new Date()}
            />
          </div>

          <div>
            <label htmlFor="reschedule-duration" className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
              Duration (mins)
            </label>
            <select
              id="reschedule-duration"
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="w-full bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl py-3 px-4 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-[#7C3AED] appearance-none"
            >
              <option value={30}>30 mins</option>
              <option value={60}>1 hour</option>
              <option value={90}>1.5 hours</option>
              <option value={120}>2 hours</option>
            </select>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !scheduledAt}
          className="w-full mt-6 py-3 rounded-full text-sm font-semibold bg-[#7C3AED] text-white hover:bg-purple-600 transition disabled:opacity-60"
        >
          {saving ? 'Saving...' : 'Save New Time'}
        </button>
      </div>
    </div>
  );
};

// ─── Session Card ──────────────────────────────────────────────────────────────
const SessionCard = ({
  session: s,
  index,
  currentUserId,
  busyAction,
  actionError,
  onRateClick,
  onReschedule,
  onAccept,
  onReject,
  onCancel,
  onComplete,
}) => {
  const isTeacher = s.teacherUid === currentUserId;
  const isBusy = Boolean(busyAction);
  const statusKey = (s.status || 'upcoming').toLowerCase();
  const isAcceptedSession = statusKey === 'upcoming' || statusKey === 'accepted';
  const meetLink = s.mode === 'Online' && isAcceptedSession && s.meetLink ? getSafeHttpsUrl(s.meetLink, '') : '';

  const statusColors = {
    pending: 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-700',
    upcoming: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-700',
    completed: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 border-green-200 dark:border-green-700',
    cancelled: 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 border-red-200 dark:border-red-700',
    rejected: 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 border-red-200 dark:border-red-700',
  };

  const statusIcons = {
    pending: <Clock size={14} />,
    upcoming: <Clock size={14} />,
    completed: <CheckCircle size={14} />,
    cancelled: <XCircle size={14} />,
    rejected: <XCircle size={14} />,
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.07, duration: 0.35, type: 'spring', stiffness: 260, damping: 22 }}
      className="bg-white dark:bg-[#1C1C2E] rounded-2xl p-5 border border-gray-100 dark:border-gray-800 shadow-sm"
    >
      {/* Top row: role + skill + status badge */}
      <div className="flex justify-between items-start mb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-full bg-[#7C3AED]/10 flex items-center justify-center">
            <User size={16} className="text-[#7C3AED]" />
          </div>
          <div>
            <p className="font-semibold text-sm text-gray-900 dark:text-white">
              {isTeacher ? 'Teaching' : 'Learning'} — {s.skill}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">{s.mode}</p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${statusColors[statusKey] || statusColors.upcoming}`}>
          {statusIcons[statusKey]} {statusKey}
        </span>
      </div>

      {/* Date + time + join link */}
      <div className="flex flex-wrap items-center gap-4 text-sm text-gray-600 dark:text-gray-400">
        <div className="flex items-center gap-1">
          <Calendar size={14} />
          <span>{timeAgo(s.scheduledAt)}</span>
        </div>
        {s.scheduledAt && (
          <div className="flex items-center gap-1">
            <Clock size={14} />
            <span>{timeStr(s.scheduledAt)} - {timeStr(s.scheduledAt + (s.duration || 60) * 60000)}</span>
          </div>
        )}
        {s.mode === 'Online' && meetLink && (
          <div className="flex items-center gap-1">
            <Video size={14} className="text-blue-500" />
            <a href={meetLink} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">Join</a>
          </div>
        )}
        {s.mode === 'In-Person' && s.location && (
          <div className="flex items-center gap-1">
            <MapPin size={14} />
            <span>{s.location}</span>
          </div>
        )}
      </div>

      {/* Rating */}
      {s.rating > 0 ? (
        <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-800">
          <div className="flex items-center gap-1 text-amber-500 text-sm font-semibold">
            {'★'.repeat(Math.round(s.rating))}{'☆'.repeat(5 - Math.round(s.rating))}
            <span className="text-gray-500 dark:text-gray-400 ml-1">{s.rating.toFixed(1)}</span>
          </div>
          {s.ratingComment && (
            <p className="mt-1 text-sm text-gray-700 dark:text-gray-300 italic">"{s.ratingComment}"</p>
          )}
        </div>
      ) : (
        statusKey === 'completed' && (
          <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-800">
            <button
              onClick={() => onRateClick(s.sessionId)}
              className="flex items-center gap-2 text-sm font-semibold text-[#7C3AED] dark:text-purple-400 hover:text-purple-700 dark:hover:text-purple-300 transition-colors"
            >
              <Star size={16} /> {isTeacher ? 'Rate Learner' : 'Rate Tutor'}
            </button>
          </div>
        )
      )}

      {/* Lifecycle actions, Calendar & Reschedule — for upcoming/pending sessions */}
      {(statusKey === 'upcoming' || statusKey === 'pending') && (
        <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-800 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {statusKey === 'pending' && isTeacher && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onAccept(s.sessionId)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold bg-[#7C3AED] text-white hover:bg-purple-600 transition-colors disabled:opacity-60"
                  >
                    {busyAction === 'accept' ? 'Accepting...' : 'Accept'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onReject(s.sessionId)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-60"
                  >
                    {busyAction === 'reject' ? 'Declining...' : 'Decline'}
                  </button>
                </>
              )}
              {statusKey === 'pending' && !isTeacher && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onCancel(s.sessionId)}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-60"
                >
                  {busyAction === 'cancel' ? 'Cancelling...' : 'Cancel'}
                </button>
              )}
              {statusKey === 'upcoming' && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onComplete(s.sessionId)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold bg-green-600 text-white hover:bg-green-700 transition-colors disabled:opacity-60"
                  >
                    {busyAction === 'complete' ? 'Completing...' : 'Mark Complete'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onCancel(s.sessionId)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-60"
                  >
                    {busyAction === 'cancel' ? 'Cancelling...' : 'Cancel'}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onReschedule(s)}
                className="text-xs font-semibold text-gray-600 dark:text-gray-300 hover:text-[#7C3AED] dark:hover:text-purple-400 transition-colors disabled:opacity-60 px-2 py-1"
              >
                Reschedule
              </button>
            </div>
            {statusKey === 'upcoming' && <AddToCalendarBtn session={s} />}
          </div>
          {actionError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {actionError}
            </p>
          )}
        </div>
      )}
    </motion.div>
  );
};

// ─── Page ─────────────────────────────────────────────────────────────────────
const SessionsDetail = () => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const initialFilter = searchParams.get('tab') || 'all';

  const [filter, setFilter] = useState(initialFilter);
  const [ratingSessionId, setRatingSessionId] = useState(null);
  const [rescheduleSession, setRescheduleSession] = useState(null);
  const [actionBusy, setActionBusy] = useState({});
  const [actionError, setActionError] = useState({});

  useEffect(() => {
    if (currentUser?.uid) {
      const status = filter === 'all' ? null : filter;
      sessionService.getSessions(currentUser.uid, status)
        .then(res => setSessions(res.data || []))
        .catch(err => console.error('Sessions fetch error', err))
        .finally(() => setLoading(false));
    }
  }, [currentUser?.uid, filter]);

  const handleRateSession = async (sessionId, rating, comment) => {
    try {
      await sessionService.rate(sessionId, rating, comment);
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === sessionId ? { ...s, rating, ratingComment: comment } : s))
      );
    } catch (err) {
      console.error('Failed to rate session', err);
      alert('Failed to rate session. ' + (err.response?.data?.error || err.message));
    }
  };

  const runSessionAction = async (sessionId, actionKey, requestFn, onSuccess, fallbackMessage) => {
    setActionError((prev) => ({ ...prev, [sessionId]: '' }));
    setActionBusy((prev) => ({ ...prev, [sessionId]: actionKey }));
    try {
      const res = await requestFn();
      onSuccess(res);
    } catch (err) {
      setActionError((prev) => ({
        ...prev,
        [sessionId]: getApiErrorMessage(err, fallbackMessage),
      }));
    } finally {
      setActionBusy((prev) => ({ ...prev, [sessionId]: null }));
    }
  };

  const handleAcceptSession = (sessionId) =>
    runSessionAction(
      sessionId,
      'accept',
      () => sessionService.acceptSession(sessionId),
      (res) => {
        setSessions((prev) =>
          prev.map((item) => (
            item.sessionId === sessionId
              ? { ...item, status: 'UPCOMING', meetLink: res?.meetLink || item.meetLink }
              : item
          )),
        );
      },
      'Failed to accept session.',
    );

  const handleRejectSession = (sessionId) =>
    runSessionAction(
      sessionId,
      'reject',
      () => sessionService.rejectSession(sessionId),
      () => {
        setSessions((prev) =>
          prev.map((item) => (item.sessionId === sessionId ? { ...item, status: 'REJECTED' } : item)),
        );
      },
      'Failed to decline session.',
    );

  const handleCancelSession = (sessionId) =>
    runSessionAction(
      sessionId,
      'cancel',
      () => sessionService.cancel(sessionId),
      () => {
        setSessions((prev) =>
          prev.map((item) => (item.sessionId === sessionId ? { ...item, status: 'CANCELLED' } : item)),
        );
      },
      'Failed to cancel session.',
    );

  const handleCompleteSession = (sessionId) =>
    runSessionAction(
      sessionId,
      'complete',
      () => sessionService.complete(sessionId),
      () => {
        setSessions((prev) =>
          prev.map((item) => (item.sessionId === sessionId ? { ...item, status: 'COMPLETED' } : item)),
        );
      },
      'Failed to complete session.',
    );

  const handleRescheduleSubmit = async (sessionId, scheduledAt, duration) => {
    const res = await sessionService.reschedule(sessionId, scheduledAt, duration);
    const updated = res?.data;
    setSessions((prev) =>
      prev.map((item) => (
        item.sessionId === sessionId
          ? (updated || { ...item, scheduledAt, duration })
          : item
      )),
    );
  };

  return (
    <div className="flex flex-col gap-6 animate-[fadeIn_0.3s_ease-out]">
      <header className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} aria-label="Go back" className="p-2 -ml-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors">
          <ArrowLeft size={20} className="text-gray-700 dark:text-white" />
        </button>
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">My Sessions</h1>
      </header>

      {/* Filter tabs */}
      <div className="flex gap-2 overflow-x-auto hide-scrollbar">
        {['all', 'pending', 'upcoming', 'completed', 'cancelled'].map(f => (
          <motion.button
            key={f}
            onClick={() => { setFilter(f); setLoading(true); }}
            whileTap={{ scale: 0.95 }}
            className={`px-4 py-2 rounded-full text-sm font-semibold capitalize whitespace-nowrap border transition-all ${
              filter === f
                ? 'bg-[#7C3AED] text-white border-[#7C3AED]'
                : 'bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700'
            }`}
          >
            {f === 'all' ? 'All Sessions' : f}
          </motion.button>
        ))}
      </div>

      {filter === 'completed' && !loading && sessions.length > 0 && (
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }} 
          animate={{ opacity: 1, scale: 1 }} 
          className="bg-gradient-to-r from-[#DCFD8B] to-[#b3d266] rounded-2xl p-5 shadow-[0_4px_20px_rgba(220,253,139,0.3)] flex flex-col sm:flex-row items-center justify-between gap-4"
        >
          <div className="flex items-center gap-4 w-full">
            <div className="w-12 h-12 bg-black/10 rounded-full flex items-center justify-center shrink-0">
              <Clock size={24} className="text-[#151f00]" />
            </div>
            <div className="flex-1 text-left">
              <h3 className="font-bold text-[#151f00] text-lg leading-tight">Great Work!</h3>
              <p className="text-[#151f00]/80 text-sm font-semibold">You've spent a total of <span className="font-black text-[#151f00] text-base">{+(sessions.reduce((acc, s) => acc + (s.duration || 60), 0) / 60).toFixed(1)} hours</span> learning and teaching.</p>
            </div>
          </div>
          <Star size={40} className="text-[#151f00]/20 absolute right-4 bottom-4" />
        </motion.div>
      )}

      {/* Session list */}
      <div className="flex flex-col gap-3 pb-32">
        {loading ? (
          <div className="flex justify-center py-12">
            <div className="w-10 h-10 border-4 border-[#DCFD8B] border-t-transparent rounded-full animate-spin" />
          </div>
        ) : (
          (() => {
            const filteredSessions = sessions.filter(s => filter === 'all' || (s.status || '').toLowerCase() === filter);
            if (filteredSessions.length === 0) {
              return (
                <div className="text-center py-12">
                  <Calendar size={48} className="mx-auto text-gray-300 dark:text-gray-700 mb-4" />
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-1">No sessions found</h3>
                  <p className="text-gray-500 dark:text-gray-400">You don't have any {filter !== 'all' ? filter : ''} sessions yet.</p>
                </div>
              );
            }
            return filteredSessions.map((s, idx) => (
                <SessionCard
                  key={s.sessionId || idx}
                  session={s}
                  index={idx}
                  currentUserId={currentUser?.uid}
                  busyAction={actionBusy[s.sessionId] || null}
                  actionError={actionError[s.sessionId] || ''}
                  onRateClick={setRatingSessionId}
                  onReschedule={setRescheduleSession}
                  onAccept={handleAcceptSession}
                  onReject={handleRejectSession}
                  onCancel={handleCancelSession}
                  onComplete={handleCompleteSession}
                />
              ));
          })()
        )}
      </div>

      {rescheduleSession && (
        <RescheduleModal
          key={rescheduleSession.sessionId}
          session={rescheduleSession}
          onClose={() => setRescheduleSession(null)}
          onSubmit={handleRescheduleSubmit}
        />
      )}

      <RatingModal
        isOpen={!!ratingSessionId}
        onClose={() => setRatingSessionId(null)}
        onSubmit={handleRateSession}
        sessionId={ratingSessionId}
      />
    </div>
  );
};

export default SessionsDetail;
