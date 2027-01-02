jest.mock('../src/config/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock('../src/services/matchingCache', () => ({
  invalidateMatchingFeeds: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/services/authUserCache', () => ({
  invalidateAuthUserCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/services/accountDeletion', () => ({
  permanentlyDeleteUser: jest.fn().mockResolvedValue(undefined),
}));

const { prisma } = require('../src/config/prisma');
const { invalidateMatchingFeeds } = require('../src/services/matchingCache');
const { invalidateAuthUserCache } = require('../src/services/authUserCache');
const { processClerkEvent } = require('../src/services/clerkUserSync');

function makeUser(overrides = {}) {
  return {
    id: 'user-uuid-1',
    clerkUserId: 'clerk_user_1',
    email: 'verified@college.edu',
    name: 'Custom Mindcraft Name',
    photoUrl: 'https://mindcraft.example/custom-avatar.png',
    profileComplete: true,
    deletedAt: null,
    ...overrides,
  };
}

function makeClerkData(overrides = {}) {
  return {
    id: 'clerk_user_1',
    first_name: 'Clerk',
    last_name: 'Name',
    image_url: 'https://img.clerk.example/default.png',
    primary_email_address_id: 'email_1',
    email_addresses: [
      {
        id: 'email_1',
        email_address: 'clerk-updated@college.edu',
        verification: { status: 'verified' },
      },
    ],
    ...overrides,
  };
}

describe('clerkUserSync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...makeUser(),
      ...data,
    }));
    prisma.user.create.mockImplementation(async ({ data }) => ({
      id: 'new-user-uuid',
      ...data,
    }));
  });

  it('preserves custom name and photoUrl on user.updated for completed profiles and skips matching invalidation', async () => {
    const existing = makeUser();
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData(),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Custom Mindcraft Name');
    expect(result.photoUrl).toBe('https://mindcraft.example/custom-avatar.png');
    expect(result.email).toBe('clerk-updated@college.edu');
    expect(invalidateMatchingFeeds).not.toHaveBeenCalled();
    expect(invalidateAuthUserCache).toHaveBeenCalledWith(existing.clerkUserId, existing.clerkUserId);
  });

  it('preserves custom name and photoUrl on matching user.created (by email) for completed profiles and skips matching invalidation', async () => {
    const existing = makeUser({ clerkUserId: 'clerk_old_1', email: 'same@college.edu' });
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.created',
      data: makeClerkData({
        id: 'clerk_new_1',
        email_addresses: [
          {
            id: 'email_1',
            email_address: 'same@college.edu',
            verification: { status: 'verified' },
          },
        ],
      }),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: 'clerk_new_1',
        email: 'same@college.edu',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Custom Mindcraft Name');
    expect(result.photoUrl).toBe('https://mindcraft.example/custom-avatar.png');
    expect(invalidateMatchingFeeds).not.toHaveBeenCalled();
    expect(invalidateAuthUserCache).toHaveBeenCalledWith('clerk_new_1', 'clerk_old_1');
  });

  it('backfills null/empty photoUrl and whitespace name from Clerk on user.updated for completed profiles', async () => {
    const existing = makeUser({ name: '   ', photoUrl: null });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData(),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        name: 'Clerk Name',
        photoUrl: 'https://img.clerk.example/default.png',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Clerk Name');
    expect(result.photoUrl).toBe('https://img.clerk.example/default.png');
    expect(invalidateMatchingFeeds).toHaveBeenCalledWith(existing.id);
  });

  it('backfills only missing photoUrl while preserving custom name on user.updated for completed profiles', async () => {
    const existing = makeUser({ photoUrl: '' });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData(),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        photoUrl: 'https://img.clerk.example/default.png',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Custom Mindcraft Name');
    expect(result.photoUrl).toBe('https://img.clerk.example/default.png');
    expect(invalidateMatchingFeeds).toHaveBeenCalledWith(existing.id);
  });

  it('backfills missing name and photoUrl on matching user.created for completed profiles', async () => {
    const existing = makeUser({ name: '', photoUrl: null });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.created',
      data: makeClerkData(),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        name: 'Clerk Name',
        photoUrl: 'https://img.clerk.example/default.png',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Clerk Name');
    expect(result.photoUrl).toBe('https://img.clerk.example/default.png');
    expect(invalidateMatchingFeeds).toHaveBeenCalledWith(existing.id);
  });

  it('does not overwrite email with unverified Clerk email for completed profiles', async () => {
    const existing = makeUser();
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData({
        email_addresses: [
          {
            id: 'email_1',
            email_address: 'unverified@evil.example',
            verification: { status: 'unverified' },
          },
        ],
      }),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        deletedAt: null,
      },
    });
    expect(result.email).toBe('verified@college.edu');
    expect(result.name).toBe('Custom Mindcraft Name');
    expect(result.photoUrl).toBe('https://mindcraft.example/custom-avatar.png');
    expect(invalidateMatchingFeeds).not.toHaveBeenCalled();
  });

  it('does not overwrite email on matching user.created when Clerk email is unverified for completed profiles', async () => {
    const existing = makeUser();
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.created',
      data: makeClerkData({
        email_addresses: [
          {
            id: 'email_1',
            email_address: 'unverified@evil.example',
            verification: { status: 'unverified' },
          },
        ],
      }),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        deletedAt: null,
      },
    });
    expect(result.email).toBe('verified@college.edu');
    expect(invalidateMatchingFeeds).not.toHaveBeenCalled();
  });

  it('does not spuriously invalidate matching feeds when photoUrl is null on both user and Clerk payload', async () => {
    const existing = makeUser({ photoUrl: null });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData({ image_url: null, profile_image_url: null }),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        deletedAt: null,
      },
    });
    expect(invalidateMatchingFeeds).not.toHaveBeenCalled();
  });

  it('still updates name, photoUrl, and email for incomplete profiles', async () => {
    const existing = makeUser({ profileComplete: false });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData(),
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: existing.id },
      data: {
        clerkUserId: existing.clerkUserId,
        email: 'clerk-updated@college.edu',
        name: 'Clerk Name',
        photoUrl: 'https://img.clerk.example/default.png',
        deletedAt: null,
      },
    });
    expect(result.name).toBe('Clerk Name');
    expect(result.photoUrl).toBe('https://img.clerk.example/default.png');
    expect(invalidateMatchingFeeds).toHaveBeenCalledWith(existing.id);
  });

  it('still updates email when unverified on incomplete profiles (preserving existing behavior)', async () => {
    const existing = makeUser({ profileComplete: false });
    prisma.user.findUnique.mockResolvedValue(existing);
    prisma.user.update.mockImplementation(async ({ data }) => ({
      ...existing,
      ...data,
    }));

    const result = await processClerkEvent({
      type: 'user.updated',
      data: makeClerkData({
        email_addresses: [
          {
            id: 'email_1',
            email_address: 'unverified@example.com',
            verification: { status: 'unverified' },
          },
        ],
      }),
    });

    expect(result.email).toBe(`${existing.clerkUserId}@clerk.internal`);
    expect(result.name).toBe('Clerk Name');
    expect(result.photoUrl).toBe('https://img.clerk.example/default.png');
  });

  it('creates newly provisioned users with Clerk identity fields and invalidates caches', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue(null);

    const created = await processClerkEvent({
      type: 'user.created',
      data: makeClerkData(),
    });

    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        clerkUserId: 'clerk_user_1',
        email: 'clerk-updated@college.edu',
        name: 'Clerk Name',
        photoUrl: 'https://img.clerk.example/default.png',
      },
    });
    expect(created.name).toBe('Clerk Name');
    expect(invalidateMatchingFeeds).toHaveBeenCalledWith('new-user-uuid');
    expect(invalidateAuthUserCache).toHaveBeenCalledWith('clerk_user_1');
  });
});
