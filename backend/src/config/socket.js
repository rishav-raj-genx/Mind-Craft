const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { getRedisClients } = require('./redis');
const { prisma } = require('./prisma');
const { socketAuth } = require('../middleware/socketAuth');
const { markThreadRead, persistMessage } = require('../services/chatPersistenceService');
const { enqueueChatMessage } = require('../queues/chatPersistenceQueue');
const { isChatPersistenceWorkerRunning } = require('../workers/chatPersistenceWorker');
const { randomUUID } = require('node:crypto');

let io;
const activeUserSockets = new Map();
const MESSAGE_RATE_LIMIT_MAX = 5;
const MESSAGE_RATE_LIMIT_WINDOW_MS = 2000;
const TYPING_RATE_LIMIT_MAX = 10;
const TYPING_RATE_LIMIT_WINDOW_MS = 2000;
const READ_RATE_LIMIT_MAX = 10;
const READ_RATE_LIMIT_WINDOW_MS = 2000;
const MAX_CHAT_MESSAGE_LENGTH = 4000;
const MAX_CLIENT_MESSAGE_ID_LENGTH = 128;
const DEFAULT_QUEUE_ENQUEUE_TIMEOUT_MS = 500;
const QUEUE_ENQUEUE_TIMEOUT_MS = Math.max(
  100,
  Number.parseInt(
    process.env.CHAT_QUEUE_ENQUEUE_TIMEOUT_MS || String(DEFAULT_QUEUE_ENQUEUE_TIMEOUT_MS),
    10,
  ) || DEFAULT_QUEUE_ENQUEUE_TIMEOUT_MS,
);

function createTokenBucket(maxTokens, windowMs) {
  const bucket = { tokens: maxTokens, lastRefill: Date.now() };
  return () => {
    const now = Date.now();
    const elapsed = now - bucket.lastRefill;
    if (elapsed > 0) {
      const refill = (elapsed / windowMs) * maxTokens;
      bucket.tokens = Math.min(maxTokens, bucket.tokens + refill);
      bucket.lastRefill = now;
    }
    if (bucket.tokens < 1) {
      return false;
    }
    bucket.tokens -= 1;
    return true;
  };
}

function isNonEmptyString(value, maxLength = Infinity) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength;
}

function userRoom(userId) {
  return `user:${userId}`;
}

function threadRoom(threadId) {
  return `thread:${threadId}`;
}

function getSocketAllowedOrigins() {
  const sources = [
    process.env.SOCKET_IO_CORS_ORIGIN,
    process.env.CORS_ORIGIN,
    process.env.FRONTEND_URL,
  ];

  const origins = [];
  for (const source of sources) {
    if (!source) continue;
    const parts = source.split(',');
    for (const part of parts) {
      const trimmed = part.trim().replace(/\/+$/, '');
      if (trimmed && trimmed !== '*' && !origins.includes(trimmed)) {
        origins.push(trimmed);
      }
    }
  }

  if (origins.length === 0) {
    return process.env.NODE_ENV === 'production'
      ? []
      : ['http://localhost:5173', 'http://localhost:3000'];
  }

  return origins;
}

function initSocketServer(httpServer) {
  const redis = getRedisClients();
  const options = {
    path: process.env.SOCKET_IO_PATH || '/socket.io',
    maxHttpBufferSize: 64 * 1024,
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const normalized = origin.trim().replace(/\/+$/, '');
        const allowed = getSocketAllowedOrigins();
        if (allowed.includes(normalized)) {
          return callback(null, true);
        }
        return callback(new Error('CORS origin not allowed'));
      },
      credentials: true,
    },
  };

  io = new Server(httpServer, options);

  if (redis.publisher && redis.subscriber) {
    if (typeof redis.publisher.on === 'function') {
      redis.publisher.on('error', (err) => {
        console.error('[Socket.io Redis Publisher Error]:', err?.message || err);
      });
    }
    if (typeof redis.subscriber.on === 'function') {
      redis.subscriber.on('error', (err) => {
        console.error('[Socket.io Redis Subscriber Error]:', err?.message || err);
      });
    }
    try {
      io.adapter(createAdapter(redis.publisher, redis.subscriber));
    } catch (err) {
      console.warn('Socket.io Redis adapter failed to initialize, using memory adapter:', err.message);
    }
  } else {
    console.warn('Socket.io Redis adapter disabled; using single-process rooms');
  }

  io.use(socketAuth);

  io.on('connection', (socket) => {
    const user = socket.user;
    const userId = socket.userId || user?.id;
    socket.userId = userId;

    if (userId) {
      socket.join(userRoom(userId));
      if (!activeUserSockets.has(userId)) {
        activeUserSockets.set(userId, new Set());
      }
      activeUserSockets.get(userId).add(socket.id);
    }
    if (user?.clerkUserId) {
      socket.join(userRoom(user.clerkUserId));
    }

    const consumeMessageToken = createTokenBucket(MESSAGE_RATE_LIMIT_MAX, MESSAGE_RATE_LIMIT_WINDOW_MS);
    const consumeTypingToken = createTokenBucket(TYPING_RATE_LIMIT_MAX, TYPING_RATE_LIMIT_WINDOW_MS);
    const consumeReadToken = createTokenBucket(READ_RATE_LIMIT_MAX, READ_RATE_LIMIT_WINDOW_MS);

    const verifyThreadParticipant = async (threadId, userId) => {
      if (!isNonEmptyString(threadId, 128) || !isNonEmptyString(userId, 128)) {
        return null;
      }
      const participant = await prisma.chatParticipant.findUnique({
        where: {
          threadId_userId: { threadId: threadId.trim(), userId },
        },
        select: { threadId: true, userId: true, leftAt: true },
      });
      if (!participant || participant.leftAt) {
        return null;
      }
      return participant;
    };

    socket.on('thread:join', async (payload = {}, acknowledge = () => {}) => {
      const rawThreadId = payload?.threadId;
      const threadId = isNonEmptyString(rawThreadId, 128) ? rawThreadId.trim() : '';
      const effectiveUserId = socket.userId || socket.user?.id;

      if (!threadId) {
        socket.emit('error', { message: 'threadId is required' });
        if (typeof acknowledge === 'function') acknowledge({ ok: false, error: 'threadId is required' });
        return;
      }

      if (!effectiveUserId) {
        socket.emit('error', { message: 'Unauthorized thread access' });
        if (typeof acknowledge === 'function') acknowledge({ ok: false, error: 'Unauthorized thread access' });
        return;
      }

      try {
        const participant = await verifyThreadParticipant(threadId, effectiveUserId);

        if (!participant) {
          socket.emit('error', { message: 'Unauthorized thread access' });
          if (typeof acknowledge === 'function') {
            acknowledge({ ok: false, error: 'Unauthorized thread access' });
          }
          return;
        }

        await socket.join(threadRoom(threadId));
        socket.to(threadRoom(threadId)).emit('presence:changed', {
          userId: effectiveUserId,
          status: 'online',
        });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: true, threadId });
        }
      } catch (error) {
        socket.emit('error', { message: error.message || 'Unauthorized thread access' });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: false, error: error.message || 'Unauthorized thread access' });
        }
      }
    });

    socket.on('thread:leave', (payload = {}, acknowledge = () => {}) => {
      const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
      if (threadId) {
        socket.leave(threadRoom(threadId));
      }
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: true, threadId });
      }
    });

    socket.on('chat:message', async (payload = {}, acknowledge = () => {}) => {
      const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
      const text = payload?.text;
      const rawClientMsgId = payload?.clientMessageId;
      const clientMessageId = isNonEmptyString(rawClientMsgId, MAX_CLIENT_MESSAGE_ID_LENGTH)
        ? rawClientMsgId.trim()
        : randomUUID();
      const verifiedUserId = socket.userId || socket.user?.id;

      if (!threadId || typeof text !== 'string' || !text.trim()) {
        const errPayload = { ok: false, error: 'threadId and text are required' };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
        return;
      }

      const trimmedText = text.trim();
      if (trimmedText.length > MAX_CHAT_MESSAGE_LENGTH) {
        const errPayload = {
          ok: false,
          error: `Message exceeds maximum length of ${MAX_CHAT_MESSAGE_LENGTH} characters`,
        };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
        return;
      }

      if (!verifiedUserId) {
        const errPayload = { ok: false, error: 'Unauthorized thread access' };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
        return;
      }

      if (!consumeMessageToken()) {
        const errPayload = { ok: false, error: 'Rate limit exceeded. Please slow down.' };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
        return;
      }

      try {
        const participant = await verifyThreadParticipant(threadId, verifiedUserId);

        if (!participant) {
          socket.emit('error', { message: 'Unauthorized thread access' });
          if (typeof acknowledge === 'function') {
            acknowledge({ ok: false, error: 'Unauthorized thread access' });
          }
          return;
        }

        const messageId = randomUUID();
        const nowIso = new Date().toISOString();
        let persistedDirectly = false;
        let resolvedMessageId = messageId;
        const messagePayload = {
          messageId,
          threadId,
          senderId: verifiedUserId,
          clientMessageId,
          text: trimmedText,
          createdAt: nowIso,
        };

        const persistDirectly = async () => {
          const saved = await persistMessage(messagePayload, { skipParticipantCheck: true });
          if (saved?.id) {
            resolvedMessageId = saved.id;
          }
          persistedDirectly = true;
        };

        const enqueueWithTimeout = async () => {
          let timeoutId;
          const enqueuePromise = enqueueChatMessage(messagePayload);
          if (enqueuePromise && typeof enqueuePromise.catch === 'function') {
            enqueuePromise.catch(() => {});
          }
          try {
            await Promise.race([
              enqueuePromise,
              new Promise((_, reject) => {
                timeoutId = setTimeout(
                  () => reject(new Error('BullMQ enqueue timeout')),
                  QUEUE_ENQUEUE_TIMEOUT_MS,
                );
                if (typeof timeoutId.unref === 'function') {
                  timeoutId.unref();
                }
              }),
            ]);
          } finally {
            clearTimeout(timeoutId);
          }
        };

        const notifyOutOfThreadParticipants = async (targetMessageId) => {
          try {
            const thread = await prisma.chatThread.findUnique({
              where: { id: threadId },
              select: {
                id: true,
                participants: {
                  where: {
                    leftAt: null,
                    userId: { not: verifiedUserId },
                    user: { deletedAt: null },
                  },
                  select: {
                    userId: true,
                    user: {
                      select: {
                        id: true,
                        clerkUserId: true,
                      },
                    },
                  },
                },
              },
            });
            if (!io || !thread?.participants) return;
            const timestamp = new Date(nowIso).getTime();
            for (const p of thread.participants) {
              if (!p || p.userId === verifiedUserId || p.leftAt) continue;
              if (socket.user?.clerkUserId && p.user?.clerkUserId === socket.user.clerkUserId) continue;
              const targetUserId = p.userId || p.user?.clerkUserId;
              if (!targetUserId) continue;
              const notifPayload = {
                type: 'global_new_message',
                matchId: threadId,
                id: targetMessageId,
                messageId: targetMessageId,
                senderUid: socket.user?.clerkUserId,
                senderName: socket.user?.name,
                text: trimmedText,
                timestamp,
              };
              emitToUser(targetUserId, 'global_new_message', notifPayload);
            }
          } catch (_notifyErr) {}
        };

        const workerRunning =
          typeof isChatPersistenceWorkerRunning === 'function' &&
          isChatPersistenceWorkerRunning();
        const useStandaloneWorker = process.env.STANDALONE_WORKER === 'true';

        if (!workerRunning) {
          if (useStandaloneWorker) {
            try {
              await enqueueWithTimeout();
            } catch (queueErr) {
              console.warn(
                'Queue unavailable, persisting message directly to Prisma:',
                queueErr?.message || queueErr,
              );
              await persistDirectly();
            }
          } else {
            await persistDirectly();
          }
        }

        const message = {
          messageId: resolvedMessageId,
          clientMessageId,
          threadId,
          senderId: verifiedUserId,
          senderUid: socket.user?.clerkUserId,
          senderName: socket.user?.name,
          text: trimmedText,
          messageType: 'TEXT',
          status: persistedDirectly ? 'sent' : 'queued',
          createdAt: nowIso,
        };

        io.to(threadRoom(threadId)).emit('chat:message', message);

        if (typeof acknowledge === 'function') {
          acknowledge({ ok: true, message });
        }

        if (workerRunning) {
          void (async () => {
            try {
              await enqueueWithTimeout();
            } catch (queueErr) {
              console.warn(
                'Queue unavailable, persisting message directly to Prisma:',
                queueErr?.message || queueErr,
              );
              try {
                await persistDirectly();
              } catch (persistErr) {
                console.error(
                  'Fallback direct chat persistence failed:',
                  persistErr?.message || persistErr,
                );
              }
            }
          })();
        }

        // Broadcast out-of-thread notification asynchronously after ack
        void notifyOutOfThreadParticipants(resolvedMessageId);
      } catch (error) {
        socket.emit('error', { message: error.message || 'Failed to send message' });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: false, error: error.message || 'Failed to send message' });
        }
      }
    });

    socket.on('chat:typing', async (payload = {}) => {
      const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
      const verifiedUserId = socket.userId || socket.user?.id;
      if (!threadId || !verifiedUserId || !consumeTypingToken()) return;
      try {
        const participant = await verifyThreadParticipant(threadId, verifiedUserId);
        if (!participant) return;
        socket.to(threadRoom(threadId)).emit('chat:typing', {
          threadId,
          userId: verifiedUserId,
          senderUid: socket.user?.clerkUserId,
          isTyping: Boolean(payload?.isTyping),
        });
      } catch (_error) {
        // Do not disclose thread membership through typing events.
      }
    });

    socket.on('chat:read', async (payload = {}, acknowledge = () => {}) => {
      try {
        const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
        const verifiedUserId = socket.userId || socket.user?.id;
        if (!threadId || !verifiedUserId) {
          if (typeof acknowledge === 'function') acknowledge({ ok: false, error: 'threadId is required' });
          return;
        }
        if (!consumeReadToken()) {
          if (typeof acknowledge === 'function') acknowledge({ ok: false, error: 'Rate limit exceeded. Please slow down.' });
          return;
        }
        await markThreadRead(threadId, verifiedUserId);
        io.to(threadRoom(threadId)).emit('chat:read', {
          threadId,
          userId: verifiedUserId,
          senderUid: socket.user?.clerkUserId,
          readAt: new Date().toISOString(),
        });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: true });
        }
      } catch (error) {
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: false, error: error.message });
        }
      }
    });

    socket.on('chat:edit', async (payload = {}, acknowledge = () => {}) => {
      try {
        const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
        const messageId = isNonEmptyString(payload?.messageId, 128) ? payload.messageId.trim() : '';
        const rawText = payload?.text;
        const verifiedUserId = socket.userId || socket.user?.id;

        if (!threadId || !messageId || typeof rawText !== 'string' || !rawText.trim()) {
          const errPayload = { ok: false, error: 'threadId, messageId, and text are required' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        const trimmedText = rawText.trim();
        if (trimmedText.length > MAX_CHAT_MESSAGE_LENGTH) {
          const errPayload = {
            ok: false,
            error: `Message exceeds maximum length of ${MAX_CHAT_MESSAGE_LENGTH} characters`,
          };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        if (!verifiedUserId) {
          const errPayload = { ok: false, error: 'Unauthorized thread access' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        if (!consumeMessageToken()) {
          const errPayload = { ok: false, error: 'Rate limit exceeded. Please slow down.' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        const participant = await verifyThreadParticipant(threadId, verifiedUserId);
        if (!participant) {
          const errPayload = { ok: false, error: 'Unauthorized thread access' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        const message = await prisma.chatMessage.findUnique({
          where: { id: messageId },
        });
        if (!message || message.threadId !== threadId || message.senderId !== verifiedUserId || message.deletedAt) {
          const errPayload = { ok: false, error: 'Unauthorized or message not found' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }
        if (message.messageType === 'SESSION_CARD') {
          const errPayload = { ok: false, error: 'Cannot edit a session card message' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        await prisma.chatMessage.update({
          where: { id: messageId },
          data: { text: trimmedText, editedAt: new Date() },
        });

        io.to(threadRoom(threadId)).emit('message_edited', {
          messageId,
          text: trimmedText,
          matchId: threadId,
        });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: true, messageId, text: trimmedText });
        }
      } catch (error) {
        const errPayload = { ok: false, error: error.message || 'Failed to edit message' };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
      }
    });

    socket.on('chat:delete', async (payload = {}, acknowledge = () => {}) => {
      try {
        const threadId = isNonEmptyString(payload?.threadId, 128) ? payload.threadId.trim() : '';
        const messageId = isNonEmptyString(payload?.messageId, 128) ? payload.messageId.trim() : '';
        const verifiedUserId = socket.userId || socket.user?.id;

        if (!threadId || !messageId) {
          const errPayload = { ok: false, error: 'threadId and messageId are required' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        if (!verifiedUserId) {
          const errPayload = { ok: false, error: 'Unauthorized thread access' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        if (!consumeMessageToken()) {
          const errPayload = { ok: false, error: 'Rate limit exceeded. Please slow down.' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        const participant = await verifyThreadParticipant(threadId, verifiedUserId);
        if (!participant) {
          const errPayload = { ok: false, error: 'Unauthorized thread access' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        const message = await prisma.chatMessage.findUnique({
          where: { id: messageId },
        });
        if (!message || message.threadId !== threadId || message.senderId !== verifiedUserId || message.deletedAt) {
          const errPayload = { ok: false, error: 'Unauthorized or message not found' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }
        if (message.messageType === 'SESSION_CARD') {
          const errPayload = { ok: false, error: 'Cannot delete a session card message' };
          socket.emit('error', { message: errPayload.error });
          if (typeof acknowledge === 'function') acknowledge(errPayload);
          return;
        }

        await prisma.chatMessage.update({
          where: { id: messageId },
          data: { deletedAt: new Date() },
        });

        io.to(threadRoom(threadId)).emit('message_deleted', {
          messageId,
          matchId: threadId,
        });
        if (typeof acknowledge === 'function') {
          acknowledge({ ok: true, messageId });
        }
      } catch (error) {
        const errPayload = { ok: false, error: error.message || 'Failed to delete message' };
        socket.emit('error', { message: errPayload.error });
        if (typeof acknowledge === 'function') acknowledge(errPayload);
      }
    });

    socket.on('disconnecting', () => {
      const activeUserId = socket.userId || socket.user?.id;
      let shouldEmitOffline = true;
      if (activeUserId && activeUserSockets.has(activeUserId)) {
        const sockets = activeUserSockets.get(activeUserId);
        sockets.delete(socket.id);
        if (sockets.size > 0) {
          shouldEmitOffline = false;
        } else {
          activeUserSockets.delete(activeUserId);
        }
      }

      if (!shouldEmitOffline) return;

      for (const room of socket.rooms) {
        if (room.startsWith('thread:')) {
          socket.to(room).emit('presence:changed', {
            userId: activeUserId,
            status: 'offline',
          });
        }
      }
    });

    socket.on('disconnect', () => {
      const activeUserId = socket.userId || socket.user?.id;
      if (activeUserId && activeUserSockets.has(activeUserId)) {
        const sockets = activeUserSockets.get(activeUserId);
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          activeUserSockets.delete(activeUserId);
        }
      }
      socket.removeAllListeners();
    });
  });

  return io;
}

function emitToUser(userId, event, payload) {
  if (!io) throw new Error('Socket.io server is not initialized');
  io.to(userRoom(userId)).emit(event, payload);
}

function emitToThread(threadId, event, payload) {
  if (!io) throw new Error('Socket.io server is not initialized');
  io.to(threadRoom(threadId)).emit(event, payload);
}

function emitToAll(event, payload) {
  if (!io) throw new Error('Socket.io server is not initialized');
  io.emit(event, payload);
}

async function closeSocketServer() {
  activeUserSockets.clear();
  if (!io) return;
  await new Promise((resolve) => io.close(resolve));
  io = null;
}

module.exports = {
  initSocketServer,
  emitToUser,
  emitToThread,
  emitToAll,
  closeSocketServer,
};
