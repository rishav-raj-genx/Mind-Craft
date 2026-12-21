const { Worker } = require('bullmq');
const { getRedisClients } = require('../config/redis');
const { persistMessage } = require('../services/chatPersistenceService');
const { sanitizeErrorForLog } = require('../utils/logRedactor');

const DEFAULT_CHAT_PERSISTENCE_CONCURRENCY = 5;
let workerInstance = null;

function startChatPersistenceWorker() {
  if (workerInstance) return workerInstance;

  const { base } = getRedisClients();
  if (!base) throw new Error('Redis is required for chat persistence worker');

  const concurrency = Math.max(
    1,
    Number.parseInt(
      process.env.CHAT_PERSISTENCE_CONCURRENCY || String(DEFAULT_CHAT_PERSISTENCE_CONCURRENCY),
      10,
    ) || DEFAULT_CHAT_PERSISTENCE_CONCURRENCY,
  );

  workerInstance = new Worker(
    'chat-persistence',
    async (job) => persistMessage(job.data),
    {
      connection: base,
      concurrency,
    },
  );

  workerInstance.on('completed', (job) => console.log(`Chat message persisted: ${job.id}`));
  workerInstance.on('failed', (job, error) => {
    console.error(`Chat message persistence failed: ${job?.id || 'unknown'}`, sanitizeErrorForLog(error));
  });
  workerInstance.on('error', (error) => {
    console.error('Chat persistence worker error:', sanitizeErrorForLog(error));
  });

  return workerInstance;
}

function isChatPersistenceWorkerRunning() {
  return Boolean(workerInstance);
}

async function closeChatPersistenceWorker() {
  if (!workerInstance) return;
  try {
    await workerInstance.close();
    console.log('Chat persistence worker closed cleanly');
  } catch (err) {
    console.error('Error closing chat persistence worker:', sanitizeErrorForLog(err));
  } finally {
    workerInstance = null;
  }
}

if (require.main === module) {
  require('dotenv').config();
  const worker = startChatPersistenceWorker();

  const handleShutdown = async (signal) => {
    console.log(`Received ${signal}, closing chat persistence worker...`);
    try {
      await worker.close();
      console.log('Chat persistence worker closed successfully.');
      process.exit(0);
    } catch (err) {
      console.error('Error during chat persistence worker shutdown:', sanitizeErrorForLog(err));
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));
}

module.exports = {
  DEFAULT_CHAT_PERSISTENCE_CONCURRENCY,
  startChatPersistenceWorker,
  closeChatPersistenceWorker,
  isChatPersistenceWorkerRunning,
};
