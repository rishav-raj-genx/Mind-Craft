const { prisma } = require('../config/prisma');
const { clerkClient } = require('../config/clerk');
const { invalidateMatchingFeeds } = require('./matchingCache');
const { invalidateAuthUserCache } = require('./authUserCache');
const { invalidateProfileCache } = require('./profileCache');

async function safeInvalidate(userId, ...clerkUserIds) {
  await Promise.all([
    typeof invalidateMatchingFeeds === 'function' ? invalidateMatchingFeeds(userId) : undefined,
    typeof invalidateProfileCache === 'function' ? invalidateProfileCache(userId) : undefined,
    invalidateAuthUserCache(...clerkUserIds),
  ]);
}

/**
 * Permanently deletes personal user data and irreversibly anonymizes the User row
 * inside a transaction so referential integrity for sessions/ledger/forum is preserved
 * without retaining any PII.
 */
async function permanentlyDeleteUser(user, { deleteClerkUser = false } = {}) {
  if (!user || !user.id) return null;

  const now = new Date();
  const anonymizedEmail = `deleted_${user.id}@deleted.mindcraft.invalid`;

  const applyDeletion = async (tx) => {
    if (tx.userSkill?.deleteMany) {
      await tx.userSkill.deleteMany({ where: { userId: user.id } });
    }
    if (tx.userFollow?.deleteMany) {
      await tx.userFollow.deleteMany({
        where: { OR: [{ followerId: user.id }, { followingId: user.id }] },
      });
    }
    if (tx.matchRequest?.deleteMany) {
      await tx.matchRequest.deleteMany({
        where: { OR: [{ requesterId: user.id }, { recipientId: user.id }] },
      });
    }
    if (tx.activityDay?.deleteMany) {
      await tx.activityDay.deleteMany({ where: { userId: user.id } });
    }
    if (tx.userBadge?.deleteMany) {
      await tx.userBadge.deleteMany({ where: { userId: user.id } });
    }
    if (tx.doubtVote?.deleteMany) {
      await tx.doubtVote.deleteMany({ where: { userId: user.id } });
    }
    if (tx.chatMessage?.deleteMany) {
      await tx.chatMessage.deleteMany({ where: { senderId: user.id } });
    }
    if (tx.chatParticipant?.deleteMany) {
      await tx.chatParticipant.deleteMany({ where: { userId: user.id } });
    }
    if (tx.chatThread?.updateMany) {
      await tx.chatThread.updateMany({
        where: { lastSenderId: user.id },
        data: { lastSenderId: null, lastMessage: null },
      });
    }

    return tx.user.update({
      where: { id: user.id },
      data: {
        email: anonymizedEmail,
        name: 'Deleted User',
        photoUrl: null,
        bannerUrl: null,
        gender: null,
        collegeId: null,
        collegeLocation: null,
        departmentId: null,
        year: null,
        latitude: null,
        longitude: null,
        lastLocationUpdate: null,
        linkedinUsername: null,
        githubUsername: null,
        leetcodeUsername: null,
        codeforcesUsername: null,
        codechefUsername: null,
        profileComplete: false,
        deletedAt: now,
      },
    });
  };

  const deletedUser = typeof prisma.$transaction === 'function'
    ? await prisma.$transaction(applyDeletion)
    : await applyDeletion(prisma);

  await safeInvalidate(user.id, user.clerkUserId, deletedUser?.clerkUserId);

  if (deleteClerkUser && user.clerkUserId && clerkClient?.users?.deleteUser) {
    try {
      await clerkClient.users.deleteUser(user.clerkUserId);
    } catch (err) {
      // Clerk user may already be deleted or unavailable in offline test environments
      if (err?.status !== 404) {
        console.warn('[AccountDeletion] Clerk user deletion skipped:', err?.message || err);
      }
    }
  }

  return deletedUser;
}

module.exports = { permanentlyDeleteUser };
