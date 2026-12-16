import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { AuthenticatedRequest, requireAdmin, requireAuth } from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';
import { geminiService } from '../../services/geminiService';
import { ragService } from '../../services/ragService';
import { vectorService } from '../../services/vectorService';

export const ragRouter = Router();

const searchSubjectQuerySchema = z.object({
  topic: z.string().trim().min(1).max(120),
});

const semanticSearchQuerySchema = z.object({
  query: z.string().trim().min(2).max(500),
  subject: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

const askDoubtQuerySchema = z.object({
  query: z.string().trim().min(2).max(1000),
  subject: z.string().trim().max(120).optional(),
});

const approvalBodySchema = z.object({
  approvedForRag: z.boolean(),
});

// GET /api/rag/search?topic=... (Authenticated)
ragRouter.get(
  '/search',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { topic } = searchSubjectQuerySchema.parse(req.query);
      const chunks = await vectorService.searchBySubject(topic, 10, true);
      res.json({ chunks });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/rag/semantic-search?query=... (Authenticated)
ragRouter.get(
  '/semantic-search',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { query, subject, limit } = semanticSearchQuerySchema.parse(req.query);
      const [queryEmbedding] = await geminiService.embedTexts([query], 'RETRIEVAL_QUERY');
      const chunks = await vectorService.similaritySearch(queryEmbedding, {
        limit: limit ?? 10,
        minSimilarity: 0.35,
        subject,
        approvedOnly: true,
      });
      res.json({ chunks });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/rag/ask-doubt?query=... (Authenticated)
ragRouter.get(
  '/ask-doubt',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { query, subject } = askDoubtQuerySchema.parse(req.query);
      const result = await ragService.answerDoubt(query, subject);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/rag/documents (Admin only)
ragRouter.get(
  '/documents',
  requireAuth,
  requireAdmin,
  async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const documents = await prisma.document.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          source: true,
          subject: true,
          originalFilename: true,
          status: true,
          approvedForRag: true,
          createdAt: true,
          _count: { select: { chunks: true } },
        },
      });
      res.json({ documents });
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/rag/documents/:id/approval (Admin only)
ragRouter.patch(
  '/documents/:id/approval',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const { approvedForRag } = approvalBodySchema.parse(req.body);

      const existing = await prisma.document.findUnique({ where: { id } });
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Document not found');
      }

      const updated = await prisma.document.update({
        where: { id },
        data: { approvedForRag },
        select: {
          id: true,
          title: true,
          subject: true,
          approvedForRag: true,
          status: true,
        },
      });

      res.json({ document: updated });
    } catch (err) {
      next(err);
    }
  }
);
