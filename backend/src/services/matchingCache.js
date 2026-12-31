const { getRedisClients } = require('../config/redis');

function getRedisClient() {
  try {
    const clients = getRedisClients();
    return clients?.base || null;
  } catch (error) {
    console.warn('[MatchingCache Redis Error]:', error.message);
    return null;
  }
}

const DEFAULT_CACHE_TTL_SECONDS = 300; // 5 minutes explicit TTL to prevent unbounded cache growth

async function getCachedFeed(key) {
  const client = getRedisClient();
  if (!client) return null;
  try {
    if (client.status === 'wait') await client.connect();
    const value = await client.get(key);
    return value ? JSON.parse(value) : null;
  } catch (error) {
    console.warn('Matching cache read skipped:', error.message);
    return null;
  }
}

async function setCachedFeed(key, value, ttlSeconds = DEFAULT_CACHE_TTL_SECONDS) {
  const client = getRedisClient();
  if (!client) return;
  try {
    if (client.status === 'wait') await client.connect();
    const ttl = Number.isInteger(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : DEFAULT_CACHE_TTL_SECONDS;
    await client.set(key, JSON.stringify(value), 'EX', ttl);
  } catch (error) {
    console.warn('Matching cache write skipped:', error.message);
  }
}

const MATCH_FEED_PREFIX = 'match-feed:v1';
const MATCH_FEED_EPOCH_KEY = `${MATCH_FEED_PREFIX}:epoch`;

async function getFeedEpoch() {
  const client = getRedisClient();
  if (!client) return '0';
  try {
    if (client.status === 'wait') await client.connect();
    const value = await client.get(MATCH_FEED_EPOCH_KEY);
    return value ? String(value) : '0';
  } catch (error) {
    console.warn('Matching cache epoch read skipped:', error.message);
    return '0';
  }
}

async function invalidateMatchingFeeds(_userId) {
  const client = getRedisClient();
  if (!client) return;
  try {
    if (client.status === 'wait') await client.connect();
    if (typeof client.incr !== 'function') {
      throw new Error('Redis client does not support INCR');
    }
    // O(1) epoch bump invalidates stale feeds without SCAN/KEYS/DEL across Redis
    await client.incr(MATCH_FEED_EPOCH_KEY);
  } catch (error) {
    console.warn('Matching cache invalidation skipped:', error.message);
  }
}

module.exports = {
  MATCH_FEED_PREFIX,
  MATCH_FEED_EPOCH_KEY,
  getCachedFeed,
  setCachedFeed,
  getFeedEpoch,
  invalidateMatchingFeeds,
};
