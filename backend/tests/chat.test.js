jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: { on: jest.fn(), quit: jest.fn().mockResolvedValue(), disconnect: jest.fn() },
    publisher: { on: jest.fn(), quit: jest.fn().mockResolvedValue(), disconnect: jest.fn() },
    subscriber: { on: jest.fn(), quit: jest.fn().mockResolvedValue(), disconnect: jest.fn() },
  })),
  closeRedis: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/queues/chatPersistenceQueue', () => ({
  enqueueChatMessage: jest.fn().mockResolvedValue('job-123'),
  getChatPersistenceQueue: jest.fn(),
}));

const mockEmitToThread = jest.fn();
const mockEmitToUser = jest.fn();

jest.mock('../src/config/socket', () => ({
  emitToThread: (...args) => mockEmitToThread(...args),
  emitToUser: (...args) => mockEmitToUser(...args),
}));

jest.mock('../src/config/prisma', () => {
  const mockUser = {
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'user_test_caller',
    name: 'Test Caller',
    email: 'caller@example.com',
    deletedAt: null,
  };

  const mockTx = {
    chatMessage: {
      upsert: jest.fn(),
    },
    chatThread: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
  };

  return {
    prisma: {
      user: {
        findUnique: jest.fn().mockResolvedValue(mockUser),
        findFirst: jest.fn().mockResolvedValue(mockUser),
      },
      chatParticipant: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      chatMessage: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        upsert: mockTx.chatMessage.upsert,
      },
      chatThread: {
        findUnique: jest.fn(),
        updateMany: mockTx.chatThread.updateMany,
      },
      $transaction: jest.fn(async (cb) => cb(mockTx)),
    },
    disconnectPrisma: jest.fn().mockResolvedValue(),
  };
});

const express = require('express');
const request = require('supertest');
const { verifyToken } = require('@clerk/express');
const { prisma } = require('../src/config/prisma');
const chatRoutes = require('../src/routes/chat');
const { globalErrorHandler } = require('../src/middleware/errorHandler');
const { closeChatPersistenceWorker } = require('../src/workers/chatPersistenceWorker');

describe('Chat Routes & RLS Authorization', () => {
  let app;
  const callerUser = {
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'user_test_caller',
    name: 'Test Caller',
    email: 'caller@example.com',
    deletedAt: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    verifyToken.mockResolvedValue({ sub: 'user_test_caller' });
    prisma.user.findUnique.mockResolvedValue(callerUser);
    prisma.user.findFirst.mockResolvedValue(callerUser);

    app = express();
    app.use(express.json());
    app.use('/api/chat', chatRoutes);
    app.use(globalErrorHandler);
  });

  afterAll(async () => {
    await closeChatPersistenceWorker();
  });

  it('rejects GET /api/chat/history/:threadId with 403 when caller is not a participant', async () => {
    prisma.chatParticipant.findUnique.mockResolvedValue(null);

    const res = await request(app)
      .get('/api/chat/history/22222222-2222-4222-8222-222222222222')
      .set('Authorization', 'Bearer valid_token');

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Not a participant');
  });

  it('allows GET /api/chat/history/:threadId when caller is participant and clamps limit between 1 and 100', async () => {
    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId: '22222222-2222-4222-8222-222222222222',
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const res = await request(app)
      .get('/api/chat/history/22222222-2222-4222-8222-222222222222?limit=500')
      .set('Authorization', 'Bearer valid_token');

    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(100);
    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 100,
      }),
    );
  });

  it('clamps negative or zero limit to 1', async () => {
    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId: '22222222-2222-4222-8222-222222222222',
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const res = await request(app)
      .get('/api/chat/history/22222222-2222-4222-8222-222222222222?limit=-10')
      .set('Authorization', 'Bearer valid_token');

    expect(res.status).toBe(200);
    expect(res.body.limit).toBe(1);
    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 1,
      }),
    );
  });

  it('supports legacy path /api/chat/:matchId/history with RLS authorization', async () => {
    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId: '22222222-2222-4222-8222-222222222222',
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const res = await request(app)
      .get('/api/chat/22222222-2222-4222-8222-222222222222/history')
      .set('Authorization', 'Bearer valid_token');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('POST /api/chat/:matchId/send skips duplicate participant check, selects minimal user fields, and emits directly via emitToUser', async () => {
    const threadId = '22222222-2222-4222-8222-222222222222';
    const recipientId = '44444444-4444-4444-8444-444444444444';
    const recipientClerkId = 'user_recipient_clerk';
    const createdAt = new Date('2026-12-21T10:00:00.000Z');

    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId,
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.upsert.mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      threadId,
      senderId: callerUser.id,
      clientMessageId: 'rest-client-1',
      text: 'Hello over REST',
      createdAt,
    });
    prisma.chatThread.findUnique.mockResolvedValue({
      id: threadId,
      participants: [
        {
          userId: recipientId,
          leftAt: null,
          user: { id: recipientId, clerkUserId: recipientClerkId },
        },
      ],
    });
    prisma.user.findFirst.mockClear();

    const res = await request(app)
      .post(`/api/chat/${threadId}/send`)
      .set('Authorization', 'Bearer valid_token')
      .send({ text: 'Hello over REST', clientMessageId: 'rest-client-1' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.clientMessageId).toBe('rest-client-1');
    expect(prisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.chatThread.findUnique).toHaveBeenCalledWith({
      where: { id: threadId },
      select: {
        id: true,
        participants: {
          where: {
            leftAt: null,
            userId: { not: callerUser.id },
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
    expect(mockEmitToThread).toHaveBeenCalledWith(
      threadId,
      'chat:message',
      expect.objectContaining({
        messageId: '33333333-3333-4333-8333-333333333333',
        clientMessageId: 'rest-client-1',
        threadId,
        text: 'Hello over REST',
      }),
    );
    expect(mockEmitToUser).toHaveBeenCalledWith(
      recipientId,
      'global_new_message',
      expect.objectContaining({
        type: 'global_new_message',
        matchId: threadId,
        messageId: '33333333-3333-4333-8333-333333333333',
        text: 'Hello over REST',
      }),
    );
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.user.findFirst).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([{ clerkUserId: recipientClerkId }]),
        }),
      }),
    );
  });

  it('returns messageType, sessionId, and metadata in chat history with TEXT default', async () => {
    const threadId = '22222222-2222-4222-8222-222222222222';
    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId,
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.findMany.mockResolvedValue([
      {
        id: 'card-msg-1',
        threadId,
        senderId: callerUser.id,
        sender: { clerkUserId: callerUser.clerkUserId },
        text: 'Session request: React',
        messageType: 'SESSION_CARD',
        sessionId: 'sess-1',
        metadata: { sessionId: 'sess-1', skill: 'React', status: 'PENDING' },
        createdAt: new Date('2026-12-21T10:05:00.000Z'),
        editedAt: null,
      },
      {
        id: 'text-msg-1',
        threadId,
        senderId: callerUser.id,
        sender: { clerkUserId: callerUser.clerkUserId },
        text: 'Hey!',
        createdAt: new Date('2026-12-21T10:00:00.000Z'),
        editedAt: null,
      },
    ]);

    const res = await request(app)
      .get(`/api/chat/${threadId}/history`)
      .set('Authorization', 'Bearer valid_token');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]).toMatchObject({
      messageId: 'text-msg-1',
      text: 'Hey!',
      messageType: 'TEXT',
      sessionId: null,
      metadata: null,
    });
    expect(res.body.data[1]).toMatchObject({
      messageId: 'card-msg-1',
      messageType: 'SESSION_CARD',
      sessionId: 'sess-1',
      metadata: { sessionId: 'sess-1', skill: 'React', status: 'PENDING' },
    });
  });

  it('blocks editing and deleting SESSION_CARD messages via REST routes', async () => {
    const threadId = '22222222-2222-4222-8222-222222222222';
    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId,
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.findUnique.mockResolvedValue({
      id: 'card-msg-1',
      threadId,
      senderId: callerUser.id,
      messageType: 'SESSION_CARD',
      deletedAt: null,
    });

    const editRes = await request(app)
      .patch(`/api/chat/${threadId}/message/card-msg-1`)
      .set('Authorization', 'Bearer valid_token')
      .send({ text: 'Tampered' });
    expect(editRes.status).toBe(403);
    expect(editRes.body.error).toContain('session card');

    const deleteRes = await request(app)
      .delete(`/api/chat/${threadId}/message/card-msg-1`)
      .set('Authorization', 'Bearer valid_token');
    expect(deleteRes.status).toBe(403);
    expect(deleteRes.body.error).toContain('session card');
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
  });

  it('POST /api/chat/:matchId/send propagates persisted clientMessageId in emitToThread even when omitted in body', async () => {
    const threadId = '22222222-2222-4222-8222-222222222222';
    const createdAt = new Date('2026-12-21T10:15:00.000Z');

    prisma.chatParticipant.findUnique.mockResolvedValue({
      threadId,
      userId: callerUser.id,
      leftAt: null,
    });
    prisma.chatMessage.upsert.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      threadId,
      senderId: callerUser.id,
      clientMessageId: 'server-generated-client-id',
      text: 'No client id sent',
      createdAt,
    });
    prisma.chatThread.findUnique.mockResolvedValue({ id: threadId, participants: [] });

    const res = await request(app)
      .post(`/api/chat/${threadId}/send`)
      .set('Authorization', 'Bearer valid_token')
      .send({ text: 'No client id sent' });

    expect(res.status).toBe(201);
    expect(res.body.data.clientMessageId).toBe('server-generated-client-id');
    expect(mockEmitToThread).toHaveBeenCalledWith(
      threadId,
      'chat:message',
      expect.objectContaining({
        messageId: '55555555-5555-4555-8555-555555555555',
        clientMessageId: 'server-generated-client-id',
      }),
    );
  });
});
