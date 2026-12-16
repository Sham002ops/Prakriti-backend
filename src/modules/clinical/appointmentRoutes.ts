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

export const appointmentRouter = Router();

appointmentRouter.use(requireAuth, requireVerifiedDoctor);

const createAppointmentSchema = z
  .object({
    patientProfileId: z.string().uuid('Valid patient ID is required'),
    scheduledAt: z.string().datetime('Valid ISO date/time is required'),
    durationMinutes: z.coerce.number().int().min(5).max(240).default(30),
    reason: z.string().trim().min(2, 'Appointment reason is required').max(255),
    notes: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().max(2000).nullable().optional()
    ),
  })
  .strict();

const updateAppointmentSchema = z
  .object({
    scheduledAt: z.string().datetime().optional(),
    durationMinutes: z.coerce.number().int().min(5).max(240).optional(),
    reason: z.string().trim().min(2).max(255).optional(),
    notes: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().max(2000).nullable().optional()
    ),
    status: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
  })
  .strict();

const listAppointmentsQuerySchema = z.object({
  scope: z.enum(['upcoming', 'today', 'past', 'all']).default('upcoming'),
  status: z.enum(['ALL', 'SCHEDULED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).default('ALL'),
  patientId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

async function assertNoAppointmentConflict(params: {
  doctorProfileId: string;
  clinicId: string;
  start: Date;
  durationMinutes: number;
  excludeAppointmentId?: string;
}) {
  const end = new Date(params.start.getTime() + params.durationMinutes * 60_000);
  const windowStart = new Date(params.start.getTime() - 240 * 60_000);

  const candidates = await prisma.appointment.findMany({
    where: {
      doctorProfileId: params.doctorProfileId,
      clinicId: params.clinicId,
      status: 'SCHEDULED',
      ...(params.excludeAppointmentId ? { NOT: { id: params.excludeAppointmentId } } : {}),
      scheduledAt: {
        gte: windowStart,
        lt: end,
      },
    },
    select: { id: true, scheduledAt: true, durationMinutes: true },
  });

  const conflict = candidates.find((c) => {
    const cStart = c.scheduledAt.getTime();
    const cEnd = cStart + c.durationMinutes * 60_000;
    return cStart < end.getTime() && cEnd > params.start.getTime();
  });

  if (conflict) {
    throw new AppError(
      409,
      'APPOINTMENT_CONFLICT',
      'This time slot overlaps with another scheduled appointment'
    );
  }
}

// GET /api/appointments
appointmentRouter.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const { scope, status, patientId, page, limit } = listAppointmentsQuerySchema.parse(req.query);

    if (patientId) {
      await assertAuthorizedPatient(patientId, ctx);
    }

    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date(startOfToday);
    endOfToday.setDate(endOfToday.getDate() + 1);

    const where: Prisma.AppointmentWhereInput = {
      clinicId: ctx.clinicId,
      doctorProfileId: ctx.doctorProfileId,
      ...(patientId ? { patientProfileId: patientId } : {}),
      ...(status !== 'ALL' ? { status } : {}),
      ...(scope === 'upcoming'
        ? { scheduledAt: { gte: startOfToday } }
        : scope === 'today'
          ? { scheduledAt: { gte: startOfToday, lt: endOfToday } }
          : scope === 'past'
            ? { scheduledAt: { lt: startOfToday } }
            : {}),
    };

    const [total, items] = await prisma.$transaction([
      prisma.appointment.count({ where }),
      prisma.appointment.findMany({
        where,
        orderBy: [{ scheduledAt: scope === 'past' ? 'desc' : 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          patientProfile: { select: { id: true, fullName: true, contactNumber: true } },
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

// POST /api/appointments
appointmentRouter.post('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const parsed = createAppointmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const data = parsed.data;
    await assertAuthorizedPatient(data.patientProfileId, ctx);

    const scheduledAt = new Date(data.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() < Date.now() - 5 * 60_000) {
      throw new AppError(400, 'INVALID_APPOINTMENT_DATE', 'Appointment time cannot be in the past');
    }

    await assertNoAppointmentConflict({
      doctorProfileId: ctx.doctorProfileId,
      clinicId: ctx.clinicId,
      start: scheduledAt,
      durationMinutes: data.durationMinutes,
    });

    const appointment = await prisma.$transaction(async (tx) => {
      const created = await tx.appointment.create({
        data: {
          patientProfileId: data.patientProfileId,
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          scheduledAt,
          durationMinutes: data.durationMinutes,
          reason: data.reason,
          notes: data.notes ?? null,
          status: 'SCHEDULED',
        },
        include: {
          patientProfile: { select: { id: true, fullName: true } },
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: 'APPOINTMENT_CREATED',
          resourceType: 'Appointment',
          resourceId: created.id,
          metadata: { patientProfileId: data.patientProfileId, scheduledAt: scheduledAt.toISOString() },
          ipAddress: req.ip ?? null,
        },
        tx
      );
      return created;
    });

    res.status(201).json({ message: 'Appointment scheduled', appointment });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/appointments/:id -> Reschedule or update status
appointmentRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const appointmentId = z.string().uuid('Invalid appointment ID').parse(req.params.id);

    const existing = await prisma.appointment.findFirst({
      where: {
        id: appointmentId,
        clinicId: ctx.clinicId,
        doctorProfileId: ctx.doctorProfileId,
      },
    });
    if (!existing) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }
    await assertAuthorizedPatient(existing.patientProfileId, ctx);

    const parsed = updateAppointmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const input = parsed.data;
    const nextStart = input.scheduledAt ? new Date(input.scheduledAt) : existing.scheduledAt;
    const nextDuration = input.durationMinutes ?? existing.durationMinutes;
    const nextStatus = input.status ?? existing.status;

    if (input.scheduledAt || input.durationMinutes !== undefined) {
      if (existing.status !== 'SCHEDULED' && input.status !== 'SCHEDULED') {
        throw new AppError(
          400,
          'INVALID_APPOINTMENT_STATE',
          'Only scheduled appointments can be rescheduled'
        );
      }
      if (Number.isNaN(nextStart.getTime()) || nextStart.getTime() < Date.now() - 5 * 60_000) {
        throw new AppError(400, 'INVALID_APPOINTMENT_DATE', 'Rescheduled time cannot be in the past');
      }
      if (nextStatus === 'SCHEDULED') {
        await assertNoAppointmentConflict({
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          start: nextStart,
          durationMinutes: nextDuration,
          excludeAppointmentId: existing.id,
        });
      }
    }

    const updated = await prisma.appointment.update({
      where: { id: existing.id },
      data: {
        ...(input.scheduledAt !== undefined ? { scheduledAt: nextStart } : {}),
        ...(input.durationMinutes !== undefined ? { durationMinutes: nextDuration } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.status !== undefined ? { status: nextStatus } : {}),
      },
      include: {
        patientProfile: { select: { id: true, fullName: true } },
      },
    });

    await recordAuditLog({
      actorUserId: ctx.userId,
      action: `APPOINTMENT_UPDATED_${nextStatus}`,
      resourceType: 'Appointment',
      resourceId: existing.id,
      metadata: { patientProfileId: existing.patientProfileId },
      ipAddress: req.ip ?? null,
    });

    res.json({ message: 'Appointment updated', appointment: updated });
  } catch (err) {
    next(err);
  }
});
