const mockWorkerInstances = [];

jest.mock('bullmq', () => ({
  Worker: jest.fn().mockImplementation((name, processor, options) => {
    const instance = {
      name,
      processor,
      options,
      on: jest.fn(),
      close: jest.fn().mockResolvedValue(),
    };
    mockWorkerInstances.push(instance);
    return instance;
  }),
}));

jest.mock('../src/config/redis', () => ({
  getRedisClients: jest.fn(() => ({
    base: { on: jest.fn() },
  })),
}));

const mockTx = {
  chatMessage: {
    upsert: jest.fn(),
  },
  chatThread: {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  },
};

const mockPrisma = {
  chatParticipant: {
    findUnique: jest.fn(),
  },
  $transaction: jest.fn(async (cb) => cb(mockTx)),
};

jest.mock('../src/config/prisma', () => ({
  prisma: mockPrisma,
}));

const {
  DEFAULT_CHAT_PERSISTENCE_CONCURRENCY,
  startChatPersistenceWorker,
  closeChatPersistenceWorker,
} = require('../src/workers/chatPersistenceWorker');
const { persistMessage } = require('../src/services/chatPersistenceService');

describe('Chat Persistence Worker & Service', () => {
  const originalConcurrency = process.env.CHAT_PERSISTENCE_CONCURRENCY;

  beforeEach(() => {
    jest.clearAllMocks();
    mockWorkerInstances.length = 0;
    delete process.env.CHAT_PERSISTENCE_CONCURRENCY;
    mockPrisma.chatParticipant.findUnique.mockResolvedValue({
      threadId: 'thread-1',
      userId: 'user-1',
      leftAt: null,
    });
    mockTx.chatMessage.upsert.mockImplementation(async ({ create }) => ({
      id: create.id || 'msg-1',
      threadId: create.threadId,
      senderId: create.senderId,
      clientMessageId: create.clientMessageId,
      text: create.text,
      createdAt: create.createdAt || new Date(),
    }));
  });

  afterEach(async () => {
    await closeChatPersistenceWorker();
    if (originalConcurrency === undefined) {
      delete process.env.CHAT_PERSISTENCE_CONCURRENCY;
    } else {
      process.env.CHAT_PERSISTENCE_CONCURRENCY = originalConcurrency;
    }
  });

  it('defaults CHAT_PERSISTENCE_CONCURRENCY to a value greater than 1', () => {
    expect(DEFAULT_CHAT_PERSISTENCE_CONCURRENCY).toBeGreaterThan(1);
    startChatPersistenceWorker();
    expect(mockWorkerInstances).toHaveLength(1);
    expect(mockWorkerInstances[0].options.concurrency).toBe(DEFAULT_CHAT_PERSISTENCE_CONCURRENCY);
  });

  it('uses configured CHAT_PERSISTENCE_CONCURRENCY env var and falls back on invalid values', async () => {
    process.env.CHAT_PERSISTENCE_CONCURRENCY = '10';
    startChatPersistenceWorker();
    expect(mockWorkerInstances[0].options.concurrency).toBe(10);
    await closeChatPersistenceWorker();

    mockWorkerInstances.length = 0;
    process.env.CHAT_PERSISTENCE_CONCURRENCY = '0';
    startChatPersistenceWorker();
    expect(mockWorkerInstances[0].options.concurrency).toBe(DEFAULT_CHAT_PERSISTENCE_CONCURRENCY);
    await closeChatPersistenceWorker();

    mockWorkerInstances.length = 0;
    process.env.CHAT_PERSISTENCE_CONCURRENCY = 'invalid';
    startChatPersistenceWorker();
    expect(mockWorkerInstances[0].options.concurrency).toBe(DEFAULT_CHAT_PERSISTENCE_CONCURRENCY);
    await closeChatPersistenceWorker();

    mockWorkerInstances.length = 0;
    process.env.CHAT_PERSISTENCE_CONCURRENCY = '-3';
    startChatPersistenceWorker();
    expect(mockWorkerInstances[0].options.concurrency).toBe(1);
  });

  it('skips assertParticipant only when skipParticipantCheck is true', async () => {
    await persistMessage({
      messageId: 'msg-skip',
      threadId: 'thread-1',
      senderId: 'user-1',
      clientMessageId: 'cid-1',
      text: 'Skip check',
    }, { skipParticipantCheck: true });
    expect(mockPrisma.chatParticipant.findUnique).not.toHaveBeenCalled();

    await persistMessage({
      messageId: 'msg-check',
      threadId: 'thread-1',
      senderId: 'user-1',
      clientMessageId: 'cid-2',
      text: 'Run check',
    });
    expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
  });

  it('keeps participant verification enabled when worker processes a queued job', async () => {
    startChatPersistenceWorker();
    const { processor } = mockWorkerInstances[0];

    await processor({
      data: {
        messageId: 'msg-worker',
        threadId: 'thread-1',
        senderId: 'user-1',
        clientMessageId: 'cid-worker',
        text: 'From queue',
      },
    });

    expect(mockPrisma.chatParticipant.findUnique).toHaveBeenCalledTimes(1);
    expect(mockTx.chatMessage.upsert).toHaveBeenCalledTimes(1);
  });
});
