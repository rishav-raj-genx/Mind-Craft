const { EventEmitter } = require('node:events');

jest.mock('@clerk/express', () => ({
  verifyToken: jest.fn(),
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: null,
    publisher: null,
    subscriber: null,
  })),
  closeRedis: jest.fn().mockResolvedValue(),
}));

jest.mock('../src/queues/chatPersistenceQueue', () => ({
  enqueueChatMessage: jest.fn(),
  getChatPersistenceQueue: jest.fn(() => {
    throw new Error('Redis is required for chat persistence');
  }),
}));

jest.mock('../src/workers/chatPersistenceWorker', () => ({
  startChatPersistenceWorker: jest.fn(),
  closeChatPersistenceWorker: jest.fn().mockResolvedValue(),
  isChatPersistenceWorkerRunning: jest.fn(() => false),
}));

const mockTx = {
  chatMessage: {
    upsert: jest.fn(),
  },
  chatThread: {
    updateMany: jest.fn(),
    update: jest.fn(),
  },
};

const mockPrisma = {
  user: {
    findUnique: jest.fn(),
  },
  chatParticipant: {
    findUnique: jest.fn(),
  },
  chatThread: {
    findUnique: jest.fn(),
  },
  $transaction: jest.fn(async (cb) => cb(mockTx)),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
  disconnectPrisma: jest.fn().mockResolvedValue(),
}));

const roomEmissions = [];
let connectionHandler = null;

jest.mock('socket.io', () => {
  class MockServer {
    constructor() {
      this.middlewares = [];
    }

    use(fn) {
      this.middlewares.push(fn);
    }

    on(event, handler) {
      if (event === 'connection') {
        connectionHandler = handler;
      }
    }

    to(room) {
      return {
        emit: (event, payload) => {
          roomEmissions.push({ room, event, payload });
        },
      };
    }

    close(cb) {
      if (cb) cb();
    }
  }

  return { Server: MockServer };
});

const { initSocketServer, closeSocketServer } = require('../src/config/socket');
const { enqueueChatMessage } = require('../src/queues/chatPersistenceQueue');
const { isChatPersistenceWorkerRunning } = require('../src/workers/chatPersistenceWorker');

function createMockSocket(id, user) {
  const emitter = new EventEmitter();
  const joinedRooms = new Set();
  const socketEmissions = [];
  const socketRoomEmissions = [];

  const socket = {
    id,
    user,
    userId: user.id,
    rooms: joinedRooms,
    on: emitter.on.bind(emitter),
    emit: (event, payload) => {
      socketEmissions.push({ event, payload });
    },
    join: jest.fn((room) => {
      joinedRooms.add(room);
    }),
    leave: jest.fn((room) => {
      joinedRooms.delete(room);
    }),
    to: (room) => ({
      emit: (event, payload) => {
        socketRoomEmissions.push({ room, event, payload });
      },
    }),
    removeAllListeners: () => emitter.removeAllListeners(),
    trigger: async (event, ...args) => {
      const listeners = emitter.listeners(event);
      for (const listener of listeners) {
        await listener(...args);
      }
    },
    socketEmissions,
    socketRoomEmissions,
  };

  return socket;
}

describe('Socket.io Chat Persistence Fallback & Guards', () => {
  const senderUser = {
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'user_2sender_clerk',
    name: 'Sender Student',
    email: 'sender@example.com',
    deletedAt: null,
  };

  const threadId = '22222222-2222-4222-8222-222222222222';

  beforeEach(async () => {
    jest.clearAllMocks();
    roomEmissions.length = 0;
    connectionHandler = null;
    delete process.env.STANDALONE_WORKER;

    mockPrisma.chatParticipant.findUnique.mockResolvedValue({
      threadId,
      userId: senderUser.id,
      leftAt: null,
    });
    mockPrisma.chatThread.findUnique.mockResolvedValue({
      id: threadId,
      participants: [],
    });
    mockTx.chatMessage.upsert.mockImplementation(async ({ create }) => ({
      id: create.id || '33333333-3333-4333-8333-333333333333',
      threadId: create.threadId,
      senderId: create.senderId,
      clientMessageId: create.clientMessageId,
      text: create.text,
      createdAt: create.createdAt || new Date(),
    }));
    mockTx.chatThread.updateMany.mockResolvedValue({ count: 1 });

    initSocketServer({});
  });

  afterEach(async () => {
    await closeSocketServer();
  });

  it('persists chat:message directly to Postgres via Prisma when BullMQ is disabled/unavailable', async () => {
    enqueueChatMessage.mockRejectedValue(new Error('Redis is required for chat persistence'));
    isChatPersistenceWorkerRunning.mockReturnValue(false);

    const socket = createMockSocket('sock-1', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Hello without BullMQ!',
        clientMessageId: 'local-123',
      },
      ack,
    );

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.chatMessage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          senderId_clientMessageId: {
            senderId: senderUser.id,
            clientMessageId: 'local-123',
          },
        },
        create: expect.objectContaining({
          threadId,
          senderId: senderUser.id,
          clientMessageId: 'local-123',
          text: 'Hello without BullMQ!',
        }),
      }),
    );
    expect(mockTx.chatThread.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: threadId }),
        data: expect.objectContaining({
          lastMessage: 'Hello without BullMQ!',
          lastSenderId: senderUser.id,
        }),
      }),
    );

    const emittedChatMsg = roomEmissions.find((e) => e.event === 'chat:message');
    expect(emittedChatMsg).toBeDefined();
    expect(emittedChatMsg.room).toBe(`thread:${threadId}`);
    expect(emittedChatMsg.payload).toMatchObject({
      clientMessageId: 'local-123',
      senderId: senderUser.id,
      senderUid: senderUser.clerkUserId,
      text: 'Hello without BullMQ!',
      status: 'sent',
    });
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true }),
    );
  });

  it('persists directly to Postgres when enqueue succeeds but in-process worker is absent', async () => {
    enqueueChatMessage.mockResolvedValue('job-1');
    isChatPersistenceWorkerRunning.mockReturnValue(false);

    const socket = createMockSocket('sock-no-worker', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Render single dyno message',
        clientMessageId: 'local-render-1',
      },
      ack,
    );

    expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
    expect(enqueueChatMessage).not.toHaveBeenCalled();
    expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        message: expect.objectContaining({ status: 'sent' }),
      }),
    );
  });

  it('skips duplicate participant check during direct fallback persistence', async () => {
    enqueueChatMessage.mockRejectedValue(new Error('Redis unavailable'));
    isChatPersistenceWorkerRunning.mockReturnValue(false);

    const socket = createMockSocket('sock-single-check', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Single participant query',
        clientMessageId: 'local-single-check',
      },
      ack,
    );

    expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
    expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        message: expect.objectContaining({ status: 'sent' }),
      }),
    );
  });

  it('emits and acks immediately when worker is running without waiting for enqueue or notification query', async () => {
    isChatPersistenceWorkerRunning.mockReturnValue(true);

    let resolveEnqueue;
    enqueueChatMessage.mockImplementation(
      () => new Promise((resolve) => { resolveEnqueue = resolve; }),
    );

    let resolveThreadLookup;
    mockPrisma.chatThread.findUnique.mockImplementation(
      () => new Promise((resolve) => { resolveThreadLookup = resolve; }),
    );

    const socket = createMockSocket('sock-worker-fast', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Fast queued message',
        clientMessageId: 'local-fast-1',
      },
      ack,
    );

    const emittedChatMsg = roomEmissions.find((e) => e.event === 'chat:message');
    expect(emittedChatMsg).toBeDefined();
    expect(emittedChatMsg.payload).toMatchObject({
      clientMessageId: 'local-fast-1',
      text: 'Fast queued message',
      status: 'queued',
    });
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        message: expect.objectContaining({ status: 'queued' }),
      }),
    );
    expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();

    // Verify notification query selects only id/clerkUserId (never include: { user: true })
    expect(mockPrisma.chatThread.findUnique).toHaveBeenCalledWith({
      where: { id: threadId },
      select: {
        id: true,
        participants: {
          where: {
            leftAt: null,
            userId: { not: senderUser.id },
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

    const recipientId = '44444444-4444-4444-8444-444444444444';
    const recipientClerkId = 'user_2recipient_clerk';
    resolveEnqueue('job-fast-1');
    resolveThreadLookup({
      id: threadId,
      participants: [
        {
          userId: recipientId,
          user: { id: recipientId, clerkUserId: recipientClerkId },
        },
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));

    const globalNewMsgEmissions = roomEmissions.filter((e) => e.event === 'global_new_message');
    expect(globalNewMsgEmissions).toHaveLength(1);
    expect(globalNewMsgEmissions[0]).toEqual(
      expect.objectContaining({
        room: `user:${recipientId}`,
        event: 'global_new_message',
        payload: expect.objectContaining({
          type: 'global_new_message',
          matchId: threadId,
          id: emittedChatMsg.payload.messageId,
          messageId: emittedChatMsg.payload.messageId,
          text: 'Fast queued message',
        }),
      }),
    );
  });

  it('emits global_new_message once per recipient with resolved persisted messageId and id, skipping sender', async () => {
    isChatPersistenceWorkerRunning.mockReturnValue(false);
    const recipientId = '44444444-4444-4444-8444-444444444444';
    const recipientClerkId = 'user_2recipient_clerk';
    const persistedMessageId = '55555555-5555-4555-8555-555555555555';

    mockTx.chatMessage.upsert.mockImplementation(async ({ create }) => ({
      id: persistedMessageId,
      threadId: create.threadId,
      senderId: create.senderId,
      clientMessageId: create.clientMessageId,
      text: create.text,
      createdAt: create.createdAt || new Date(),
    }));
    mockPrisma.chatThread.findUnique.mockResolvedValue({
      id: threadId,
      participants: [
        {
          userId: senderUser.id,
          user: { id: senderUser.id, clerkUserId: senderUser.clerkUserId },
        },
        {
          userId: recipientId,
          user: { id: recipientId, clerkUserId: recipientClerkId },
        },
      ],
    });

    const socket = createMockSocket('sock-dedupe-gnm', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Single emit check',
        clientMessageId: 'local-dedupe-1',
      },
      ack,
    );
    await new Promise((resolve) => setImmediate(resolve));

    const emittedChatMsg = roomEmissions.find((e) => e.event === 'chat:message');
    expect(emittedChatMsg.payload.messageId).toBe(persistedMessageId);

    const globalNewMsgEmissions = roomEmissions.filter((e) => e.event === 'global_new_message');
    expect(globalNewMsgEmissions).toHaveLength(1);
    expect(globalNewMsgEmissions[0]).toEqual(
      expect.objectContaining({
        room: `user:${recipientId}`,
        event: 'global_new_message',
        payload: expect.objectContaining({
          type: 'global_new_message',
          matchId: threadId,
          id: persistedMessageId,
          messageId: persistedMessageId,
          senderUid: senderUser.clerkUserId,
          text: 'Single emit check',
        }),
      }),
    );
  });

  it('falls back to recipient clerkUserId room once when p.userId is missing', async () => {
    isChatPersistenceWorkerRunning.mockReturnValue(false);
    const recipientClerkId = 'user_2fallback_clerk';
    const persistedMessageId = '66666666-6666-4666-8666-666666666666';

    mockTx.chatMessage.upsert.mockImplementation(async ({ create }) => ({
      id: persistedMessageId,
      threadId: create.threadId,
      senderId: create.senderId,
      clientMessageId: create.clientMessageId,
      text: create.text,
      createdAt: create.createdAt || new Date(),
    }));
    mockPrisma.chatThread.findUnique.mockResolvedValue({
      id: threadId,
      participants: [
        {
          userId: null,
          user: { id: null, clerkUserId: recipientClerkId },
        },
        {
          userId: null,
          user: { id: null, clerkUserId: senderUser.clerkUserId },
        },
      ],
    });

    const socket = createMockSocket('sock-fallback-room', senderUser);
    connectionHandler(socket);

    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Fallback room check',
        clientMessageId: 'local-fallback-room',
      },
      jest.fn(),
    );
    await new Promise((resolve) => setImmediate(resolve));

    const globalNewMsgEmissions = roomEmissions.filter((e) => e.event === 'global_new_message');
    expect(globalNewMsgEmissions).toHaveLength(1);
    expect(globalNewMsgEmissions[0]).toEqual(
      expect.objectContaining({
        room: `user:${recipientClerkId}`,
        event: 'global_new_message',
        payload: expect.objectContaining({
          id: persistedMessageId,
          messageId: persistedMessageId,
        }),
      }),
    );
  });

  it('falls back to direct persistence asynchronously when background enqueue fails with worker running', async () => {
    isChatPersistenceWorkerRunning.mockReturnValue(true);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    enqueueChatMessage.mockRejectedValue(new Error('Redis jitter failure'));

    try {
      const socket = createMockSocket('sock-worker-fallback', senderUser);
      connectionHandler(socket);

      const ack = jest.fn();
      await socket.trigger(
        'chat:message',
        {
          threadId,
          text: 'Async fallback message',
          clientMessageId: 'local-async-fallback',
        },
        ack,
      );

      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: true,
          message: expect.objectContaining({ status: 'queued' }),
        }),
      );

      await new Promise((resolve) => setImmediate(resolve));

      expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
      expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('handles STANDALONE_WORKER=true enqueue success without blocking ack on notification query', async () => {
    process.env.STANDALONE_WORKER = 'true';
    isChatPersistenceWorkerRunning.mockReturnValue(false);
    enqueueChatMessage.mockResolvedValue('job-standalone-1');

    let resolveThreadLookup;
    mockPrisma.chatThread.findUnique.mockImplementation(
      () => new Promise((resolve) => { resolveThreadLookup = resolve; }),
    );

    const socket = createMockSocket('sock-standalone', senderUser);
    connectionHandler(socket);

    const ack = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Standalone worker message',
        clientMessageId: 'local-standalone-1',
      },
      ack,
    );

    expect(enqueueChatMessage).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        message: expect.objectContaining({ status: 'queued' }),
      }),
    );

    resolveThreadLookup({ id: threadId, participants: [] });
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('falls back to direct persistence on enqueue timeout in STANDALONE_WORKER=true mode without unhandled rejection', async () => {
    jest.useFakeTimers();
    process.env.STANDALONE_WORKER = 'true';
    isChatPersistenceWorkerRunning.mockReturnValue(false);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    let rejectLateEnqueue;
    enqueueChatMessage.mockImplementation(
      () => new Promise((_, reject) => { rejectLateEnqueue = reject; }),
    );

    try {
      const socket = createMockSocket('sock-timeout', senderUser);
      connectionHandler(socket);

      const ack = jest.fn();
      const triggerPromise = socket.trigger(
        'chat:message',
        {
          threadId,
          text: 'Timeout fallback message',
          clientMessageId: 'local-timeout-1',
        },
        ack,
      );

      await jest.advanceTimersByTimeAsync(550);
      await triggerPromise;

      // Late rejection after timeout must not surface as unhandledRejection
      rejectLateEnqueue(new Error('Late Redis failure'));
      await Promise.resolve();

      expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
      expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(1);
      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({
          ok: true,
          message: expect.objectContaining({ status: 'sent' }),
        }),
      );
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('enforces per-socket token-bucket rate limit (max 5 messages per 2 seconds)', async () => {
    enqueueChatMessage.mockRejectedValue(new Error('BullMQ disabled'));
    isChatPersistenceWorkerRunning.mockReturnValue(false);

    const socket = createMockSocket('sock-rate', senderUser);
    connectionHandler(socket);

    for (let i = 1; i <= 5; i += 1) {
      const ack = jest.fn();
      await socket.trigger(
        'chat:message',
        {
          threadId,
          text: `Message ${i}`,
          clientMessageId: `local-${i}`,
        },
        ack,
      );
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    }

    const sixthAck = jest.fn();
    await socket.trigger(
      'chat:message',
      {
        threadId,
        text: 'Message 6 (spam)',
        clientMessageId: 'local-6',
      },
      sixthAck,
    );

    expect(sixthAck).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.stringMatching(/Rate limit/i),
      }),
    );
    expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(5);
  });

  it('does not emit offline presence until the user closes their last active socket', async () => {
    const socketTab1 = createMockSocket('sock-tab-1', senderUser);
    const socketTab2 = createMockSocket('sock-tab-2', senderUser);

    connectionHandler(socketTab1);
    connectionHandler(socketTab2);

    await socketTab1.trigger('thread:join', { threadId });
    await socketTab2.trigger('thread:join', { threadId });

    // Closing Tab 1 should NOT emit offline because Tab 2 is still connected
    await socketTab1.trigger('disconnecting');
    expect(socketTab1.socketRoomEmissions).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({
          event: 'presence:changed',
          payload: { userId: senderUser.id, status: 'offline' },
        }),
      ]),
    );

    // Closing Tab 2 drops active count to 0 -> emits offline
    await socketTab2.trigger('disconnecting');
    expect(socketTab2.socketRoomEmissions).toContainEqual({
      room: `thread:${threadId}`,
      event: 'presence:changed',
      payload: { userId: senderUser.id, status: 'offline' },
    });
  });
});
