const Redis = require('ioredis');

let clients;

function buildRedisOptions(redisUrl, nodeEnv = process.env.NODE_ENV) {
  if (!redisUrl) {
    if (nodeEnv === 'production') {
      throw new Error('REDIS_URL is required in production');
    }
    return null;
  }

  const trimmed = String(redisUrl).trim();
  const isTls = trimmed.startsWith('rediss://');

  if (nodeEnv === 'production' && !isTls && process.env.REDIS_ALLOW_INSECURE !== 'true') {
    throw new Error('REDIS_URL must use rediss:// (TLS) in production');
  }

  return {
    url: trimmed,
    options: {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      ...(isTls ? { tls: { rejectUnauthorized: true } } : {}),
    },
  };
}

function createRedisClient() {
  const config = buildRedisOptions(process.env.REDIS_URL, process.env.NODE_ENV);
  if (!config) return null;
  return new Redis(config.url, config.options);
}

function getRedisClients() {
  if (clients) return clients;
  const base = createRedisClient();
  if (!base) {
    clients = { base: null, publisher: null, subscriber: null };
    return clients;
  }

  clients = {
    base,
    publisher: base,
    subscriber: base.duplicate(),
  };
  return clients;
}

async function closeRedis() {
  if (!clients) return;
  await Promise.all(
    [clients.base, clients.subscriber]
      .filter(Boolean)
      .map((client) => client.quit().catch(() => client.disconnect())),
  );
  clients = null;
}

module.exports = { getRedisClients, closeRedis, buildRedisOptions };
