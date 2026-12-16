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

export const consultationRouter = Router();

consultationRouter.use(requireAuth, requireVerifiedDoctor);

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable().optional()
  );

const createConsultationSchema = z
  .object({
    patientProfileId: z.string().uuid('Valid patient ID is required'),
    consultationDate: z.string().datetime().optional(),
    chiefComplaints: z.string().trim().min(2, 'Chief complaints are required').max(4000),
    relevantHistory: optionalText(4000),
    practitionerObservations: optionalText(4000),
    clinicalNotes: optionalText(4000),
    recommendations: optionalText(4000),
    followUpDate: z.preprocess(
      (v) => (v === '' ? null : v),
      z.string().datetime().nullable().optional()
    ),
    status: z.enum(['DRAFT', 'COMPLETED']).default('DRAFT'),
  })
  .strict();

const updateConsultationSchema = z
  .object({
    consultationDate: z.string().datetime().optional(),
    chiefComplaints: z.string().trim().min(2).max(4000).optional(),
    relevantHistory: optionalText(4000),
    practitionerObservations: optionalText(4000),
    clinicalNotes: optionalText(4000),
    recommendations: optionalText(4000),
    followUpDate: z.preprocess(
      (v) => (v === '' ? null : v),
      z.string().datetime().nullable().optional()
    ),
    status: z.enum(['DRAFT', 'COMPLETED']).optional(),
  })
  .strict();

const listConsultationsQuerySchema = z.object({
  patientId: z.string().uuid().optional(),
  status: z.enum(['ALL', 'DRAFT', 'COMPLETED']).default('ALL'),
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// GET /api/consultations
consultationRouter.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const { patientId, status, search, page, limit } = listConsultationsQuerySchema.parse(req.query);

    if (patientId) {
      await assertAuthorizedPatient(patientId, ctx);
    }

    const where: Prisma.ConsultationWhereInput = {
      clinicId: ctx.clinicId,
      doctorProfileId: ctx.doctorProfileId,
      patientProfile: {
        relationships: {
          some: { doctorProfileId: ctx.doctorProfileId, clinicId: ctx.clinicId, status: 'ACTIVE' },
        },
      },
      ...(patientId ? { patientProfileId: patientId } : {}),
      ...(status !== 'ALL' ? { status } : {}),
      ...(search
        ? {
            OR: [
              { chiefComplaints: { contains: search, mode: 'insensitive' } },
              { patientProfile: { fullName: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [total, items] = await prisma.$transaction([
      prisma.consultation.count({ where }),
      prisma.consultation.findMany({
        where,
        orderBy: [{ consultationDate: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          patientProfile: { select: { id: true, fullName: true, archivedAt: true } },
        },
      }),
    ]);

    res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/consultations
consultationRouter.post('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const parsed = createConsultationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const data = parsed.data;
    await assertAuthorizedPatient(data.patientProfileId, ctx);

    const consultation = await prisma.$transaction(async (tx) => {
      const created = await tx.consultation.create({
        data: {
          patientProfileId: data.patientProfileId,
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          consultationDate: data.consultationDate ? new Date(data.consultationDate) : new Date(),
          chiefComplaints: data.chiefComplaints,
          relevantHistory: data.relevantHistory ?? null,
          practitionerObservations: data.practitionerObservations ?? null,
          clinicalNotes: data.clinicalNotes ?? null,
          recommendations: data.recommendations ?? null,
          followUpDate: data.followUpDate ? new Date(data.followUpDate) : null,
          status: data.status,
          completedAt: data.status === 'COMPLETED' ? new Date() : null,
        },
        include: {
          patientProfile: { select: { id: true, fullName: true } },
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: `CONSULTATION_CREATED_${data.status}`,
          resourceType: 'Consultation',
          resourceId: created.id,
          metadata: { patientProfileId: data.patientProfileId },
          ipAddress: req.ip ?? null,
        },
        tx
      );
      return created;
    });

    res.status(201).json({ message: 'Consultation recorded', consultation });
  } catch (err) {
    next(err);
  }
});

// GET /api/consultations/:id
consultationRouter.get('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const consultationId = z.string().uuid('Invalid consultation ID').parse(req.params.id);

    const consultation = await prisma.consultation.findFirst({
      where: {
        id: consultationId,
        clinicId: ctx.clinicId,
        doctorProfileId: ctx.doctorProfileId,
      },
      include: {
        patientProfile: {
          select: { id: true, fullName: true, age: true, gender: true, contactNumber: true },
        },
        doctorProfile: { select: { id: true, fullName: true, qualification: true } },
        notes: {
          orderBy: { createdAt: 'desc' },
          include: { authorDoctor: { select: { id: true, fullName: true } } },
        },
        followUps: { orderBy: { dueDate: 'asc' } },
      },
    });

    if (!consultation) {
      throw new AppError(404, 'CONSULTATION_NOT_FOUND', 'Consultation record not found');
    }

    await assertAuthorizedPatient(consultation.patientProfileId, ctx);
    res.json({ consultation });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/consultations/:id
consultationRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const consultationId = z.string().uuid('Invalid consultation ID').parse(req.params.id);

    const existing = await prisma.consultation.findFirst({
      where: {
        id: consultationId,
        clinicId: ctx.clinicId,
        doctorProfileId: ctx.doctorProfileId,
      },
    });
    if (!existing) {
      throw new AppError(404, 'CONSULTATION_NOT_FOUND', 'Consultation record not found');
    }
    await assertAuthorizedPatient(existing.patientProfileId, ctx);

    const parsed = updateConsultationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const input = parsed.data;
    const nextStatus = input.status ?? existing.status;

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.consultation.update({
        where: { id: existing.id },
        data: {
          ...(input.consultationDate !== undefined
            ? { consultationDate: new Date(input.consultationDate) }
            : {}),
          ...(input.chiefComplaints !== undefined ? { chiefComplaints: input.chiefComplaints } : {}),
          ...(input.relevantHistory !== undefined ? { relevantHistory: input.relevantHistory } : {}),
          ...(input.practitionerObservations !== undefined
            ? { practitionerObservations: input.practitionerObservations }
            : {}),
          ...(input.clinicalNotes !== undefined ? { clinicalNotes: input.clinicalNotes } : {}),
          ...(input.recommendations !== undefined ? { recommendations: input.recommendations } : {}),
          ...(input.followUpDate !== undefined
            ? { followUpDate: input.followUpDate ? new Date(input.followUpDate) : null }
            : {}),
          ...(input.status !== undefined
            ? {
                status: nextStatus,
                completedAt:
                  nextStatus === 'COMPLETED' ? existing.completedAt ?? new Date() : null,
              }
            : {}),
        },
        include: {
          patientProfile: { select: { id: true, fullName: true } },
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: `CONSULTATION_UPDATED_${nextStatus}`,
          resourceType: 'Consultation',
          resourceId: existing.id,
          metadata: { patientProfileId: existing.patientProfileId },
          ipAddress: req.ip ?? null,
        },
        tx
      );
      return next;
    });

    res.json({ message: 'Consultation updated', consultation: updated });
  } catch (err) {
    next(err);
  }
});
