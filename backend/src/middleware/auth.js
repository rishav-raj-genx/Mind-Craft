const { verifyToken } = require('@clerk/express');
const { prisma } = require('../config/prisma');
const { resolveUser } = require('../utils/userResolver');
const { getOrLoadAuthUser } = require('../services/authUserCache');

const AUTH_USER_INCLUDE = {
  college: true,
  department: true,
  skills: { include: { skill: true } },
};

function getBearerToken(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function isOnboardingRoute(req, suffix) {
  if (req.method && req.method.toUpperCase() !== 'POST') return false;
  const pathname = (req.path || (typeof req.url === 'string' ? req.url.split('?')[0] : '')).replace(/\/+$/, '') || '/';
  return pathname === suffix || pathname === `/api/user${suffix}` || pathname === `/api/users${suffix}`;
}

async function authenticate(req, options = {}) {
  const token = getBearerToken(req);
  if (!token) {
    const error = new Error('Unauthorized: Invalid or missing token');
    error.statusCode = 401;
    throw error;
  }

  if (process.env.NODE_ENV === 'production' && !process.env.CLERK_SECRET_KEY) {
    const error = new Error('Authentication service misconfigured');
    error.statusCode = 500;
    throw error;
  }

  let claims;
  try {
    claims = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY,
    });
  } catch (_err) {
    const error = new Error('Unauthorized: Invalid or missing token');
    error.statusCode = 401;
    throw error;
  }

  const clerkUserId = claims?.sub;
  if (!clerkUserId) {
    const error = new Error('Unauthorized: Invalid or missing token');
    error.statusCode = 401;
    throw error;
  }

  const isRegisterRoute = isOnboardingRoute(req, '/register');
  const isUserSyncRoute = isOnboardingRoute(req, '/sync');
  const allowUnregistered = Boolean(options.allowUnregistered || isRegisterRoute);

  const user = await getOrLoadAuthUser(
    clerkUserId,
    () => prisma.user?.findUnique
      ? prisma.user.findUnique({ where: { clerkUserId }, include: AUTH_USER_INCLUDE })
      : resolveUser(clerkUserId, { includeDeleted: true, include: AUTH_USER_INCLUDE }),
    { bypassCache: isRegisterRoute || isUserSyncRoute },
  );

  if (user && user.deletedAt) {
    const error = new Error('This account has been deactivated');
    error.statusCode = 403;
    throw error;
  }

  if (!user) {
    if (allowUnregistered) {
      req.auth = { ...claims, userId: clerkUserId, clerkUserId };
      req.user = {
        clerkUserId,
        uid: clerkUserId,
        email: claims.email || '',
        name: claims.name || '',
        profileComplete: false,
        isUnregistered: true,
      };
      return req.user;
    }
    const error = new Error('Unauthorized: User record not found');
    error.statusCode = 401;
    throw error;
  }

  req.auth = { ...claims, userId: clerkUserId, clerkUserId };
  req.user = { ...user, uid: clerkUserId, clerkUserId };
  return req.user;
}

async function requireAuth(req, res, next) {
  try {
    const isRegister = isOnboardingRoute(req, '/register');
    await authenticate(req, { allowUnregistered: isRegister });
    return next();
  } catch (err) {
    const status = err.statusCode || 401;
    return res.status(status).json({
      success: false,
      error: err.message || 'Unauthorized: Invalid or missing token',
    });
  }
}

async function requireClerkAuth(req, res, next) {
  try {
    await authenticate(req, { allowUnregistered: true });
    return next();
  } catch (err) {
    const status = err.statusCode || 401;
    return res.status(status).json({
      success: false,
      error: err.message || 'Unauthorized: Invalid or missing token',
    });
  }
}

async function optionalAuth(req, _res, next) {
  const token = getBearerToken(req);
  if (!token) {
    req.auth = null;
    req.user = null;
    return next();
  }

  try {
    await authenticate(req, { allowUnregistered: true });
  } catch (_err) {
    req.auth = null;
    req.user = null;
  }
  return next();
}

module.exports = {
  requireAuth,
  requireClerkAuth,
  optionalAuth,
  getBearerToken,
  authenticate,
};
