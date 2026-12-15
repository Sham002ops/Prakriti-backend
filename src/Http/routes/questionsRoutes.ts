import { Router, Request, Response, NextFunction } from 'express';
import { Dosha, QuestionCategory } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { requireAdmin, requireAuth } from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';

export const questionsRouter = Router();

const categoryEnum = z.enum(['DARSHAN', 'PRASHNA_FUNCTIONAL', 'PRASHNA_PSYCHOLOGICAL']);
const doshaEnum = z.enum(['VATA', 'PITTA', 'KAPHA']);

const optionInputSchema = z.object({
  optionText: z.string().trim().min(1).max(500),
  dosha: doshaEnum,
  weight: z.number().int().min(1).max(10).default(1),
  displayOrder: z.number().int().min(1),
  isPlaceholder: z.boolean().default(false),
});

const createQuestionSchema = z.object({
  id: z.number().int().min(1),
  section: categoryEnum,
  parameter: z.string().trim().min(1).max(120),
  questionText: z.string().trim().min(1).max(1000),
  displayOrder: z.number().int().min(1),
  active: z.boolean().default(true),
  clinicalReviewNote: z.string().trim().max(1000).optional(),
  options: z.array(optionInputSchema).min(1).max(10),
});

const updateQuestionSchema = z.object({
  section: categoryEnum.optional(),
  parameter: z.string().trim().min(1).max(120).optional(),
  questionText: z.string().trim().min(1).max(1000).optional(),
  displayOrder: z.number().int().min(1).optional(),
  active: z.boolean().optional(),
  clinicalReviewNote: z.string().trim().max(1000).nullable().optional(),
});

function normalizeCategoryFilter(raw: unknown): QuestionCategory | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const normalized = raw.trim().toUpperCase().replace(/-/g, '_');
  const parsed = categoryEnum.safeParse(normalized);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CATEGORY', 'Invalid question category filter');
  }
  return parsed.data;
}

// GET /api/questions -> list active questions (optional category filter)
questionsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const category = normalizeCategoryFilter(req.query.category);
    const items = await prisma.question.findMany({
      where: {
        active: true,
        ...(category ? { section: category } : {}),
      },
      include: {
        options: {
          orderBy: { displayOrder: 'asc' },
        },
      },
      orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
    });

    res.json({ items });
  } catch (err) {
    next(err);
  }
});

// GET /api/questions/:id -> fetch by numeric question id
questionsRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new AppError(400, 'INVALID_ID', 'Question id must be a positive integer');
    }

    const item = await prisma.question.findUnique({
      where: { id },
      include: {
        options: {
          orderBy: { displayOrder: 'asc' },
        },
      },
    });

    if (!item) {
      throw new AppError(404, 'NOT_FOUND', 'Question not found');
    }

    res.json({ item });
  } catch (err) {
    next(err);
  }
});

// POST /api/questions -> create question (Admin only)
questionsRouter.post(
  '/',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createQuestionSchema.parse(req.body);

      const created = await prisma.question.create({
        data: {
          id: parsed.id,
          section: parsed.section,
          parameter: parsed.parameter,
          questionText: parsed.questionText,
          displayOrder: parsed.displayOrder,
          active: parsed.active,
          clinicalReviewNote: parsed.clinicalReviewNote ?? null,
          options: {
            create: parsed.options.map((opt) => ({
              optionText: opt.optionText,
              dosha: opt.dosha as Dosha,
              weight: opt.weight,
              displayOrder: opt.displayOrder,
              isPlaceholder: opt.isPlaceholder,
            })),
          },
        },
        include: { options: { orderBy: { displayOrder: 'asc' } } },
      });

      res.status(201).json({ item: created });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /api/questions/:id -> update question metadata (Admin only)
questionsRouter.put(
  '/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) {
        throw new AppError(400, 'INVALID_ID', 'Question id must be a positive integer');
      }
      const parsed = updateQuestionSchema.parse(req.body);

      const updated = await prisma.question.update({
        where: { id },
        data: parsed,
        include: { options: { orderBy: { displayOrder: 'asc' } } },
      });

      res.json({ item: updated });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/questions/:id -> soft delete (active=false, Admin only)
questionsRouter.delete(
  '/:id',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) {
        throw new AppError(400, 'INVALID_ID', 'Question id must be a positive integer');
      }

      const updated = await prisma.question.update({
        where: { id },
        data: { active: false },
      });

      res.json({ item: updated });
    } catch (err) {
      next(err);
    }
  }
);
