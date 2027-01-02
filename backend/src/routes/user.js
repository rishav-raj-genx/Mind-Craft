const net = require('node:net');
const express = require('express');
const router = express.Router();

const { requireAuth, requireClerkAuth } = require('../middleware/auth');
const { prisma } = require('../config/prisma');
const { resolveUser, isUuid } = require('../utils/userResolver');
const { getTransactionHistory } = require('../services/tokenEconomy');
const { getUserSkillGraph } = require('../services/matchingEngine');
const { invalidateMatchingFeeds } = require('../services/matchingCache');
const { invalidateAuthUserCache } = require('../services/authUserCache');
const {
  getCachedProfile,
  setCachedProfile,
  invalidateProfileCache,
} = require('../services/profileCache');
const { permanentlyDeleteUser } = require('../services/accountDeletion');
const { clerkClient } = require('../config/clerk');
const { calculateStreak, recordCheckIn } = require('../services/streakCalculator');
const { getIstDateKey, toIstActivityDate } = require('../utils/istDate');
const { evaluateAndPersistBadges } = require('../services/badgeCalculator');
const { getPagination } = require('../utils/pagination');
const { pickSocialHandles, formatSocialHandles } = require('../utils/socialHandles');

const PROFILE_INCLUDE = {
  college: true,
  department: true,
  skills: { include: { skill: true } },
};

const TRANSACTION_OPTIONS = { maxWait: 10000, timeout: 15000 };
const MAX_MEDIA_BYTES = 2 * 1024 * 1024;

const MATCHING_USER_FIELDS = [
  'name',
  'photoUrl',
  'collegeId',
  'collegeLocation',
  'departmentId',
  'year',
  'deletedAt',
];

function normalizeComparableValue(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.getTime();
  return value;
}

function didMatchingFieldsChange(before, nextData) {
  if (!before) return true;
  return MATCHING_USER_FIELDS.some((field) => (
    Object.prototype.hasOwnProperty.call(nextData, field)
    && normalizeComparableValue(before[field]) !== normalizeComparableValue(nextData[field])
  ));
}

async function safeInvalidateMatchingFeeds(userId) {
  if (typeof invalidateMatchingFeeds === 'function') {
    await invalidateMatchingFeeds(userId);
  }
}

async function safeInvalidateAuthUser(clerkUserId) {
  await invalidateAuthUserCache(clerkUserId);
}

async function safeInvalidateProfileCache(...userIds) {
  if (typeof invalidateProfileCache === 'function') {
    await invalidateProfileCache(...userIds);
  }
}

function isRetryablePrismaRace(error) {
  return ['P2002', 'P2025', 'P2028', 'P2034'].includes(error?.code);
}

async function withPrismaRaceRetry(operation, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isRetryablePrismaRace(error) || attempt === attempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
  throw new Error('Database operation could not be completed after retries');
}

const SAFE_IMAGE_DATA_URI_REGEX = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

function isPrivateOrReservedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipType = net.isIP(host);
  if (ipType === 4) {
    const parts = host.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipType === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return true;
    }
    if (host.startsWith('::ffff:')) {
      return isPrivateOrReservedHostname(host.slice(7));
    }
  }
  return false;
}

function validateMediaUrl(value, fieldLabel) {
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).trim();
  if (!normalized) return '';
  if (Buffer.byteLength(normalized, 'utf8') > MAX_MEDIA_BYTES) {
    const err = new Error(`${fieldLabel} is too large. Maximum allowed size is 2 MB.`);
    err.statusCode = 413;
    throw err;
  }

  if (normalized.toLowerCase().startsWith('data:')) {
    if (!SAFE_IMAGE_DATA_URI_REGEX.test(normalized)) {
      const err = new Error(`${fieldLabel} must be a valid PNG, JPEG, or WebP image.`);
      err.statusCode = 400;
      throw err;
    }
    return normalized;
  }

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch (_err) {
    const err = new Error(`${fieldLabel} must be a valid HTTPS image URL.`);
    err.statusCode = 400;
    throw err;
  }

  if (parsed.protocol !== 'https:' || isPrivateOrReservedHostname(parsed.hostname)) {
    const err = new Error(`${fieldLabel} must use a public HTTPS URL.`);
    err.statusCode = 400;
    throw err;
  }

  return normalized;
}

function resolveValidatedPhotoUrl(body = {}) {
  const raw = body.photoUrl !== undefined ? body.photoUrl : body.avatarUrl;
  return validateMediaUrl(raw, 'Profile photo');
}

async function upsertInitialActivityDay(tx, userId) {
  if (!tx.activityDay?.upsert) return;
  const dateKey = getIstDateKey(new Date());
  const activityDate = toIstActivityDate(dateKey);
  const existingDay = typeof tx.activityDay.findUnique === 'function'
    ? await tx.activityDay.findUnique({
        where: { userId_activityDate: { userId, activityDate } },
        select: { activityTypes: true },
      })
    : null;

  const activityTypes = Array.from(new Set([...(existingDay?.activityTypes || []), 'app_open']));
  await tx.activityDay.upsert({
    where: { userId_activityDate: { userId, activityDate } },
    update: { activityTypes: { set: activityTypes } },
    create: { userId, activityDate, activityTypes },
  });
}

function normalizeSkillNames(skills) {
  return [...new Set(
    (Array.isArray(skills) ? skills : [])
      .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
      .filter(Boolean),
  )];
}

async function findOrCreateSkill(skillModel, skillName) {
  if (!skillModel) return null;
  if (typeof skillModel.findFirst === 'function') {
    const existing = await skillModel.findFirst({
      where: {
        OR: [
          { name: { equals: skillName, mode: 'insensitive' } },
          { normalizedName: { equals: skillName, mode: 'insensitive' } },
        ],
      },
    });
    if (existing) return existing;
  }

  if (typeof skillModel.create === 'function') {
    try {
      return await skillModel.create({
        data: { name: skillName, normalizedName: skillName },
      });
    } catch (err) {
      if (err?.code === 'P2002') {
        if (typeof skillModel.findFirst === 'function') {
          const raced = await skillModel.findFirst({
            where: {
              OR: [
                { name: { equals: skillName, mode: 'insensitive' } },
                { normalizedName: { equals: skillName, mode: 'insensitive' } },
              ],
            },
          });
          if (raced) return raced;
        }
        if (typeof skillModel.findUnique === 'function') {
          const byName = await skillModel.findUnique({ where: { name: skillName } }).catch(() => null);
          if (byName) return byName;
          const byNormalized = await skillModel.findUnique({ where: { normalizedName: skillName } }).catch(() => null);
          if (byNormalized) return byNormalized;
        }
      }
      throw err;
    }
  }

  return skillModel.upsert({
    where: { name: skillName },
    create: { name: skillName, normalizedName: skillName },
    update: { normalizedName: skillName },
  });
}

async function resolveSkillSelections(prismaClient, teaches, learns) {
  const teachNames = Array.isArray(teaches) ? normalizeSkillNames(teaches) : null;
  const learnNames = Array.isArray(learns) ? normalizeSkillNames(learns) : null;
  const allNames = [...new Set([...(teachNames || []), ...(learnNames || [])])];

  const skillMap = new Map();
  for (const skillName of allNames) {
    const resolved = await findOrCreateSkill(prismaClient.skill, skillName);
    if (resolved) {
      skillMap.set(skillName, resolved);
    }
  }

  return {
    teachSkills: teachNames ? teachNames.map((n) => skillMap.get(n)).filter(Boolean) : null,
    learnSkills: learnNames ? learnNames.map((n) => skillMap.get(n)).filter(Boolean) : null,
  };
}

async function syncUserSkillsInTx(tx, userId, kind, resolvedSkills) {
  if (!Array.isArray(resolvedSkills)) return false;
  let skillsChanged = true;
  if (typeof tx.userSkill?.findMany === 'function') {
    const existingRows = await tx.userSkill.findMany({
      where: { userId, kind },
      select: { skillId: true },
    });
    const prevIds = new Set((existingRows || []).map((row) => row.skillId));
    const nextIds = new Set(resolvedSkills.map((skill) => skill.id));
    skillsChanged = prevIds.size !== nextIds.size
      || [...nextIds].some((id) => !prevIds.has(id));
  }
  await tx.userSkill.deleteMany({
    where: { userId, kind },
  });

  for (const resolvedSkill of resolvedSkills) {
    await tx.userSkill.upsert({
      where: {
        userId_skillId_kind: {
          userId,
          skillId: resolvedSkill.id,
          kind,
        },
      },
      create: { userId, skillId: resolvedSkill.id, kind },
      update: {},
    });
  }
  return skillsChanged;
}

async function findOrCreateByInsensitiveName(model, cleanName, createData, updateData) {
  if (!model) return null;
  if (typeof model.findFirst === 'function') {
    const existing = await model.findFirst({
      where: { name: { equals: cleanName, mode: 'insensitive' } },
    });
    if (existing) return existing;
  }

  if (typeof model.create === 'function') {
    try {
      return await model.create({ data: createData });
    } catch (err) {
      if (err?.code === 'P2002') {
        if (typeof model.findFirst === 'function') {
          const raced = await model.findFirst({
            where: { name: { equals: cleanName, mode: 'insensitive' } },
          });
          if (raced) return raced;
        }
        if (typeof model.findUnique === 'function') {
          const byName = await model.findUnique({ where: { name: cleanName } }).catch(() => null);
          if (byName) return byName;
        }
      }
      throw err;
    }
  }

  return model.upsert({
    where: { name: cleanName },
    create: createData,
    update: updateData,
  });
}

async function upsertCollegeAndDepartment(client, college, collegeLocation, department, defaults = {}) {
  let collegeId = defaults.collegeId ?? null;
  if (college && typeof college === 'string' && college.trim()) {
    const cleanCollege = college.trim();
    const cleanLoc = collegeLocation && typeof collegeLocation === 'string' ? collegeLocation.trim() : null;
    const c = await findOrCreateByInsensitiveName(
      client.college,
      cleanCollege,
      { name: cleanCollege, ...(cleanLoc ? { location: cleanLoc } : {}) },
      cleanLoc ? { location: cleanLoc } : {},
    );
    collegeId = c?.id ?? collegeId;
  }

  let departmentId = defaults.departmentId ?? null;
  if (department && typeof department === 'string' && department.trim()) {
    const cleanDept = department.trim();
    const d = await findOrCreateByInsensitiveName(
      client.department,
      cleanDept,
      { name: cleanDept },
      {},
    );
    departmentId = d?.id ?? departmentId;
  }

  return { collegeId, departmentId };
}

async function resolveVerifiedEmail(req, clerkUserId) {
  const claimEmail = req.user?.email || req.auth?.email;
  if (claimEmail && typeof claimEmail === 'string' && !claimEmail.endsWith('@clerk.internal')) {
    return claimEmail.trim().toLowerCase();
  }
  try {
    if (clerkClient?.users?.getUser) {
      const clerkUser = await clerkClient.users.getUser(clerkUserId);
      const primary =
        clerkUser?.emailAddresses?.find((e) => e.id === clerkUser.primaryEmailAddressId) ||
        clerkUser?.emailAddresses?.[0];
      const verified = !primary?.verification || primary.verification.status === 'verified';
      if (verified && primary?.emailAddress) {
        return primary.emailAddress.trim().toLowerCase();
      }
    }
  } catch (_err) {
    // Fallback to internal Clerk identifier email when Clerk API is unreachable
  }
  return `${clerkUserId}@clerk.internal`;
}

async function findUserByIdentity(tx, clerkUserId, email) {
  const hasTrustedEmail = Boolean(email && !email.endsWith('@clerk.internal'));
  if (tx.user?.findFirst) {
    return tx.user.findFirst({
      where: {
        OR: [
          { clerkUserId },
          ...(hasTrustedEmail ? [{ email: { equals: email, mode: 'insensitive' }, deletedAt: null }] : []),
        ],
      },
    });
  }
  if (tx.user?.findUnique) {
    const byClerk = await tx.user.findUnique({ where: { clerkUserId } });
    if (byClerk) return byClerk;
    if (hasTrustedEmail) {
      return tx.user.findUnique({ where: { email } }).catch(() => null);
    }
  }
  return null;
}

function normalizeUser(u, { includePrivate = false } = {}) {
  if (!u) return null;
  const teaches = (u.skills || [])
    .filter((s) => s.kind === 'TEACHES')
    .map((s) => s.skill?.name || s.name || s);
  const learns = (u.skills || [])
    .filter((s) => s.kind === 'LEARNS')
    .map((s) => s.skill?.name || s.name || s);

  const base = {
    id: u.id,
    uid: u.clerkUserId,
    clerkUserId: u.clerkUserId,
    name: u.name,
    photoUrl: u.photoUrl || '',
    bannerUrl: u.bannerUrl || '',
    gender: u.gender || '',
    college: u.college?.name || u.collegeLocation || '',
    collegeLocation: u.collegeLocation || '',
    collegeId: u.collegeId || null,
    department: u.department?.name || '',
    departmentId: u.departmentId || null,
    year: u.year || '',
    ...formatSocialHandles(u),
    averageRating: Number(u.averageRating) || 0,
    totalSessions: u.totalSessions || 0,
    mind_tokens: u.mindTokens || 0,
    tokenBalance: u.mindTokens || 0,
    currentStreak: u.currentStreak || 0,
    longestStreak: u.longestStreak || 0,
    profileComplete: Boolean(u.profileComplete),
    isActive: !u.deletedAt,
    teaches,
    learns,
    createdAt: u.createdAt ? new Date(u.createdAt).getTime() : Date.now(),
  };

  if (includePrivate) {
    base.email = u.email;
    base.latitude = u.latitude === null || u.latitude === undefined ? 0 : Number(u.latitude);
    base.longitude = u.longitude === null || u.longitude === undefined ? 0 : Number(u.longitude);
  }

  return base;
}

async function prepareProfileDependencies(payload, defaults = {}) {
  const validatedPhotoUrl = resolveValidatedPhotoUrl(payload);
  const validatedBannerUrl = validateMediaUrl(payload.bannerUrl, 'Profile banner');

  const [{ collegeId, departmentId }, { teachSkills, learnSkills }] = await Promise.all([
    upsertCollegeAndDepartment(
      prisma,
      payload.college,
      payload.collegeLocation,
      payload.department,
      defaults,
    ),
    resolveSkillSelections(prisma, payload.teaches, payload.learns),
  ]);

  return {
    validatedPhotoUrl,
    validatedBannerUrl,
    collegeId,
    departmentId,
    teachSkills,
    learnSkills,
  };
}

router.post('/register', requireClerkAuth, async (req, res, next) => {
  try {
    const clerkUserId = req.user.clerkUserId;
    const email = await resolveVerifiedEmail(req, clerkUserId);
    const {
      name,
      collegeLocation,
      year,
      gender,
      latitude,
      longitude,
    } = req.body;

    const {
      validatedPhotoUrl,
      collegeId,
      departmentId,
      teachSkills,
      learnSkills,
    } = await prepareProfileDependencies(req.body);

    let shouldInvalidateMatching = false;
    const user = await withPrismaRaceRetry(() => prisma.$transaction(async (tx) => {
      const existing = await findUserByIdentity(tx, clerkUserId, email);
      if (existing && existing.deletedAt) {
        throw Object.assign(new Error('This account has been deactivated'), { statusCode: 403 });
      }
      if (existing && existing.clerkUserId && existing.clerkUserId !== clerkUserId) {
        throw Object.assign(new Error('An account with this email already exists'), { statusCode: 409 });
      }

      const userData = {
        name: (name && typeof name === 'string' && name.trim()) || existing?.name || email.split('@')[0] || 'Mindcraft Student',
        email: email || existing?.email || `${clerkUserId}@clerk.internal`,
        photoUrl: validatedPhotoUrl !== undefined ? (validatedPhotoUrl || existing?.photoUrl || '') : (existing?.photoUrl || ''),
        gender: gender || existing?.gender || '',
        collegeId: collegeId || existing?.collegeId,
        collegeLocation: (collegeLocation && typeof collegeLocation === 'string' && collegeLocation.trim()) || existing?.collegeLocation || '',
        departmentId: departmentId || existing?.departmentId,
        year: year ? String(year) : (existing?.year || ''),
        latitude: latitude !== undefined ? Number(latitude) : (existing?.latitude || 0),
        longitude: longitude !== undefined ? Number(longitude) : (existing?.longitude || 0),
        ...pickSocialHandles(req.body),
        currentStreak: Math.max(existing?.currentStreak || 0, 1),
        longestStreak: Math.max(existing?.longestStreak || 0, 1),
        totalActiveDays: Math.max(existing?.totalActiveDays || 0, 1),
        profileComplete: true,
        deletedAt: null,
      };

      const savedUser = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { ...userData, clerkUserId },
          })
        : await tx.user.create({
            data: { clerkUserId, ...userData },
          });

      const teachesChanged = await syncUserSkillsInTx(tx, savedUser.id, 'TEACHES', teachSkills);
      const learnsChanged = await syncUserSkillsInTx(tx, savedUser.id, 'LEARNS', learnSkills);
      shouldInvalidateMatching = !existing
        || didMatchingFieldsChange(existing, userData)
        || teachesChanged
        || learnsChanged;
      await upsertInitialActivityDay(tx, savedUser.id);

      return tx.user.findUnique
        ? (await tx.user.findUnique({ where: { id: savedUser.id }, include: PROFILE_INCLUDE })) || savedUser
        : savedUser;
    }, TRANSACTION_OPTIONS));

    if (shouldInvalidateMatching) {
      await safeInvalidateMatchingFeeds(user.id);
    }
    await safeInvalidateAuthUser(clerkUserId);
    await safeInvalidateProfileCache(user.id);

    const regUid = user.clerkUserId || clerkUserId;
    try {
      await recordCheckIn(regUid);
      await calculateStreak(regUid);
    } catch (_streakErr) {
      // non-blocking initial streak checkin
    }

    try {
      if (typeof evaluateAndPersistBadges === 'function') {
        await evaluateAndPersistBadges(regUid);
      }
    } catch (_badgeErr) {
      // non-blocking initial badge evaluation
    }

    const fullUser = await resolveUser(user.id, { include: PROFILE_INCLUDE });

    const normalized = normalizeUser(fullUser || user, { includePrivate: true });
    res.status(200).json({
      success: true,
      registered: true,
      message: 'Profile registered successfully',
      user: normalized,
      data: normalized,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/sync', requireClerkAuth, async (req, res, next) => {
  try {
    const clerkUserId = req.user.clerkUserId;
    const email = await resolveVerifiedEmail(req, clerkUserId);
    const {
      name,
      college,
      collegeLocation,
      department,
      year,
      gender,
      latitude,
      longitude,
    } = req.body;

    const {
      validatedPhotoUrl,
      validatedBannerUrl,
      collegeId,
      departmentId,
      teachSkills,
      learnSkills,
    } = await prepareProfileDependencies(req.body);

    let shouldInvalidateMatching = false;
    const syncedUser = await withPrismaRaceRetry(() => prisma.$transaction(async (tx) => {
      const existing = await findUserByIdentity(tx, clerkUserId, email);
      if (existing && existing.deletedAt) {
        throw Object.assign(new Error('This account has been deactivated'), { statusCode: 403 });
      }
      if (existing && existing.clerkUserId && existing.clerkUserId !== clerkUserId) {
        throw Object.assign(new Error('An account with this email already exists'), { statusCode: 409 });
      }

      const hasProfileFields = Boolean(existing?.profileComplete || (college && department));
      const userData = {
        name: (name && typeof name === 'string' && name.trim()) || existing?.name || (email ? email.split('@')[0] : 'Mindcraft Student'),
        email: email || existing?.email || `${clerkUserId}@clerk.internal`,
        ...(validatedPhotoUrl !== undefined ? { photoUrl: validatedPhotoUrl } : {}),
        ...(validatedBannerUrl !== undefined ? { bannerUrl: validatedBannerUrl } : {}),
        ...(gender !== undefined ? { gender } : {}),
        ...(collegeId !== null && collegeId !== undefined ? { collegeId } : {}),
        ...(collegeLocation !== undefined ? { collegeLocation: String(collegeLocation).trim() } : {}),
        ...(departmentId !== null && departmentId !== undefined ? { departmentId } : {}),
        ...(year !== undefined ? { year: String(year) } : {}),
        ...(latitude !== undefined ? { latitude: Number(latitude) } : {}),
        ...(longitude !== undefined ? { longitude: Number(longitude) } : {}),
        ...pickSocialHandles(req.body),
        profileComplete: hasProfileFields,
      };

      const u = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { ...userData, clerkUserId, deletedAt: null },
          })
        : await tx.user.create({
            data: { clerkUserId, ...userData, deletedAt: null },
          });

      const teachesChanged = await syncUserSkillsInTx(tx, u.id, 'TEACHES', teachSkills);
      const learnsChanged = await syncUserSkillsInTx(tx, u.id, 'LEARNS', learnSkills);
      shouldInvalidateMatching = !existing
        || didMatchingFieldsChange(existing, { ...userData, deletedAt: null })
        || teachesChanged
        || learnsChanged;

      return tx.user.findUnique
        ? (await tx.user.findUnique({ where: { id: u.id }, include: PROFILE_INCLUDE })) || u
        : u;
    }, TRANSACTION_OPTIONS));

    if (shouldInvalidateMatching) {
      await safeInvalidateMatchingFeeds(syncedUser.id);
    }
    await safeInvalidateAuthUser(clerkUserId);
    await safeInvalidateProfileCache(syncedUser.id);

    const fullUser = await resolveUser(syncedUser.id, {
      include: PROFILE_INCLUDE,
    });

    const normalized = normalizeUser(fullUser || syncedUser, { includePrivate: true });
    res.status(200).json({
      success: true,
      message: 'User synced successfully',
      user: normalized,
      data: normalized,
    });
  } catch (err) {
    next(err);
  }
});

async function handleProfileUpdate(targetUser, payload) {
  const {
    name,
    collegeLocation,
    year,
    gender,
    latitude,
    longitude,
  } = payload;

  const {
    validatedPhotoUrl,
    validatedBannerUrl,
    collegeId,
    departmentId,
    teachSkills,
    learnSkills,
  } = await prepareProfileDependencies(payload, {
    collegeId: targetUser.collegeId,
    departmentId: targetUser.departmentId,
  });

  const updateData = {
    ...(name !== undefined ? { name } : {}),
    ...(collegeId !== undefined ? { collegeId } : {}),
    ...(collegeLocation !== undefined ? { collegeLocation } : {}),
    ...(departmentId !== undefined ? { departmentId } : {}),
    ...(year !== undefined ? { year: String(year) } : {}),
    ...(validatedPhotoUrl !== undefined ? { photoUrl: validatedPhotoUrl } : {}),
    ...(validatedBannerUrl !== undefined ? { bannerUrl: validatedBannerUrl } : {}),
    ...(gender !== undefined ? { gender } : {}),
    ...(latitude !== undefined ? { latitude: Number(latitude) } : {}),
    ...(longitude !== undefined ? { longitude: Number(longitude) } : {}),
    ...pickSocialHandles(payload),
    profileComplete: true,
  };

  let shouldInvalidateMatching = false;
  await withPrismaRaceRetry(() => prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: targetUser.id },
      data: updateData,
    });

    const teachesChanged = await syncUserSkillsInTx(tx, targetUser.id, 'TEACHES', teachSkills);
    const learnsChanged = await syncUserSkillsInTx(tx, targetUser.id, 'LEARNS', learnSkills);
    shouldInvalidateMatching = didMatchingFieldsChange(targetUser, updateData)
      || teachesChanged
      || learnsChanged;
  }, TRANSACTION_OPTIONS));

  if (shouldInvalidateMatching) {
    await safeInvalidateMatchingFeeds(targetUser.id);
  }
  await safeInvalidateAuthUser(targetUser.clerkUserId);
  await safeInvalidateProfileCache(targetUser.id);

  const updated = await resolveUser(targetUser.id, {
    include: PROFILE_INCLUDE,
  });

  return normalizeUser(updated || targetUser, { includePrivate: true });
}

router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const user = await resolveUser(req.user.clerkUserId || req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const normalized = await handleProfileUpdate(user, req.body);
    res.json({
      success: true,
      message: 'Profile updated',
      data: normalized,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/metadata/options', async (_req, res, next) => {
  try {
    const [colleges, departments] = await Promise.all([
      prisma.college.findMany({ select: { name: true }, orderBy: { name: 'asc' } }),
      prisma.department.findMany({ select: { name: true }, orderBy: { name: 'asc' } }),
    ]);

    res.json({
      success: true,
      data: {
        colleges: colleges.map((c) => c.name),
        departments: departments.map((d) => d.name),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/search', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      return res.json({
        success: true,
        count: 0,
        data: [],
      });
    }

    const { limit, offset } = getPagination(req.query);
    const takeLimit = Math.min(limit || 20, 20);

    const currentUser = req.user?.id ? req.user : await resolveUser(req.user.clerkUserId);
    const excludeId = currentUser ? currentUser.id : undefined;

    const users = await prisma.user.findMany({
      where: {
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
        OR: [
          ...(isUuid(q) ? [{ id: q }] : []),
          { clerkUserId: q },
          { clerkUserId: { contains: q, mode: 'insensitive' } },
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { college: { name: { contains: q, mode: 'insensitive' } } },
          { department: { name: { contains: q, mode: 'insensitive' } } },
          { skills: { some: { skill: { name: { contains: q, mode: 'insensitive' } } } } },
        ],
      },
      include: {
        college: true,
        department: true,
        skills: { include: { skill: true } },
      },
      orderBy: { name: 'asc' },
      skip: offset,
      take: takeLimit,
    });

    const data = users.map(normalizeUser);

    res.json({
      success: true,
      count: data.length,
      limit: takeLimit,
      offset,
      hasMore: data.length === takeLimit,
      data,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireClerkAuth, async (req, res, next) => {
  try {
    const clerkId = req.user?.clerkUserId || req.auth?.userId;
    const user = await resolveUser(clerkId, {
      include: {
        college: true,
        department: true,
        skills: { include: { skill: true } },
      },
    });

    if (!user || !user.profileComplete) {
      return res.status(200).json({
        success: true,
        registered: false,
        needsOnboarding: true,
        user: null,
        message: 'No Mindcraft account/profile is attached to this email yet. Please complete signup first.',
      });
    }

    const formatted = normalizeUser(user, { includePrivate: true });
    return res.status(200).json({
      success: true,
      registered: true,
      needsOnboarding: false,
      user: formatted,
      data: formatted,
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await resolveUser(req.user.clerkUserId || req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    await permanentlyDeleteUser(user, { deleteClerkUser: true });

    res.json({ success: true, message: 'Account permanently deleted' });
  } catch (err) {
    next(err);
  }
});

router.get('/:uid/profile', requireAuth, async (req, res, next) => {
  try {
    let user = (req.params.uid === req.user?.clerkUserId || req.params.uid === req.user?.id) && req.user?.skills
      ? req.user
      : await resolveUser(req.params.uid, {
          include: {
            college: true,
            department: true,
            skills: { include: { skill: true } },
          },
        });

    if (!user) {
      if (req.params.uid === req.user?.clerkUserId || req.params.uid === req.user?.id) {
        user = req.user;
      } else {
        return res.status(404).json({ success: false, error: 'User not found' });
      }
    }

    const isOwner = Boolean(
      (user.clerkUserId && user.clerkUserId === req.user?.clerkUserId) ||
      (user.id && user.id === req.user?.id),
    );

    if (user.id) {
      const cachedProfile = await getCachedProfile(user.id, isOwner);
      if (cachedProfile) {
        return res.json({ success: true, data: cachedProfile });
      }
    }

    const uid = user.clerkUserId;
    const tokenBalance = Number(user.mindTokens) || 0;
    const directTeaches = (user.skills || []).filter((s) => s.kind === 'TEACHES').map((s) => s.skill?.name || s.name || s);
    const directLearns = (user.skills || []).filter((s) => s.kind === 'LEARNS').map((s) => s.skill?.name || s.name || s);

    const completedWhere = {
      OR: [{ teacherId: user.id }, { learnerId: user.id }],
      status: 'COMPLETED',
    };

    const [transactions, streak, skillGraph, completedAggregate, ratedSessions] = await Promise.all([
      isOwner ? getTransactionHistory(uid, 10, null, { user }).catch(() => []) : Promise.resolve([]),
      calculateStreak(uid, { user }).catch(() => ({
        currentStreak: user.currentStreak || 0,
        longestStreak: user.longestStreak || 0,
        activeDates: [],
        activityDays: [],
        grid: [],
      })),
      (directTeaches.length > 0 || directLearns.length > 0)
        ? Promise.resolve({ teaches: directTeaches, learns: directLearns })
        : getUserSkillGraph(uid).catch(() => ({ teaches: directTeaches, learns: directLearns })),
      (user.id && typeof prisma.tutoringSession.aggregate === 'function')
        ? prisma.tutoringSession.aggregate({
            where: completedWhere,
            _count: { id: true },
            _sum: { duration: true },
          }).catch(() => null)
        : Promise.resolve(null),
      user.id ? prisma.tutoringSession.findMany({
        where: {
          OR: [{ teacherId: user.id }, { learnerId: user.id }],
          status: 'COMPLETED',
          completionKey: { not: null },
        },
        select: {
          id: true,
          title: true,
          teacherId: true,
          learnerId: true,
          scheduledFor: true,
          completionKey: true,
          teacher: { select: { clerkUserId: true } },
          learner: { select: { clerkUserId: true } },
        },
        orderBy: { scheduledFor: 'desc' },
        take: 50,
      }).catch(() => []) : Promise.resolve([]),
    ]);

    const completedSessionsCount = completedAggregate?._count?.id ?? 0;
    const summedMinutes = completedAggregate?._sum?.duration;
    const totalStudyHours = summedMinutes !== undefined && summedMinutes !== null
      ? +((summedMinutes || 0) / 60).toFixed(1)
      : +((completedSessionsCount * 60) / 60).toFixed(1);
    const averageRating = Number(user.averageRating) || 0;

    const reviews = (ratedSessions || [])
      .map((s) => {
        if (!s.completionKey) return null;
        let parsed = null;
        try {
          parsed = JSON.parse(s.completionKey);
        } catch (_e) {
          return null;
        }
        const isTeacher = s.teacherId === user.id;
        const reviewEntry = isTeacher
          ? (parsed[`learner_${s.learnerId}`] || (parsed.rating ? { rating: parsed.rating, comment: parsed.comment } : null))
          : parsed[`teacher_${s.teacherId}`];
        if (!reviewEntry || !reviewEntry.rating) return null;
        return {
          sessionId: s.id,
          skill: s.title || 'Tutoring',
          rating: Number(reviewEntry.rating),
          ratingComment: reviewEntry.comment || '',
          learnerUid: s.learner?.clerkUserId || '',
          reviewerUid: isTeacher ? (s.learner?.clerkUserId || '') : (s.teacher?.clerkUserId || ''),
          scheduledAt: s.scheduledFor ? new Date(s.scheduledFor).getTime() : 0,
        };
      })
      .filter(Boolean);

    const profileData = {
      user: normalizeUser(user, { includePrivate: isOwner }),
      profileComplete: Boolean(user.profileComplete),
      tokenBalance,
      recentTransactions: isOwner ? transactions : [],
      streak,
      skillGraph,
      reviews,
      stats: {
        completedSessionsCount,
        totalStudyHours,
        averageRating,
      },
    };

    if (user.id) {
      await setCachedProfile(user.id, isOwner, profileData);
    }

    res.json({
      success: true,
      data: profileData,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:uid/follow', requireAuth, async (req, res, next) => {
  try {
    const [follower, target] = await Promise.all([
      resolveUser(req.user.clerkUserId || req.user.id),
      resolveUser(req.params.uid),
    ]);

    if (!follower || !target) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    if (follower.id === target.id) {
      return res.status(400).json({ success: false, error: 'Cannot follow yourself' });
    }

    if (prisma.userFollow?.upsert) {
      await prisma.userFollow.upsert({
        where: {
          followerId_followingId: {
            followerId: follower.id,
            followingId: target.id,
          },
        },
        create: {
          followerId: follower.id,
          followingId: target.id,
        },
        update: {},
      });
    }

    res.json({
      success: true,
      message: 'Successfully followed user',
      data: {
        followerId: follower.id,
        followingId: target.id,
        uid: target.clerkUserId,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/:uid/follow', requireAuth, async (req, res, next) => {
  try {
    const [follower, target] = await Promise.all([
      resolveUser(req.user.clerkUserId || req.user.id),
      resolveUser(req.params.uid),
    ]);

    if (!follower || !target) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    if (prisma.userFollow?.deleteMany) {
      await prisma.userFollow.deleteMany({
        where: {
          followerId: follower.id,
          followingId: target.id,
        },
      });
    }

    res.json({ success: true, message: 'Successfully unfollowed user' });
  } catch (err) {
    next(err);
  }
});

router.get('/:uid/following', requireAuth, async (req, res, next) => {
  try {
    let user = await resolveUser(req.params.uid);
    if (!user) {
      if (req.params.uid === req.user?.clerkUserId || req.params.uid === req.user?.id) {
        user = req.user;
      } else {
        return res.status(404).json({ success: false, error: 'User not found' });
      }
    }

    const { limit, offset } = getPagination(req.query);
    const follows = prisma.userFollow?.findMany && user.id
      ? await prisma.userFollow.findMany({
          where: {
            followerId: user.id,
            following: { deletedAt: null },
          },
          include: {
            following: {
              include: {
                college: true,
                department: true,
                skills: { include: { skill: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          skip: offset,
          take: limit,
        })
      : [];

    const data = follows.map((f) => normalizeUser(f.following)).filter(Boolean);
    res.json({
      success: true,
      count: data.length,
      limit,
      offset,
      hasMore: data.length === limit,
      data,
    });
  } catch (err) {
    next(err);
  }
});

async function handleSkillsUpdate(req, res, next) {
  try {
    const user = await resolveUser(req.params.uid);
    if (!user || (user.clerkUserId !== req.user.clerkUserId && user.id !== req.user.id)) {
      return res.status(403).json({ success: false, error: "Cannot update another user's skills" });
    }

    const { teaches, learns } = req.body;
    const normalized = await handleProfileUpdate(user, { teaches, learns });

    res.json({
      success: true,
      message: 'Skills updated',
      data: normalized,
    });
  } catch (err) {
    next(err);
  }
}

router.put('/:uid/skills', requireAuth, handleSkillsUpdate);
router.patch('/:uid/skills', requireAuth, handleSkillsUpdate);

router.get('/:uid', requireAuth, async (req, res, next) => {
  try {
    let user = await resolveUser(req.params.uid, {
      include: {
        college: true,
        department: true,
        skills: { include: { skill: true } },
      },
    });

    if (!user) {
      if (req.params.uid === req.user?.clerkUserId || req.params.uid === req.user?.id) {
        user = req.user;
      } else {
        return res.status(404).json({ success: false, error: 'User not found' });
      }
    }
    const isOwner = Boolean(
      (user.clerkUserId && user.clerkUserId === req.user?.clerkUserId) ||
      (user.id && user.id === req.user?.id),
    );
    res.json({ success: true, data: normalizeUser(user, { includePrivate: isOwner }) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:uid', requireAuth, async (req, res, next) => {
  try {
    const user = await resolveUser(req.params.uid);
    if (!user || (user.clerkUserId !== req.user.clerkUserId && user.id !== req.user.id)) {
      return res.status(403).json({ success: false, error: "Cannot delete another user's profile" });
    }

    await permanentlyDeleteUser(user, { deleteClerkUser: true });

    res.json({ success: true, message: 'Account permanently deleted' });
  } catch (err) {
    next(err);
  }
});

router.patch('/:uid', requireAuth, async (req, res, next) => {
  try {
    const user = await resolveUser(req.params.uid);
    if (!user || (user.clerkUserId !== req.user.clerkUserId && user.id !== req.user.id)) {
      return res.status(403).json({ success: false, error: "Cannot update another user's profile" });
    }

    const normalized = await handleProfileUpdate(user, req.body);

    res.json({
      success: true,
      message: 'Profile updated',
      data: normalized,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
