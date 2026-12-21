import {
  Calendar,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  RefreshCw,
  Star,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import { getSafeHttpsUrl } from '../utils/urlSafety';

const STATUS_STYLES = {
  PENDING: {
    label: 'Pending',
    badge: 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
    border: 'border-amber-200/80 dark:border-amber-500/30',
    accent: 'bg-amber-50/70 dark:bg-amber-500/5',
    Icon: Clock,
  },
  UPCOMING: {
    label: 'Upcoming',
    badge: 'bg-emerald-100 dark:bg-success-lime/20 text-emerald-800 dark:text-success-lime border-emerald-200 dark:border-success-lime/30',
    border: 'border-emerald-200/80 dark:border-success-lime/30',
    accent: 'bg-emerald-50/60 dark:bg-success-lime/5',
    Icon: Calendar,
  },
  ACCEPTED: {
    label: 'Upcoming',
    badge: 'bg-emerald-100 dark:bg-success-lime/20 text-emerald-800 dark:text-success-lime border-emerald-200 dark:border-success-lime/30',
    border: 'border-emerald-200/80 dark:border-success-lime/30',
    accent: 'bg-emerald-50/60 dark:bg-success-lime/5',
    Icon: Calendar,
  },
  COMPLETED: {
    label: 'Completed',
    badge: 'bg-purple-100 dark:bg-focus-purple/20 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-focus-purple/30',
    border: 'border-purple-200/80 dark:border-focus-purple/30',
    accent: 'bg-purple-50/60 dark:bg-focus-purple/5',
    Icon: CheckCircle2,
  },
  CANCELLED: {
    label: 'Cancelled',
    badge: 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/30',
    border: 'border-red-200/70 dark:border-red-500/25',
    accent: 'bg-red-50/40 dark:bg-red-500/5',
    Icon: XCircle,
  },
  REJECTED: {
    label: 'Declined',
    badge: 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/30',
    border: 'border-red-200/70 dark:border-red-500/25',
    accent: 'bg-red-50/40 dark:bg-red-500/5',
    Icon: XCircle,
  },
};

function formatScheduledDateTime(value) {
  if (!value) return 'Time TBD';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time TBD';
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const SessionChatCard = ({
  message,
  session = null,
  currentUser,
  busyAction = null,
  error = null,
  onAccept,
  onReject,
  onReschedule,
  onCancel,
  onComplete,
  onExportCalendar,
  onRate,
  formattedTime = '',
}) => {
  const meta = message?.metadata || {};
  const sessionId = meta.sessionId || message?.sessionId || session?.sessionId || '';
  const status = String(meta.status || session?.status || 'PENDING').toUpperCase();
  const style = STATUS_STYLES[status] || STATUS_STYLES.PENDING;
  const StatusIcon = style.Icon;

  const isTeacher = Boolean(
    (currentUser?.uid && meta.teacherUid && currentUser.uid === meta.teacherUid) ||
    (currentUser?.id && meta.teacherId && currentUser.id === meta.teacherId) ||
    (currentUser?.uid && session?.teacherUid && currentUser.uid === session.teacherUid),
  );

  const skill = meta.skill || session?.skill || 'Tutoring Session';
  const scheduledAt = meta.scheduledAt || session?.scheduledAt || message?.timestamp;
  const duration = Number(meta.duration || session?.duration) || 60;
  const mode = meta.mode || session?.mode || 'Online';
  const isUpcoming = status === 'UPCOMING' || status === 'ACCEPTED';
  const liveStatusMatches = session && String(session.status || '').toUpperCase() === status;
  const rawMeetLink = isUpcoming && mode === 'Online'
    ? (meta.meetLink || (liveStatusMatches ? session.meetLink : ''))
    : '';
  const safeMeetLink = rawMeetLink ? getSafeHttpsUrl(rawMeetLink, '') : '';
  const alreadyRated = (isTeacher ? Boolean(meta.teacherRated) : Boolean(meta.learnerRated))
    || Boolean(session && Number(session.rating) > 0);
  const isBusy = Boolean(busyAction);

  const roleLabel = status === 'PENDING'
    ? (isTeacher ? 'Incoming Session Request' : 'Session Request Sent')
    : (isTeacher ? 'Teaching Session' : 'Learning Session');

  const cardData = {
    sessionId,
    skill,
    scheduledAt,
    duration,
    mode,
    status,
  };

  return (
    <div
      data-testid="session-chat-card"
      data-session-id={sessionId}
      data-session-status={status}
      className="flex justify-center my-1"
    >
      <div
        className={`w-full max-w-[92%] sm:max-w-[420px] rounded-2xl border ${style.border} bg-white dark:bg-surface-container shadow-sm overflow-hidden`}
      >
        <div className={`px-4 py-3 border-b border-gray-100 dark:border-surface-raised flex items-center justify-between gap-2 ${style.accent}`}>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-on-surface-variant truncate">
              {roleLabel}
            </p>
            <h4 className="font-bold text-sm text-gray-900 dark:text-on-surface truncate mt-0.5">
              {skill}
            </h4>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border shrink-0 ${style.badge}`}
          >
            <StatusIcon size={12} />
            {style.label}
          </span>
        </div>

        <div className="px-4 py-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-gray-600 dark:text-on-surface-variant">
            <span className="inline-flex items-center gap-1.5">
              <Calendar size={13} className="text-gray-400 shrink-0" />
              {formatScheduledDateTime(scheduledAt)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock size={13} className="text-gray-400 shrink-0" />
              {duration} mins
            </span>
            <span className="inline-flex items-center gap-1.5">
              {mode === 'In-Person' ? (
                <MapPin size={13} className="text-gray-400 shrink-0" />
              ) : (
                <Video size={13} className="text-blue-500 shrink-0" />
              )}
              {mode}
            </span>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 rounded-lg px-2.5 py-1.5">
              {error}
            </p>
          )}

          {status === 'PENDING' && sessionId && (
            isTeacher ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onAccept?.(sessionId)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-success-lime text-green-950 hover:brightness-95 transition disabled:opacity-60"
                >
                  {busyAction === 'accept' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  Accept
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onReject?.(sessionId)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-500/30 hover:bg-red-100 dark:hover:bg-red-500/25 transition disabled:opacity-60"
                >
                  {busyAction === 'reject' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}
                  Decline
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-amber-700 dark:text-amber-300 font-medium">
                  Awaiting tutor response
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onReschedule?.(cardData)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-gray-200 dark:border-outline-variant text-gray-700 dark:text-on-surface-variant hover:bg-gray-50 dark:hover:bg-surface-raised transition disabled:opacity-60"
                  >
                    <RefreshCw size={12} />
                    Reschedule
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onCancel?.(sessionId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/15 transition disabled:opacity-60"
                  >
                    {busyAction === 'cancel' ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                    Cancel
                  </button>
                </div>
              </div>
            )
          )}

          {isUpcoming && sessionId && (
            <div className="flex flex-wrap items-center gap-2">
              {safeMeetLink && (
                <a
                  href={safeMeetLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 transition whitespace-nowrap"
                >
                  <Video size={13} />
                  Join Meet
                </a>
              )}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onExportCalendar?.(sessionId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-white dark:bg-surface-raised border border-emerald-200 dark:border-outline-variant text-emerald-700 dark:text-success-lime hover:bg-emerald-50 dark:hover:bg-surface-container-high transition disabled:opacity-60 whitespace-nowrap"
              >
                {busyAction === 'calendar' ? <Loader2 size={13} className="animate-spin" /> : <CalendarPlus size={13} />}
                Add to Calendar
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onReschedule?.(cardData)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium border border-gray-200 dark:border-outline-variant text-gray-700 dark:text-on-surface-variant hover:bg-gray-50 dark:hover:bg-surface-raised transition disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw size={12} />
                Reschedule
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onComplete?.(sessionId)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium border border-purple-200 dark:border-focus-purple/40 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-focus-purple/15 transition disabled:opacity-60 whitespace-nowrap"
              >
                {busyAction === 'complete' ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                Complete
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onCancel?.(sessionId)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/15 transition disabled:opacity-60 whitespace-nowrap"
              >
                {busyAction === 'cancel' ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                Cancel
              </button>
            </div>
          )}

          {status === 'COMPLETED' && sessionId && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-purple-700 dark:text-purple-300">
                Session completed
              </span>
              {alreadyRated ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400">
                  <Star size={13} className="fill-amber-400 text-amber-400" />
                  Rated
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onRate?.(sessionId)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-focus-purple text-white hover:bg-purple-600 transition"
                >
                  <Star size={13} />
                  Rate Session
                </button>
              )}
            </div>
          )}

          {formattedTime && (
            <div className="text-[11px] text-gray-400 text-right pt-0.5 border-t border-gray-100 dark:border-surface-raised">
              {formattedTime}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SessionChatCard;
