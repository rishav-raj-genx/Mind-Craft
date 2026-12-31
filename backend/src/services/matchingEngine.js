const { Prisma } = require('@prisma/client');
const { prisma } = require('../config/prisma');
const { resolveUser } = require('../utils/userResolver');
const {
  MATCH_FEED_PREFIX,
  getCachedFeed,
  setCachedFeed,
  getFeedEpoch,
} = require('./matchingCache');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_OFFSET = 10000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function clampLimit(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), MAX_LIMIT) : DEFAULT_LIMIT;
}

function clampOffset(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), MAX_OFFSET) : 0;
}

function normalizeMatch(row) {
  return {
    tutor: {
      id: row.id,
      uid: row.clerkUserId,
      name: row.name,
      photoUrl: row.photoUrl,
      createdAt: row.createdAt,
      collegeId: row.collegeId,
      college: row.collegeName || '',
      departmentId: row.departmentId,
      department: row.departmentName || '',
      year: row.year,
      averageRating: Number(row.averageRating || 0),
      totalSessions: Number(row.totalSessions || 0),
    },
    sharedSkills: row.sharedSkills || [],
    sharedSkillCount: Number(row.sharedSkillCount || 0),
    activityScore: Number(row.activityScore || 0),
    sameCollege: Boolean(row.sameCollege),
    compatibilityScore: Number(row.compatibilityScore || 0),
  };
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({
    score: row.compatibilityScore,
    sharedSkillCount: row.sharedSkillCount,
    totalSessions: row.tutor.totalSessions,
    averageRating: row.tutor.averageRating,
    id: row.tutor.id,
  })).toString('base64url');
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value.id || !UUID_REGEX.test(String(value.id)) || !Number.isFinite(Number(value.score))) return null;
    return value;
  } catch (_error) {
    return null;
  }
}

async function findMatches(uid, options = {}) {
  return queryMatches(uid, {
    ...options,
    sameCollegeOnly: Boolean(options.sameCollegeOnly),
  });
}

async function findBroadMatches(uid, limit = DEFAULT_LIMIT, offset = 0, skillFilter = null) {
  const opts = typeof limit === 'object' && limit !== null
    ? limit
    : { limit, offset, skillFilter };
  return queryMatches(uid, {
    ...opts,
    sameCollegeOnly: false,
  });
}

async function findAnyMatches(uid, limit = DEFAULT_LIMIT, offset = 0) {
  const user = await resolveUser(uid);
  if (!user) return [];

  const rows = await prisma.user.findMany({
    where: {
      id: { not: user.id },
      deletedAt: null,
    },
    orderBy: [
      { averageRating: 'desc' },
      { totalSessions: 'desc' },
      { id: 'asc' },
    ],
    skip: Math.max(Number(offset) || 0, 0),
    take: clampLimit(limit),
    select: {
      id: true,
      clerkUserId: true,
      name: true,
      photoUrl: true,
      collegeId: true,
      college: { select: { name: true } },
      departmentId: true,
      department: { select: { name: true } },
      year: true,
      averageRating: true,
      totalSessions: true,
    },
  });

  return rows.map((row) => normalizeMatch({
    ...row,
    collegeName: row.college?.name || '',
    departmentName: row.department?.name || '',
    sharedSkills: [],
    sharedSkillCount: 0,
    activityScore: 0,
    sameCollege: false,
    compatibilityScore: 0,
  }));
}

async function getUserSkillGraph(uid) {
  const user = await resolveUser(uid, {
    include: {
      skills: {
        select: { kind: true, skill: { select: { name: true } } },
      },
    },
  });

  return {
    teaches: (user?.skills || []).filter((item) => item.kind === 'TEACHES').map((item) => item.skill?.name || item.name || item),
    learns: (user?.skills || []).filter((item) => item.kind === 'LEARNS').map((item) => item.skill?.name || item.name || item),
  };
}

async function queryMatches(uid, options = {}) {
  const limit = clampLimit(options.limit);
  const offset = clampOffset(options.offset);
  const skillFilter = typeof options.skillFilter === 'string' && options.skillFilter.trim()
    ? options.skillFilter.trim().toLowerCase()
    : null;
  const collegeFilter = typeof options.college === 'string' && options.college.trim()
    ? options.college.trim()
    : null;
  const departmentFilter = typeof options.department === 'string' && options.department.trim()
    ? options.department.trim()
    : null;
  const yearFilter = options.year !== undefined && options.year !== null && String(options.year).trim()
    ? String(options.year).trim()
    : null;
  const parsedRating = Number(options.minRating);
  const minRating = Number.isFinite(parsedRating) && parsedRating > 0 ? parsedRating : 0;
  const sortBy = ['relevance', 'rating', 'name'].includes(options.sortBy)
    ? options.sortBy
    : 'relevance';
  const sameCollegeOnly = Boolean(options.sameCollegeOnly);
  const cursor = sortBy === 'relevance' ? decodeCursor(options.cursor) : null;

  const requester = await resolveUser(uid);
  if (!requester) return [];

  const feedPrefix = MATCH_FEED_PREFIX || 'match-feed:v1';
  const epoch = typeof getFeedEpoch === 'function' ? await getFeedEpoch() : '0';
  const cacheKey = [
    feedPrefix,
    requester.id,
    epoch,
    sameCollegeOnly ? 'strict' : 'broad',
    skillFilter || 'all',
    collegeFilter ? collegeFilter.toLowerCase() : 'all',
    departmentFilter ? departmentFilter.toLowerCase() : 'all',
    yearFilter ? yearFilter.toLowerCase() : 'all',
    minRating,
    sortBy,
    limit,
    options.cursor || offset,
  ].join(':');
  const cached = await getCachedFeed(cacheKey);
  if (cached) return cached;

  const cursorParams = cursor
    ? Prisma.sql`
      AND (
        score.compatibility_score < ${Number(cursor.score)}
        OR (
          score.compatibility_score = ${Number(cursor.score)}
          AND score.shared_skill_count < ${Number(cursor.sharedSkillCount)}
        )
        OR (
          score.compatibility_score = ${Number(cursor.score)}
          AND score.shared_skill_count = ${Number(cursor.sharedSkillCount)}
          AND score.total_sessions < ${Number(cursor.totalSessions)}
        )
        OR (
          score.compatibility_score = ${Number(cursor.score)}
          AND score.shared_skill_count = ${Number(cursor.sharedSkillCount)}
          AND score.total_sessions = ${Number(cursor.totalSessions)}
          AND score.average_rating < ${Number(cursor.averageRating)}
        )
        OR (
          score.compatibility_score = ${Number(cursor.score)}
          AND score.shared_skill_count = ${Number(cursor.sharedSkillCount)}
          AND score.total_sessions = ${Number(cursor.totalSessions)}
          AND score.average_rating = ${Number(cursor.averageRating)}
          AND score.id > ${cursor.id}
        )
      )
    `
    : Prisma.empty;

  let orderBySql = Prisma.sql`
    ORDER BY compatibility_score DESC, shared_skill_count DESC,
      total_sessions DESC, average_rating DESC, id ASC
  `;
  if (sortBy === 'rating') {
    orderBySql = Prisma.sql`
      ORDER BY average_rating DESC, compatibility_score DESC,
        total_sessions DESC, id ASC
    `;
  } else if (sortBy === 'name') {
    orderBySql = Prisma.sql`
      ORDER BY LOWER(name) ASC, compatibility_score DESC, id ASC
    `;
  }

  const rows = await prisma.$queryRaw(Prisma.sql`
    WITH requester AS (
      SELECT
        u.id,
        u."collegeId" AS college_id,
        COUNT(us."skillId") FILTER (WHERE us.kind = 'LEARNS')::numeric AS learning_count,
        COUNT(us."skillId") FILTER (WHERE us.kind = 'TEACHES')::numeric AS teaching_count
      FROM "User" u
      LEFT JOIN "UserSkill" us ON us."userId" = u.id
      WHERE u.id = ${requester.id}::uuid
      GROUP BY u.id
    ),
    overlap AS (
      SELECT
        candidate."userId" AS candidate_id,
        s."normalizedName" AS normalized_skill_name,
        s.name AS name,
        candidate.kind AS candidate_kind,
        requested.kind AS requested_kind
      FROM "UserSkill" requested
      JOIN "Skill" req ON req.id = requested."skillId"
      JOIN "Skill" s
        ON s."normalizedName" = req."normalizedName"
      JOIN "UserSkill" candidate
        ON candidate."skillId" = s.id
       AND candidate.kind <> requested.kind
      WHERE requested."userId" = ${requester.id}::uuid
        AND candidate."userId" <> ${requester.id}::uuid
        AND req."normalizedName" IS NOT NULL
        AND s."normalizedName" IS NOT NULL
        AND (${skillFilter}::text IS NULL OR s."normalizedName" = ${skillFilter}::text)
      UNION ALL
      SELECT
        candidate."userId" AS candidate_id,
        COALESCE(s."normalizedName", LOWER(TRIM(s.name))) AS normalized_skill_name,
        s.name AS name,
        candidate.kind AS candidate_kind,
        requested.kind AS requested_kind
      FROM "UserSkill" requested
      JOIN "Skill" req ON req.id = requested."skillId"
      JOIN "Skill" s
        ON LOWER(TRIM(s.name)) = LOWER(TRIM(req.name))
      JOIN "UserSkill" candidate
        ON candidate."skillId" = s.id
       AND candidate.kind <> requested.kind
      WHERE requested."userId" = ${requester.id}::uuid
        AND candidate."userId" <> ${requester.id}::uuid
        AND (req."normalizedName" IS NULL OR s."normalizedName" IS NULL)
        AND (${skillFilter}::text IS NULL OR COALESCE(s."normalizedName", LOWER(TRIM(s.name))) = ${skillFilter}::text)
    ),
    grouped AS (
      SELECT
        candidate_id,
        COUNT(DISTINCT normalized_skill_name)::numeric AS shared_skill_count,
        COUNT(DISTINCT normalized_skill_name) FILTER (WHERE requested_kind = 'LEARNS' AND candidate_kind = 'TEACHES')::numeric AS candidate_teaches_count,
        COUNT(DISTINCT normalized_skill_name) FILTER (WHERE requested_kind = 'TEACHES' AND candidate_kind = 'LEARNS')::numeric AS candidate_learns_count,
        ARRAY_AGG(DISTINCT name ORDER BY name) AS shared_skills
      FROM overlap
      GROUP BY candidate_id
    ),
    score AS (
      SELECT
        u.id,
        u."clerkUserId",
        u.name,
        u."photoUrl",
        u."createdAt" AS created_at,
        u."collegeId" AS college_id,
        col.name AS college_name,
        u."departmentId" AS department_id,
        dept.name AS department_name,
        u.year,
        u."averageRating"::numeric AS average_rating,
        u."totalSessions" AS total_sessions,
        grouped.shared_skills,
        grouped.shared_skill_count,
        (requester.college_id IS NOT NULL AND u."collegeId" = requester.college_id) AS same_college,
        LEAST(COUNT(teaching."skillId")::numeric / 10, 1) AS activity_score,
        (
          -- Reciprocal skill match (highest boost: user teaches what requester learns AND learns what requester teaches)
          CASE
            WHEN grouped.candidate_teaches_count > 0 AND grouped.candidate_learns_count > 0 THEN 0.50
            WHEN grouped.candidate_teaches_count > 0 THEN 0.35
            ELSE 0.20
          END
          -- Shared skill counts positively weight the score (more shared skills = higher score, capped at 5)
          + 0.20 * LEAST(grouped.shared_skill_count / 5.0, 1.0)
          -- Same college bonus
          + 0.15 * CASE WHEN requester.college_id IS NOT NULL AND u."collegeId" = requester.college_id THEN 1 ELSE 0 END
          -- Activity score bonus (active tutors)
          + 0.10 * LEAST(COUNT(teaching."skillId")::numeric / 10.0, 1.0)
          -- Rating bonus
          + 0.05 * LEAST(u."averageRating"::numeric / 5.0, 1.0)
        ) AS compatibility_score
      FROM grouped
      JOIN "User" u ON u.id = grouped.candidate_id
      CROSS JOIN requester
      LEFT JOIN "College" col ON col.id = u."collegeId"
      LEFT JOIN "Department" dept ON dept.id = u."departmentId"
      LEFT JOIN "UserSkill" teaching
        ON teaching."userId" = u.id
       AND teaching.kind = 'TEACHES'
      WHERE u."deletedAt" IS NULL
        AND (${sameCollegeOnly}::boolean = false OR (requester.college_id IS NOT NULL AND u."collegeId" = requester.college_id))
        AND (
          ${collegeFilter}::text IS NULL
          OR u."collegeId"::text = ${collegeFilter}::text
          OR LOWER(TRIM(COALESCE(col.name, u."collegeLocation", ''))) = LOWER(TRIM(${collegeFilter}::text))
        )
        AND (
          ${departmentFilter}::text IS NULL
          OR u."departmentId"::text = ${departmentFilter}::text
          OR LOWER(TRIM(COALESCE(dept.name, ''))) = LOWER(TRIM(${departmentFilter}::text))
        )
        AND (
          ${yearFilter}::text IS NULL
          OR LOWER(TRIM(COALESCE(u.year, ''))) = LOWER(TRIM(${yearFilter}::text))
        )
        AND (${minRating}::numeric <= 0 OR u."averageRating"::numeric >= ${minRating}::numeric)
      GROUP BY
        u.id, col.name, dept.name, requester.college_id, requester.learning_count,
        requester.teaching_count, grouped.shared_skills,
        grouped.shared_skill_count, grouped.candidate_teaches_count,
        grouped.candidate_learns_count
    )
    SELECT
      id,
      "clerkUserId" AS "clerkUserId",
      name,
      "photoUrl" AS "photoUrl",
      created_at AS "createdAt",
      college_id AS "collegeId",
      college_name AS "collegeName",
      department_id AS "departmentId",
      department_name AS "departmentName",
      year,
      average_rating AS "averageRating",
      total_sessions AS "totalSessions",
      shared_skills AS "sharedSkills",
      shared_skill_count AS "sharedSkillCount",
      same_college AS "sameCollege",
      activity_score AS "activityScore",
      compatibility_score AS "compatibilityScore"
    FROM score
    WHERE 1 = 1
    ${cursorParams}
    ${orderBySql}
    OFFSET ${cursor ? 0 : offset}
    LIMIT ${limit}
  `);

  const result = rows.map(normalizeMatch);
  await setCachedFeed(cacheKey, result, 300);
  return result;
}

module.exports = {
  findMatches,
  findBroadMatches,
  findAnyMatches,
  getUserSkillGraph,
  encodeCursor,
};
