import { NextFunction, Response, Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import {
  AuthenticatedRequest,
  requireAuth,
  requireVerifiedDoctor,
} from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';
import { recordAuditLog } from '../../services/auditService';
import { assertAuthorizedPatient, resolveDoctorClinicContext } from './clinicalAccess';

export const followUpRouter = Router();

followUpRouter.use(requireAuth, requireVerifiedDoctor);

const createFollowUpSchema = z
  .object({
    patientProfileId: z.string().uuid('Valid patient ID is required'),
    consultationId: z.string().uuid().nullable().optional(),
    dueDate: z.string().datetime('Valid ISO due date is required'),
    instructions: z.string().trim().min(2, 'Follow-up instructions are required').max(3000),
  })
  .strict();

const updateFollowUpSchema = z
  .object({
    dueDate: z.string().datetime().optional(),
    instructions: z.string().trim().min(2).max(3000).optional(),
    status: z.enum(['PENDING', 'COMPLETED', 'CANCELLED']).optional(),
  })
  .strict();

const listFollowUpsQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'OVERDUE', 'COMPLETED', 'CANCELLED']).default('ALL'),
  patientId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

// GET /api/follow-ups
followUpRouter.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const { status, patientId, page, limit } = listFollowUpsQuerySchema.parse(req.query);

    if (patientId) {
      await assertAuthorizedPatient(patientId, ctx);
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const where: Prisma.FollowUpWhereInput = {
      clinicId: ctx.clinicId,
      doctorProfileId: ctx.doctorProfileId,
      ...(patientId ? { patientProfileId: patientId } : {}),
      ...(status === 'OVERDUE'
        ? { status: 'PENDING', dueDate: { lt: startOfToday } }
        : status !== 'ALL'
          ? { status }
          : {}),
    };

    const [total, items] = await prisma.$transaction([
      prisma.followUp.count({ where }),
      prisma.followUp.findMany({
        where,
        orderBy: [{ dueDate: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          patientProfile: { select: { id: true, fullName: true, contactNumber: true } },
          consultation: { select: { id: true, chiefComplaints: true } },
        },
      }),
    ]);

    res.json({
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/follow-ups
followUpRouter.post('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const parsed = createFollowUpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const data = parsed.data;
    await assertAuthorizedPatient(data.patientProfileId, ctx);

    if (data.consultationId) {
      const consult = await prisma.consultation.findFirst({
        where: {
          id: data.consultationId,
          patientProfileId: data.patientProfileId,
          clinicId: ctx.clinicId,
        },
        select: { id: true },
      });
      if (!consult) {
        throw new AppError(404, 'CONSULTATION_NOT_FOUND', 'Linked consultation was not found');
      }
    }

    const dueDate = new Date(data.dueDate);
    if (Number.isNaN(dueDate.getTime())) {
      throw new AppError(400, 'INVALID_DUE_DATE', 'Valid follow-up due date is required');
    }

    const followUp = await prisma.$transaction(async (tx) => {
      const created = await tx.followUp.create({
        data: {
          patientProfileId: data.patientProfileId,
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          consultationId: data.consultationId ?? null,
          dueDate,
          instructions: data.instructions,
          status: 'PENDING',
        },
        include: {
          patientProfile: { select: { id: true, fullName: true } },
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: 'FOLLOW_UP_CREATED',
          resourceType: 'FollowUp',
          resourceId: created.id,
          metadata: { patientProfileId: data.patientProfileId },
          ipAddress: req.ip ?? null,
        },
        tx
      );
      return created;
    });

    res.status(201).json({ message: 'Follow-up scheduled', followUp });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/follow-ups/:id
followUpRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const followUpId = z.string().uuid('Invalid follow-up ID').parse(req.params.id);

    const existing = await prisma.followUp.findFirst({
      where: {
        id: followUpId,
        clinicId: ctx.clinicId,
        doctorProfileId: ctx.doctorProfileId,
      },
    });
    if (!existing) {
      throw new AppError(404, 'FOLLOW_UP_NOT_FOUND', 'Follow-up record not found');
    }
    await assertAuthorizedPatient(existing.patientProfileId, ctx);

    const parsed = updateFollowUpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const input = parsed.data;
    const nextStatus = input.status ?? existing.status;

    const updated = await prisma.followUp.update({
      where: { id: existing.id },
      data: {
        ...(input.dueDate !== undefined ? { dueDate: new Date(input.dueDate) } : {}),
        ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
        ...(input.status !== undefined
          ? {
              status: nextStatus,
              completedAt: nextStatus === 'COMPLETED' ? new Date() : null,
            }
          : {}),
      },
      include: {
        patientProfile: { select: { id: true, fullName: true } },
      },
    });

    await recordAuditLog({
      actorUserId: ctx.userId,
      action: `FOLLOW_UP_UPDATED_${nextStatus}`,
      resourceType: 'FollowUp',
      resourceId: existing.id,
      metadata: { patientProfileId: existing.patientProfileId },
      ipAddress: req.ip ?? null,
    });

    res.json({ message: 'Follow-up updated', followUp: updated });
  } catch (err) {
    next(err);
  }
});
