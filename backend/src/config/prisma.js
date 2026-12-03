const { PrismaClient } = require('@prisma/client');

const REQUIRED_SSL_MODES = new Set(['require', 'verify-ca', 'verify-full']);

function validateDatabaseTls(databaseUrl, nodeEnv = process.env.NODE_ENV) {
  if (nodeEnv !== 'production') return;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required in production');
  }

  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch (_err) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URI');
  }

  const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
  if (!REQUIRED_SSL_MODES.has(sslMode)) {
    throw new Error(
      'DATABASE_URL must enforce TLS in production (sslmode=require, verify-ca, or verify-full)',
    );
  }
}

validateDatabaseTls(process.env.DATABASE_URL, process.env.NODE_ENV);

const globalForPrisma = globalThis;

const prisma = globalForPrisma.__mindcraftPrisma || new PrismaClient({
  log: process.env.NODE_ENV === 'development'
    ? ['warn', 'error']
    : ['error'],
});

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__mindcraftPrisma = prisma;
}

async function disconnectPrisma() {
  await prisma.$disconnect();
}

module.exports = { prisma, disconnectPrisma, validateDatabaseTls };
