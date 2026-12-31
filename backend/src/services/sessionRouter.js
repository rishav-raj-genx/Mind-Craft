const { prisma } = require('../config/prisma');
const { resolveUser } = require('../utils/userResolver');
const { evaluateAndPersistBadges } = require('./badgeCalculator');

const DEFAULT_AUTO_COMPLETE_GRACE_MINUTES = 5;
const DEFAULT_AUTO_COMPLETE_BATCH_SIZE = 100;

async function completeSession(sessionId) {
  const { session, alreadyCompleted } = await prisma.$transaction(async (tx) => {
    const current = await tx.tutoringSession.findUnique({
      where: { id: sessionId },
      include: { teacher: true, learner: true },
    });

    if (!current) {
      throw Object.assign(new Error('Session not found'), { statusCode: 404 });
    }

    if (current.status && current.status !== 'UPCOMING') {
      throw Object.assign(new Error(`Cannot complete session with status ${current.status}`), { statusCode: 409 });
    }

    const updated = await tx.tutoringSession.updateMany({
      where: {
        id: sessionId,
        status: { notIn: ['COMPLETED', 'CANCELLED', 'REJECTED'] },
      },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });

    if (!updated || updated.count === 0) {
      throw Object.assign(new Error('Session already completed or cannot be completed'), { statusCode: 409 });
    }

    await tx.user.update({
      where: { id: current.teacherId },
      data: { totalSessions: { increment: 1 } },
    });
    await tx.user.update({
      where: { id: current.learnerId },
      data: { totalSessions: { increment: 1 } },
    });

    return { session: current, alreadyCompleted: false };
  });

  let notificationSent = false;
  if (!alreadyCompleted) {
    if (session.learner?.clerkUserId) {
      notificationSent = await sendRatingNotification(session.learner.clerkUserId, {
        sessionId: session.id,
        matchId: session.threadId,
        skill: session.title,
        peerName: session.teacher?.name,
      });
    }
    if (session.teacher?.clerkUserId) {
      await sendRatingNotification(session.teacher.clerkUserId, {
        sessionId: session.id,
        matchId: session.threadId,
        skill: session.title,
        peerName: session.learner?.name,
      });
    }

    await Promise.all([
      session.teacherId ? evaluateAndPersistBadges(session.teacher?.clerkUserId || session.teacherId).catch(() => {}) : Promise.resolve(),
      session.learnerId ? evaluateAndPersistBadges(session.learner?.clerkUserId || session.learnerId).catch(() => {}) : Promise.resolve(),
    ]);
  }

  return {
    success: true,
    notificationSent,
    alreadyCompleted,
    meetLink: '',
  };
}

async function cancelSession(sessionId) {
  const session = await prisma.tutoringSession.findUnique({
    where: { id: sessionId },
  });

  if (!session) {
    throw Object.assign(new Error('Session not found'), { statusCode: 404 });
  }

  if (session.status && ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(session.status)) {
    throw Object.assign(new Error(`Cannot cancel session with status ${session.status}`), { statusCode: 409 });
  }

  const txOperations = [
    prisma.tutoringSession.update({
      where: { id: sessionId },
      data: { status: 'CANCELLED' },
    }),
  ];

  // Atomic token refund if the learner paid or held tokens for this session
  if (session.learnerId && prisma.tokenTransaction && typeof prisma.tokenTransaction.findFirst === 'function') {
    const debitTx = await prisma.tokenTransaction.findFirst({
      where: {
        userId: session.learnerId,
        type: 'DEBIT',
        OR: [
          { reason: 'session_booking' },
          { idempotencyKey: `session_${sessionId}_booking` },
          { idempotencyKey: `booking_${sessionId}` },
        ],
      },
    });

    if (debitTx) {
      txOperations.push(
        prisma.user.update({
          where: { id: session.learnerId },
          data: { mindTokens: { increment: debitTx.amount } },
        }),
        prisma.tokenTransaction.create({
          data: {
            userId: session.learnerId,
            amount: debitTx.amount,
            type: 'CREDIT',
            reason: 'session_refund',
            idempotencyKey: `session_${sessionId}_refund`,
            metadata: { sessionId },
          },
        }),
      );
    }
  }

  await prisma.$transaction(txOperations);

  return { success: true };
}

async function sendRatingNotification(recipientUid, sessionData) {
  const peerLabel = sessionData.peerName || sessionData.teacherName || 'your study partner';
  const title = '⭐ Rate Your Session';
  const body = `How was your ${sessionData.skill || ''} session with ${peerLabel}? Tap to leave a rating.`;
  return sendNotification(recipientUid, title, body, {
    type: 'rate_session',
    sessionId: sessionData.sessionId || '',
    matchId: sessionData.matchId || '',
    route: '/sessions',
  });
}

async function sendNotification(uid, title, body, data = {}) {
  try {
    const user = await resolveUser(uid);
    if (!user) return false;

    const { emitToUser } = require('../config/socket');
    emitToUser(user.id, 'global_notification', {
      type: 'global_notification',
      subType: data.type || 'notification',
      notification: { title, body },
      data,
      sessionId: data.sessionId || null,
      timestamp: Date.now(),
    });
    return true;
  } catch (_err) {
    return false;
  }
}

async function autoCompleteExpiredSessions(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const rawGrace = options.graceMinutes;
  const graceMinutes = Number.isFinite(rawGrace) && rawGrace >= 0
    ? rawGrace
    : DEFAULT_AUTO_COMPLETE_GRACE_MINUTES;
  const rawBatchSize = options.batchSize;
  const batchSize = Number.isInteger(rawBatchSize) && rawBatchSize > 0
    ? rawBatchSize
    : DEFAULT_AUTO_COMPLETE_BATCH_SIZE;

  const graceMs = graceMinutes * 60000;
  const cutoff = new Date(now.getTime() - graceMs);
  const candidates = await prisma.tutoringSession.findMany({
    where: {
      status: 'UPCOMING',
      scheduledFor: { not: null, lte: cutoff },
    },
    include: { teacher: true, learner: true },
    orderBy: { scheduledFor: 'asc' },
    take: batchSize,
  });

  const dueSessions = (candidates || []).filter((session) => {
    if (!session?.scheduledFor) return false;
    const scheduledMs = new Date(session.scheduledFor).getTime();
    if (Number.isNaN(scheduledMs)) return false;
    const durationMinutes = Number(session.duration) || 60;
    return scheduledMs + durationMinutes * 60000 + graceMs <= now.getTime();
  });

  let completed = 0;
  let skipped = 0;
  let failed = 0;

  if (dueSessions.length === 0) {
    return { scanned: (candidates || []).length, due: 0, completed, skipped, failed };
  }

  const { awardSessionComplete } = require('./tokenEconomy');
  const { emitSessionCardToThread } = require('./sessionCardService');
  const { invalidateProfileCache } = require('./profileCache');

  for (const session of dueSessions) {
    try {
      const result = await completeSession(session.id);
      if (result.alreadyCompleted) {
        skipped += 1;
        continue;
      }

      if (session.threadId && typeof emitSessionCardToThread === 'function') {
        try {
          await emitSessionCardToThread({
            session: { ...session, id: session.id, status: 'COMPLETED', completedAt: now },
            eventType: 'complete',
            actorUserId: session.teacherId,
          });
        } catch (_cardErr) {}
      }

      if (session.teacher?.clerkUserId && session.learner?.clerkUserId && typeof awardSessionComplete === 'function') {
        try {
          await awardSessionComplete(session.teacher.clerkUserId, session.learner.clerkUserId, session.id);
        } catch (_tokenErr) {}
      }

      if (typeof invalidateProfileCache === 'function') {
        try {
          await invalidateProfileCache(session.teacherId, session.learnerId);
        } catch (_cacheErr) {}
      }

      completed += 1;
    } catch (err) {
      if (err?.statusCode === 409) {
        skipped += 1;
      } else {
        failed += 1;
        console.warn('[SessionRouter] Failed to auto-complete session:', session.id, err?.message || err);
      }
    }
  }

  return { scanned: (candidates || []).length, due: dueSessions.length, completed, skipped, failed };
}

module.exports = {
  completeSession,
  cancelSession,
  autoCompleteExpiredSessions,
  sendRatingNotification,
  sendNotification,
};
