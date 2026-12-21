const { prisma } = require('../config/prisma');
const socketConfig = require('../config/socket');
const { getSessionMeetLink } = require('./calendarExport');

const sessionCardLocks = new Map();

function runWithSessionLock(sessionId, work) {
  const prev = sessionCardLocks.get(sessionId) || Promise.resolve();
  const next = prev.catch(() => {}).then(work);
  const tracked = next.finally(() => {
    if (sessionCardLocks.get(sessionId) === tracked) {
      sessionCardLocks.delete(sessionId);
    }
  });
  sessionCardLocks.set(sessionId, tracked);
  return tracked;
}

function parseRatingFlags(completionKey, session) {
  if (!completionKey) {
    return { learnerRated: false, teacherRated: false };
  }
  try {
    const parsed = JSON.parse(completionKey);
    const learnerKey = session?.learnerId ? `learner_${session.learnerId}` : null;
    const teacherKey = session?.teacherId ? `teacher_${session.teacherId}` : null;
    return {
      learnerRated: Boolean(parsed.learnerRated || (learnerKey && parsed[learnerKey]) || parsed.rating),
      teacherRated: Boolean(parsed.teacherRated || (teacherKey && parsed[teacherKey])),
    };
  } catch (_err) {
    return { learnerRated: false, teacherRated: false };
  }
}

function formatSessionPreviewTime(scheduledAt) {
  try {
    return new Date(scheduledAt).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch (_err) {
    return '';
  }
}

function buildSessionCardMetadata(session, eventType) {
  const status = String(session.status || 'PENDING').toUpperCase();
  const isInPerson = session.mode === 'IN_PERSON' || session.mode === 'In-Person';
  const isAcceptedOnline = (status === 'UPCOMING' || status === 'ACCEPTED') && !isInPerson;
  const scheduledAt = session.scheduledFor ? new Date(session.scheduledFor).getTime() : Date.now();
  const duration = Number(session.duration) || 60;
  const ratingFlags = parseRatingFlags(session.completionKey, session);

  return {
    sessionId: session.id,
    matchId: session.threadId || '',
    teacherId: session.teacherId || '',
    learnerId: session.learnerId || '',
    teacherUid: session.teacher?.clerkUserId || '',
    learnerUid: session.learner?.clerkUserId || '',
    teacherName: session.teacher?.name || 'Tutor',
    learnerName: session.learner?.name || 'Learner',
    skill: session.title || 'General',
    scheduledAt,
    duration,
    endTime: scheduledAt + duration * 60000,
    mode: isInPerson ? 'In-Person' : 'Online',
    meetLink: isAcceptedOnline ? getSessionMeetLink({ ...session, status }) : '',
    status,
    eventType,
    learnerRated: ratingFlags.learnerRated,
    teacherRated: ratingFlags.teacherRated,
    updatedAt: Date.now(),
  };
}

function buildSessionCardText(eventType, metadata) {
  const skill = metadata.skill || 'Tutoring';
  const when = formatSessionPreviewTime(metadata.scheduledAt);
  const whenSuffix = when ? ` (${when})` : '';

  switch (eventType) {
    case 'book':
      return `Session request: ${skill}${whenSuffix}`;
    case 'accept':
      return `Session accepted: ${skill}${whenSuffix}`;
    case 'reject':
      return `Session declined: ${skill}`;
    case 'reschedule':
      return `Session rescheduled: ${skill}${whenSuffix}`;
    case 'cancel':
      return `Session cancelled: ${skill}`;
    case 'complete':
    case 'rated':
      return `Session completed: ${skill}`;
    default:
      return `Session update: ${skill}`;
  }
}

function resolveActor(session, eventType, actorUserId) {
  const teacherId = session.teacherId || session.teacher?.id || '';
  const learnerId = session.learnerId || session.learner?.id || '';

  let senderId = '';
  if (actorUserId && (actorUserId === teacherId || actorUserId === learnerId)) {
    senderId = actorUserId;
  } else if (eventType === 'accept' || eventType === 'reject') {
    senderId = teacherId || learnerId;
  } else {
    senderId = learnerId || teacherId;
  }

  const actor = senderId === teacherId ? session.teacher : session.learner;
  return {
    senderId,
    senderUid: actor?.clerkUserId || '',
    senderName: actor?.name || 'Study Partner',
  };
}

async function emitSessionCardToThread({ session, eventType, actorUserId = null }) {
  if (!session?.id || !session?.threadId) return null;
  if (
    typeof prisma.chatMessage?.findFirst !== 'function' ||
    typeof prisma.chatMessage?.create !== 'function'
  ) {
    return null;
  }

  return runWithSessionLock(session.id, async () => {
    const threadId = session.threadId;
    const shouldUpdateThreadPreview = eventType !== 'rated';
    const now = new Date();
    const metadata = buildSessionCardMetadata(session, eventType);
    const text = buildSessionCardText(eventType, metadata);
    const { senderId, senderUid, senderName } = resolveActor(session, eventType, actorUserId);

    if (!senderId) return null;

    try {
      if (typeof prisma.chatThread?.findUnique === 'function') {
        const thread = await prisma.chatThread.findUnique({
          where: { id: threadId },
          select: { id: true },
        });
        if (!thread) return null;
      }

      const findExistingCard = () => prisma.chatMessage.findFirst({
        where: {
          threadId,
          sessionId: session.id,
          messageType: 'SESSION_CARD',
          deletedAt: null,
        },
        orderBy: { createdAt: 'desc' },
      });

      const updateExistingCard = async (existingCard) => {
        if (typeof prisma.chatMessage?.update !== 'function') return existingCard;
        return prisma.chatMessage.update({
          where: { id: existingCard.id },
          data: {
            text,
            metadata,
            ...(eventType === 'rated' ? {} : { editedAt: now }),
          },
        });
      };

      let message = await findExistingCard();
      let isCreated = false;

      if (message) {
        const existingStatus = String(message.metadata?.status || '').toUpperCase();
        if (eventType === 'book' && existingStatus && existingStatus !== 'PENDING') {
          return { message, isCreated: false, metadata: message.metadata };
        }
        message = await updateExistingCard(message);
      } else {
        const clientMessageId = `session-card-${session.id}`;
        try {
          message = await prisma.chatMessage.create({
            data: {
              threadId,
              senderId,
              clientMessageId,
              text,
              messageType: 'SESSION_CARD',
              sessionId: session.id,
              metadata,
              createdAt: now,
            },
          });
          isCreated = true;
        } catch (createErr) {
          if (createErr?.code === 'P2002') {
            const raced = await findExistingCard();
            if (raced) {
              message = await updateExistingCard(raced);
            } else {
              throw createErr;
            }
          } else {
            throw createErr;
          }
        }
      }

      if (shouldUpdateThreadPreview) {
        if (typeof prisma.chatThread?.updateMany === 'function') {
          await prisma.chatThread.updateMany({
            where: { id: threadId },
            data: {
              lastMessage: text,
              lastMessageAt: now,
              lastSenderId: senderId,
              updatedAt: now,
            },
          });
        } else if (typeof prisma.chatThread?.update === 'function') {
          await prisma.chatThread.update({
            where: { id: threadId },
            data: {
              lastMessage: text,
              lastMessageAt: now,
              lastSenderId: senderId,
            },
          });
        }
      }

      const createdAtIso = (message.createdAt instanceof Date
        ? message.createdAt
        : new Date(message.createdAt || now)).toISOString();

      const messagePayload = {
        messageId: message.id,
        clientMessageId: message.clientMessageId || `session-card-${session.id}`,
        threadId,
        senderId: message.senderId || senderId,
        senderUid,
        senderName,
        text,
        messageType: 'SESSION_CARD',
        sessionId: session.id,
        metadata,
        status: 'sent',
        createdAt: createdAtIso,
        isEdited: Boolean(message.editedAt),
      };

      const sessionUpdatePayload = {
        threadId,
        matchId: threadId,
        messageId: message.id,
        sessionId: session.id,
        senderId: message.senderId || senderId,
        senderUid,
        senderName,
        messageType: 'SESSION_CARD',
        eventType,
        status: metadata.status,
        text,
        metadata,
        createdAt: createdAtIso,
        updatedAt: now.toISOString(),
      };

      if (typeof socketConfig.emitToThread === 'function') {
        try {
          if (isCreated) {
            socketConfig.emitToThread(threadId, 'chat:message', messagePayload);
          }
          socketConfig.emitToThread(threadId, 'session:updated', sessionUpdatePayload);
        } catch (_socketErr) {
          // Gracefully ignore when Socket.io server is not initialized
        }
      }

      return { message, isCreated, metadata };
    } catch (err) {
      console.warn('[SessionCard] Failed to emit session card to thread:', err?.message || err);
      return null;
    }
  });
}

module.exports = {
  buildSessionCardMetadata,
  buildSessionCardText,
  emitSessionCardToThread,
  parseRatingFlags,
};
