import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { AuthenticatedRequest, requireAuth } from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';

export const chatRouter = Router();

chatRouter.use(requireAuth);

const uuidSchema = z.string().uuid('Invalid conversation ID format');

// GET /api/conversations -> list authenticated user's conversations
chatRouter.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.auth!.userId;
    const conversations = await prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: 30,
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            role: true,
            content: true,
            status: true,
            createdAt: true,
          },
        },
      },
    });

    res.json({ conversations });
  } catch (err) {
    next(err);
  }
});

// GET /api/conversations/:id/messages -> fetch messages scoped to owner
chatRouter.get(
  '/:id/messages',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const conversationId = uuidSchema.parse(req.params.id);
      const userId = req.auth!.userId;

      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, userId },
        select: { id: true, title: true, createdAt: true, updatedAt: true },
      });

      if (!conversation) {
        throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
      }

      const messages = await prisma.message.findMany({
        where: { conversationId: conversation.id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          role: true,
          content: true,
          status: true,
          citations: true,
          createdAt: true,
        },
      });

      res.json({ conversation, messages });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/conversations/:id -> delete owner's conversation
chatRouter.delete(
  '/:id',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const conversationId = uuidSchema.parse(req.params.id);
      const userId = req.auth!.userId;

      const deleted = await prisma.conversation.deleteMany({
        where: { id: conversationId, userId },
      });

      if (deleted.count === 0) {
        throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
      }

      res.json({ deleted: true, conversationId });
    } catch (err) {
      next(err);
    }
  }
);
