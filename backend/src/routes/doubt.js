const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { body } = require('express-validator');
const router = express.Router();

const { requireAuth, optionalAuth } = require('../middleware/auth');
const { formatValidationErrors } = require('../middleware/errorHandler');
const { prisma } = require('../config/prisma');
const { awardForumAnswer } = require('../services/tokenEconomy');
const { generateStudyHint } = require('../services/sarvamAI');
const { v4: uuidv4 } = require('uuid');
const { getPagination } = require('../utils/pagination');
const { broadcastToGlobal } = require('../services/chatService');
const { emitToUser, emitToAll } = require('../config/socket');
const { resolveUser } = require('../utils/userResolver');
const { evaluateAndPersistBadges } = require('../services/badgeCalculator');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_DOUBT_IMAGES = 4;
const MAX_DOUBT_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_COMPRESSED_IMAGE_BYTES = 320 * 1024;
const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

function isDisallowedImageSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return true;
  const headText = buffer.subarray(0, 128).toString('utf8').trimStart().toLowerCase();
  return (
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<script') ||
    headText.startsWith('<?php')
  );
}

function matchesImageMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

const uploadDoubtImages = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOUBT_IMAGE_BYTES,
    files: MAX_DOUBT_IMAGES,
  },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase().trim();
    if (ALLOWED_IMAGE_MIMES.includes(mime)) {
      cb(null, true);
      return;
    }
    const err = new Error(`Invalid image format: "${file.mimetype}". Accepted formats: image/jpeg, image/png, image/webp.`);
    err.statusCode = 415;
    cb(err, false);
  },
});



const compressDoubtImage = async (file, index) => {
  if (isDisallowedImageSignature(file.buffer) || !matchesImageMagicBytes(file.buffer)) {
    const error = new Error('Invalid or unsafe image file content. Only JPEG, PNG, and WebP images are allowed.');
    error.statusCode = 415;
    throw error;
  }

  try {
    let buffer = await sharp(file.buffer, { failOn: 'none' })
      .rotate()
      .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75, effort: 4 })
      .toBuffer();

    if (buffer.length > MAX_COMPRESSED_IMAGE_BYTES) {
      buffer = await sharp(file.buffer, { failOn: 'none' })
        .rotate()
        .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 60, effort: 5 })
        .toBuffer();
    }

    const metadata = await sharp(buffer).metadata();

    return {
      id: uuidv4(),
      order: index,
      mimeType: 'image/webp',
      fileName: `${file.fieldname || 'doubt'}-${index + 1}.webp`,
      width: metadata.width || null,
      height: metadata.height || null,
      size: buffer.length,
      dataUri: `data:image/webp;base64,${buffer.toString('base64')}`,
      createdAt: Date.now(),
    };
  } catch (err) {
    const error = new Error(`Corrupted or unreadable image file: ${err.message}`);
    error.statusCode = 400;
    throw error;
  }
};

const attachCompressedDoubtImages = async (req, _res, next) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (!files.length) {
      req.doubtImages = [];
      return next();
    }
    req.doubtImages = await Promise.all(files.map(compressDoubtImage));
    next();
  } catch (err) {
    err.statusCode = err.statusCode || 400;
    next(err);
  }
};

const processStudyHintInBackground = ({ doubtId, title, content, tag, authorId, clerkUserId }) => {
  void (async () => {
    let aiHint = null;
    let aiAssistModel = null;
    let aiAssistUsage;
    let aiAssistStatus = 'EMPTY';
    let aiAssistError = null;
    const aiAssistGeneratedAt = new Date();

    try {
      const result = await generateStudyHint({ title, content, tag });
      aiHint = result?.hint || null;
      aiAssistModel = result?.model || null;
      aiAssistUsage = result?.usage || undefined;
      aiAssistStatus = aiHint ? (result?.fallback ? 'FALLBACK' : 'GENERATED') : 'EMPTY';
      aiAssistError = result?.warning || null;
    } catch (err) {
      console.warn('Background Sarvam AI study hint failed:', err.message);
      aiAssistStatus = 'FAILED';
      aiAssistError = err.message || 'Failed to generate study hint';
    }

    try {
      await prisma.doubt.update({
        where: { id: doubtId },
        data: {
          aiHint,
          aiAssistProvider: 'sarvam-ai',
          aiAssistModel,
          aiAssistStatus,
          aiAssistUsage,
          aiAssistGeneratedAt,
          aiAssistError,
        },
      });
    } catch (dbErr) {
      console.error('Failed to persist background AI study hint:', dbErr.message);
    }

    const payload = {
      doubtId,
      aiHint: aiHint || '',
      aiAssistStatus: aiAssistStatus.toLowerCase(),
      aiAssistError: aiAssistError || null,
    };

    try {
      if (authorId) emitToUser(authorId, 'doubt:hint_ready', payload);
      if (clerkUserId && clerkUserId !== authorId) emitToUser(clerkUserId, 'doubt:hint_ready', payload);
      if (typeof emitToAll === 'function') emitToAll('doubt:hint_ready', payload);
    } catch (_socketErr) {
      // Socket.io server may not be initialized in isolated test runs
    }
  })();
};

function formatDoubt(d, currentUserId = null) {
  const images = (d.images || []).map((img) => ({
    id: img.id,
    order: img.sortOrder,
    mimeType: img.mimeType,
    fileName: img.fileName,
    width: img.width,
    height: img.height,
    size: img.sizeBytes,
    dataUri: img.objectKey,
  }));

  const answers = (d.answers || []).map((a) => {
    const isAnswerAuthorDeleted = Boolean(a.author?.deletedAt);
    return {
      answerId: a.id,
      id: a.id,
      authorUid: a.author?.clerkUserId || a.authorId,
      authorName: isAnswerAuthorDeleted ? 'Deleted User' : (a.author?.name || 'Anonymous'),
      authorPhoto: isAnswerAuthorDeleted ? '' : (a.author?.photoUrl || ''),
      authorAvatar: isAnswerAuthorDeleted ? '' : (a.author?.photoUrl || ''),
      content: a.content,
      createdAt: new Date(a.createdAt).getTime(),
      isAccepted: a.isAccepted,
    };
  });

  const upvotedBy = (d.votes || []).map((v) => v.user?.clerkUserId || v.userId);
  const hasUpvoted = currentUserId
    ? (d.votes || []).some((v) => v.userId === currentUserId || (v.user && v.user.clerkUserId === currentUserId))
    : false;
  const isAuthorDeleted = Boolean(d.author?.deletedAt);

  return {
    id: d.id,
    questionId: d.id,
    authorUid: d.author?.clerkUserId || d.authorId,
    authorName: isAuthorDeleted ? 'Deleted User' : (d.author?.name || 'Anonymous'),
    authorPhoto: isAuthorDeleted ? '' : (d.author?.photoUrl || ''),
    authorAvatar: isAuthorDeleted ? '' : (d.author?.photoUrl || ''),
    authorCollege: isAuthorDeleted ? '' : (d.author?.college?.name || ''),
    authorDepartment: isAuthorDeleted ? '' : (d.author?.department?.name || ''),
    title: d.title,
    content: d.content,
    tag: d.primaryTag || 'General',
    status: d.status === 'CLOSED' ? 'SOLVED' : 'OPEN',
    images,
    upvotes: d.upvoteCount,
    hasUpvoted,
    upvotedBy,
    answersCount: answers.length,
    answerCount: answers.length,
    answers,
    aiHint: d.aiHint || '',
    aiAssistStatus: (d.aiAssistStatus || '').toLowerCase(),
    aiAssistError: d.aiAssistError || null,
    createdAt: new Date(d.createdAt).getTime(),
  };
}

router.post(
  '/',
  requireAuth,
  uploadDoubtImages.array('images', MAX_DOUBT_IMAGES),
  attachCompressedDoubtImages,
  [
    body('title').trim().isLength({ min: 3, max: 120 }).withMessage('Title must be between 3 and 120 characters'),
    body('content').trim().isLength({ min: 3, max: 1000 }).withMessage('Description must be between 3 and 1000 characters'),
    body('tag').trim().notEmpty().withMessage('Subject tag is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = formatValidationErrors(req);
      if (errors) return res.status(400).json(errors);

      const user = await resolveUser(req.user.clerkUserId);
      if (!user) return res.status(404).json({ success: false, error: 'User not found' });

      const trimmedTitle = req.body.title.trim();
      const trimmedContent = req.body.content.trim();
      const trimmedTag = req.body.tag.trim();

      const doubtRecord = await prisma.$transaction(async (tx) => {
        const doubt = await tx.doubt.create({
          data: {
            authorId: user.id,
            title: trimmedTitle,
            content: trimmedContent,
            primaryTag: trimmedTag,
            aiHint: null,
            aiAssistProvider: 'sarvam-ai',
            aiAssistModel: null,
            aiAssistStatus: 'PENDING',
            aiAssistGeneratedAt: null,
            aiAssistError: null,
          },
        });

        if (req.doubtImages?.length) {
          await tx.doubtImage.createMany({
            data: req.doubtImages.map((img) => ({
              doubtId: doubt.id,
              uploadedBy: user.id,
              objectKey: img.dataUri,
              mimeType: img.mimeType,
              fileName: img.fileName,
              width: img.width,
              height: img.height,
              sizeBytes: img.size,
              sortOrder: img.order,
            })),
          });
        }

        return tx.doubt.findUnique({
          where: { id: doubt.id },
          include: { author: { include: { college: true, department: true } }, images: true, answers: true, votes: true },
        });
      });

      const formatted = formatDoubt(doubtRecord, user.id);

      // Fire-and-forget Sarvam AI study hint generation
      processStudyHintInBackground({
        doubtId: doubtRecord.id,
        title: trimmedTitle,
        content: trimmedContent,
        tag: trimmedTag,
        authorId: user.id,
        clerkUserId: user.clerkUserId,
      });

      // Broadcast new doubt to active users
      prisma.user.findMany({
        where: { id: { not: user.id }, deletedAt: null },
        select: { id: true },
        take: 50,
      }).then((recipients) => {
        const payload = {
          type: 'global_forum_doubt',
          subType: 'new_doubt',
          notification: {
            title: 'New Doubt Posted',
            body: `${user.name} asked: "${formatted.title}"`,
          },
          data: {
            doubtId: formatted.id,
            authorUid: user.clerkUserId,
            authorName: user.name,
            title: formatted.title,
            route: `/forum?doubtId=${formatted.id}`,
          },
        };
        recipients.forEach((r) => {
          if (!r?.id) return;
          try {
            emitToUser(r.id, 'global_forum_doubt', payload);
          } catch (_err) {
            // Gracefully handle offline or uninitialized socket server
          }
        });
      }).catch(() => { });

      try {
        await evaluateAndPersistBadges(user.clerkUserId || user.id);
      } catch (_e) { }

      res.status(201).json({ success: true, data: formatted });
    } catch (err) {
      next(err);
    }
  },
);

router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const { tag, q, status, authorUid, onlyMine, sortBy } = req.query;
    const { limit, offset } = getPagination(req.query);

    const isOnlyMine = onlyMine === 'true' || onlyMine === true;
    if (isOnlyMine && !req.user?.clerkUserId) {
      return res.status(401).json({ success: false, error: 'Authentication required to view your doubts' });
    }

    const currentUser = req.user?.clerkUserId ? await resolveUser(req.user.clerkUserId) : null;

    if (isOnlyMine && !currentUser) {
      return res.json({
        success: true,
        count: 0,
        limit,
        offset,
        hasMore: false,
        data: [],
      });
    }

    const normalizedStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
    let statusFilter = { not: 'DELETED' };
    if (normalizedStatus === 'OPEN' || normalizedStatus === 'ACTIVE') {
      statusFilter = 'ACTIVE';
    } else if (normalizedStatus === 'SOLVED' || normalizedStatus === 'CLOSED') {
      statusFilter = 'CLOSED';
    }

    const andClauses = [];
    const trimmedQ = typeof q === 'string' ? q.trim() : '';
    if (trimmedQ) {
      andClauses.push({
        OR: [
          { title: { contains: trimmedQ, mode: 'insensitive' } },
          { content: { contains: trimmedQ, mode: 'insensitive' } },
        ],
      });
    }

    if (isOnlyMine && currentUser) {
      andClauses.push({ authorId: currentUser.id });
    } else if (typeof authorUid === 'string' && authorUid.trim()) {
      const trimmedAuthorUid = authorUid.trim();
      if (UUID_REGEX.test(trimmedAuthorUid)) {
        andClauses.push({
          OR: [
            { authorId: trimmedAuthorUid },
            { author: { clerkUserId: trimmedAuthorUid } },
          ],
        });
      } else {
        andClauses.push({ author: { clerkUserId: trimmedAuthorUid } });
      }
    }

    const trimmedTag = typeof tag === 'string' ? tag.trim() : '';
    const orderBy =
      sortBy === 'upvotes'
        ? [{ upvoteCount: 'desc' }, { createdAt: 'desc' }]
        : sortBy === 'answers'
          ? [{ answerCount: 'desc' }, { createdAt: 'desc' }]
          : { createdAt: 'desc' };

    const doubts = await prisma.doubt.findMany({
      where: {
        status: statusFilter,
        deletedAt: null,
        ...(trimmedTag && trimmedTag !== 'All Doubts' && trimmedTag !== 'My Doubts'
          ? { primaryTag: trimmedTag }
          : {}),
        ...(andClauses.length ? { AND: andClauses } : {}),
      },
      include: {
        author: { include: { college: true, department: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        answers: { where: { deletedAt: null }, include: { author: true } },
        votes: true,
      },
      orderBy,
      skip: offset,
      take: limit,
    });

    const formatted = doubts.map((d) => formatDoubt(d, currentUser?.id));

    res.json({
      success: true,
      count: formatted.length,
      limit,
      offset,
      hasMore: formatted.length === limit,
      data: formatted,
    });
  } catch (err) {
    next(err);
  }
});

// Mounted BEFORE /:id to prevent route collision (HIGH-29)
router.get('/trending', optionalAuth, async (_req, res, next) => {
  try {
    const trending = await prisma.doubt.groupBy({
      by: ['primaryTag'],
      where: {
        status: { not: 'DELETED' },
        deletedAt: null,
      },
      _count: {
        id: true,
      },
      orderBy: {
        _count: {
          id: 'desc',
        },
      },
      take: 10,
    });

    const data = trending.map((item) => ({
      tag: item.primaryTag,
      count: item._count.id,
    }));

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    const currentUser = req.user?.clerkUserId ? await resolveUser(req.user.clerkUserId) : null;

    const doubt = await prisma.doubt.findUnique({
      where: { id },
      include: {
        author: { include: { college: true, department: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        answers: {
          where: { deletedAt: null },
          include: { author: true },
          orderBy: { createdAt: 'asc' },
        },
        votes: true,
      },
    });

    if (!doubt || doubt.deletedAt) {
      return res.status(404).json({ success: false, error: 'Doubt not found' });
    }

    res.json({ success: true, data: formatDoubt(doubt, currentUser?.id) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/answer', requireAuth, [
  body('content').trim().isLength({ min: 5 }).withMessage('Answer must be at least 5 characters'),
], async (req, res, next) => {
  try {
    const errors = formatValidationErrors(req);
    if (errors) return res.status(400).json(errors);

    const { id } = req.params;
    const user = await resolveUser(req.user.clerkUserId);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const doubt = await prisma.doubt.findUnique({
      where: { id },
      include: { author: true },
    });

    if (!doubt || doubt.deletedAt) {
      return res.status(404).json({ success: false, error: 'Doubt not found' });
    }

    // Authors cannot answer their own doubts (HIGH-31)
    if (doubt.authorId === user.id || doubt.author?.clerkUserId === req.user.clerkUserId) {
      return res.status(403).json({ success: false, error: 'Authors cannot answer their own doubts' });
    }

    const answer = await prisma.$transaction(async (tx) => {
      const created = await tx.doubtAnswer.create({
        data: {
          doubtId: id,
          authorId: user.id,
          content: req.body.content.trim(),
        },
        include: { author: true },
      });

      await tx.doubt.update({
        where: { id },
        data: { answerCount: { increment: 1 } },
      });

      return created;
    });

    try {
      await awardForumAnswer(user.clerkUserId, id);
    } catch (_err) { }

    try {
      await evaluateAndPersistBadges(user.clerkUserId || user.id);
    } catch (_err) { }

    broadcastToGlobal(doubt.author.clerkUserId, {
      type: 'global_forum_doubt',
      subType: 'new_answer',
      notification: {
        title: 'New Answer to Your Doubt',
        body: `${user.name} answered: "${doubt.title}"`,
      },
      data: {
        doubtId: id,
        doubtTitle: doubt.title,
        title: doubt.title,
        authorName: user.name,
        authorUid: user.clerkUserId,
        route: `/forum?doubtId=${id}`,
      },
      timestamp: Date.now(),
    });

    res.status(201).json({
      success: true,
      data: {
        answerId: answer.id,
        id: answer.id,
        authorUid: user.clerkUserId,
        authorName: user.name,
        authorPhoto: user.photoUrl || '',
        authorAvatar: user.photoUrl || '',
        content: answer.content,
        createdAt: new Date(answer.createdAt).getTime(),
        isAccepted: false,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Atomic upvote toggle supporting both POST and PATCH (HIGH-30)
const handleUpvote = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await resolveUser(req.user.clerkUserId);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const doubt = await prisma.doubt.findUnique({
      where: { id },
      select: { id: true, upvoteCount: true, deletedAt: true },
    });

    if (!doubt || doubt.deletedAt) {
      return res.status(404).json({ success: false, error: 'Doubt not found' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existingVote = await tx.doubtVote.findUnique({
        where: { doubtId_userId: { doubtId: id, userId: user.id } },
      });

      if (existingVote) {
        await tx.doubtVote.delete({
          where: { doubtId_userId: { doubtId: id, userId: user.id } },
        });
        const updated = await tx.doubt.update({
          where: { id },
          data: { upvoteCount: { decrement: 1 } },
          select: { upvoteCount: true },
        });
        return { hasUpvoted: false, upvotes: Math.max(0, updated.upvoteCount) };
      } else {
        await tx.doubtVote.create({
          data: { doubtId: id, userId: user.id },
        });
        const updated = await tx.doubt.update({
          where: { id },
          data: { upvoteCount: { increment: 1 } },
          select: { upvoteCount: true },
        });
        return { hasUpvoted: true, upvotes: updated.upvoteCount };
      }
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

router.post('/:id/upvote', requireAuth, handleUpvote);
router.patch('/:id/upvote', requireAuth, handleUpvote);

// Answer acceptance endpoint (HIGH-31)
const handleAcceptAnswer = async (req, res, next) => {
  try {
    const { id } = req.params;
    const answerId = req.params.answerId || req.body?.answerId || req.query?.answerId;
    if (!answerId) {
      return res.status(400).json({ success: false, error: 'Answer ID is required' });
    }

    const user = await resolveUser(req.user.clerkUserId);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const doubt = await prisma.doubt.findUnique({
      where: { id },
      include: { author: true },
    });

    if (!doubt || doubt.deletedAt) {
      return res.status(404).json({ success: false, error: 'Doubt not found' });
    }

    if (doubt.author.clerkUserId !== req.user.clerkUserId && doubt.authorId !== user.id) {
      return res.status(403).json({ success: false, error: 'Only the author can accept an answer' });
    }

    const answer = await prisma.doubtAnswer.findFirst({
      where: { id: answerId, doubtId: id, deletedAt: null },
      include: { author: true },
    });

    if (!answer) {
      return res.status(404).json({ success: false, error: 'Answer not found' });
    }

    if (answer.authorId === user.id || answer.author?.clerkUserId === req.user.clerkUserId) {
      return res.status(403).json({ success: false, error: 'Authors cannot accept their own answer' });
    }

    const txResult = await prisma.$transaction(async (tx) => {
      const currentDoubt = await tx.doubt.findUnique({
        where: { id },
        select: { id: true, status: true, deletedAt: true },
      });

      if (!currentDoubt || currentDoubt.deletedAt) {
        return { errorStatus: 404, error: 'Doubt not found' };
      }

      if (currentDoubt.status === 'CLOSED') {
        return { errorStatus: 409, error: 'Doubt is already closed with an accepted answer' };
      }

      const existingAccepted = await tx.doubtAnswer.findFirst({
        where: { doubtId: id, isAccepted: true, deletedAt: null },
        select: { id: true },
      });

      if (existingAccepted) {
        return { errorStatus: 409, error: 'An accepted answer already exists for this doubt' };
      }

      const closedUpdate = await tx.doubt.updateMany({
        where: { id, status: { not: 'CLOSED' }, deletedAt: null },
        data: { status: 'CLOSED' },
      });

      if (!closedUpdate || closedUpdate.count === 0) {
        return { errorStatus: 409, error: 'Doubt is already closed with an accepted answer' };
      }

      await tx.doubtAnswer.update({
        where: { id: answerId },
        data: { isAccepted: true },
      });

      return { ok: true };
    });

    if (txResult?.errorStatus) {
      return res.status(txResult.errorStatus).json({ success: false, error: txResult.error });
    }

    // Award forum tokens to the answer author
    try {
      if (answer.author?.clerkUserId) {
        await awardForumAnswer(answer.author.clerkUserId, id, `forum_${id}_${answerId}`);
      }
    } catch (_err) { }

    try {
      const answerAuthorId = answer.author?.clerkUserId || answer.authorId;
      if (answerAuthorId) {
        await evaluateAndPersistBadges(answerAuthorId);
      }
    } catch (_err) { }

    if (answer.author?.clerkUserId) {
      broadcastToGlobal(answer.author.clerkUserId, {
        type: 'global_forum_doubt',
        subType: 'answer_accepted',
        notification: {
          title: 'Solution Accepted! 🌟',
          body: 'Your answer was marked as the accepted solution (+10 Tokens)!',
        },
        data: {
          doubtId: id,
          answerId,
          doubtTitle: doubt.title,
          tokenReward: 10,
          authorUid: doubt.author?.clerkUserId || req.user.clerkUserId,
          route: `/forum?doubtId=${id}`,
        },
        timestamp: Date.now(),
      });
    }

    res.json({
      success: true,
      message: 'Answer accepted successfully',
      data: { answerId, isAccepted: true },
    });
  } catch (err) {
    next(err);
  }
};

router.patch('/:id/answer/:answerId/accept', requireAuth, handleAcceptAnswer);
router.post('/:id/answer/:answerId/accept', requireAuth, handleAcceptAnswer);
router.post('/:id/accept-answer', requireAuth, handleAcceptAnswer);

router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await resolveUser(req.user.clerkUserId);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const doubt = await prisma.doubt.findUnique({
      where: { id },
      include: { author: true },
    });

    if (!doubt || doubt.deletedAt) {
      return res.status(404).json({ success: false, error: 'Doubt not found' });
    }

    if (doubt.authorId !== user.id && doubt.author?.clerkUserId !== req.user.clerkUserId) {
      return res.status(403).json({ success: false, error: 'Unauthorized to delete this doubt' });
    }

    await prisma.doubt.update({
      where: { id },
      data: { status: 'DELETED', deletedAt: new Date() },
    });

    res.json({ success: true, message: 'Doubt deleted successfully' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
