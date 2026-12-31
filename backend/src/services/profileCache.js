const { getRedisClients } = require('../config/redis');

const PROFILE_CACHE_PREFIX = 'profile:v1:';
const PROFILE_CACHE_TTL_SECONDS = 60;

function getRedisClient() {
  try {
    return getRedisClients()?.base || null;
  } catch (error) {
    console.warn('[ProfileCache Redis Error]:', error.message);
    return null;
  }
}

function getProfileCacheKey(userId, isOwner) {
  return `${PROFILE_CACHE_PREFIX}${userId}:${isOwner ? 'owner' : 'public'}`;
}

async function prepareClient(client) {
  if (client?.status === 'wait') await client.connect();
}

async function getCachedProfile(userId, isOwner) {
  if (!userId) return null;
  const client = getRedisClient();
  if (!client || typeof client.get !== 'function') return null;

  try {
    await prepareClient(client);
    const value = await client.get(getProfileCacheKey(userId, isOwner));
    return value ? JSON.parse(value) : null;
  } catch (error) {
    console.warn('Profile cache read skipped:', error.message);
    return null;
  }
}

async function setCachedProfile(userId, isOwner, payload, ttlSeconds = PROFILE_CACHE_TTL_SECONDS) {
  if (!userId || !payload) return;
  const client = getRedisClient();
  if (!client || typeof client.set !== 'function') return;

  try {
    await prepareClient(client);
    const ttl = Number.isInteger(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : PROFILE_CACHE_TTL_SECONDS;
    await client.set(getProfileCacheKey(userId, isOwner), JSON.stringify(payload), 'EX', ttl);
  } catch (error) {
    console.warn('Profile cache write skipped:', error.message);
  }
}

async function invalidateProfileCache(...userIds) {
  const ids = [...new Set(userIds.flat().filter((id) => typeof id === 'string' && id))];
  if (!ids.length) return;
  const client = getRedisClient();
  if (!client || typeof client.del !== 'function') return;

  const keys = ids.flatMap((id) => [getProfileCacheKey(id, true), getProfileCacheKey(id, false)]);
  try {
    await prepareClient(client);
    await client.del(...keys);
  } catch (error) {
    console.warn('Profile cache invalidation skipped:', error.message);
  }
}

module.exports = {
  PROFILE_CACHE_PREFIX,
  PROFILE_CACHE_TTL_SECONDS,
  getProfileCacheKey,
  getCachedProfile,
  setCachedProfile,
  invalidateProfileCache,
};
