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

export const patientRouter = Router();

patientRouter.use(requireAuth, requireVerifiedDoctor);

const optionalShort = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable().optional()
  );

const patientBaseSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Patient full name is required').max(120),
    dateOfBirth: z.preprocess(
      (v) => (v === '' || v === undefined ? null : v),
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD')
        .nullable()
        .optional()
    ),
    age: z.preprocess(
      (v) => (v === '' || v === undefined || v === null ? null : Number(v)),
      z.number().int().min(0, 'Age must be >= 0').max(120, 'Age must be <= 120').nullable().optional()
    ),
    gender: optionalShort(40),
    contactNumber: optionalShort(30),
    email: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().toLowerCase().email('Invalid patient email').max(255).nullable().optional()
    ),
    occupation: optionalShort(120),
    generalNotes: optionalShort(4000),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.dateOfBirth) {
      const parsed = new Date(`${val.dateOfBirth}T00:00:00.000Z`);
      if (Number.isNaN(parsed.getTime()) || parsed > new Date()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dateOfBirth'],
          message: 'Date of birth cannot be in the future',
        });
      }
    }
  });

const patientUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    dateOfBirth: z.preprocess(
      (v) => (v === '' ? null : v),
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD')
        .nullable()
        .optional()
    ),
    age: z.preprocess(
      (v) => (v === '' ? null : v === undefined || v === null ? v : Number(v)),
      z.number().int().min(0).max(120).nullable().optional()
    ),
    gender: optionalShort(40),
    contactNumber: optionalShort(30),
    email: z.preprocess(
      (v) => (v === '' ? null : v),
      z.string().trim().toLowerCase().email('Invalid patient email').max(255).nullable().optional()
    ),
    occupation: optionalShort(120),
    generalNotes: optionalShort(4000),
  })
  .strict();

const listPatientsQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const noteCreateSchema = z
  .object({
    noteType: z.enum(['GENERAL', 'VIKRITI', 'EXAMINATION']).default('GENERAL'),
    content: z.string().trim().min(2, 'Note content is required').max(4000),
    consultationId: z.string().uuid().nullable().optional(),
  })
  .strict();

const consentLinkSchema = z
  .object({
    granted: z.boolean(),
    username: z.string().trim().min(3).max(30).optional(),
    consentConfirmed: z.boolean().default(false),
    notes: optionalShort(1000),
  })
  .strict();

function deriveAgeFromDob(dobString: string | null | undefined, explicitAge: number | null | undefined): number | null {
  if (explicitAge !== undefined && explicitAge !== null) return explicitAge;
  if (!dobString) return null;
  const dob = new Date(`${dobString}T00:00:00.000Z`);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) {
    years -= 1;
  }
  return Math.max(0, Math.min(120, years));
}

// GET /api/patients
patientRouter.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const { search, status, page, limit } = listPatientsQuerySchema.parse(req.query);

    const where: Prisma.PatientProfileWhereInput = {
      clinicId: ctx.clinicId,
      relationships: {
        some: {
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          status: 'ACTIVE',
        },
      },
      ...(status === 'active'
        ? { archivedAt: null }
        : status === 'archived'
          ? { archivedAt: { not: null } }
          : {}),
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { contactNumber: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, items] = await prisma.$transaction([
      prisma.patientProfile.count({ where }),
      prisma.patientProfile.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          _count: {
            select: {
              consultations: true,
              appointments: true,
              followUps: true,
            },
          },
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

// POST /api/patients
patientRouter.post('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const parsed = patientBaseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const data = parsed.data;
    const computedAge = deriveAgeFromDob(data.dateOfBirth, data.age);

    const created = await prisma.$transaction(async (tx) => {
      // Never auto-link PatientProfile.linkedUserId via matching email/contact
      const patient = await tx.patientProfile.create({
        data: {
          clinicId: ctx.clinicId,
          fullName: data.fullName,
          dateOfBirth: data.dateOfBirth ? new Date(`${data.dateOfBirth}T00:00:00.000Z`) : null,
          age: computedAge,
          gender: data.gender ?? null,
          contactNumber: data.contactNumber ?? null,
          email: data.email ?? null,
          occupation: data.occupation ?? null,
          generalNotes: data.generalNotes ?? null,
        },
      });

      await tx.doctorPatientRelationship.create({
        data: {
          doctorProfileId: ctx.doctorProfileId,
          patientProfileId: patient.id,
          clinicId: ctx.clinicId,
          status: 'ACTIVE',
        },
      });

      await tx.consentRecord.create({
        data: {
          patientProfileId: patient.id,
          recordedByUserId: ctx.userId,
          purpose: 'CLINICAL_CARE',
          granted: true,
          notes: 'Practitioner-managed clinical care profile created',
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: 'PATIENT_CREATED',
          resourceType: 'PatientProfile',
          resourceId: patient.id,
          metadata: { clinicId: ctx.clinicId },
          ipAddress: req.ip ?? null,
        },
        tx
      );

      return patient;
    });

    res.status(201).json({
      message: 'Patient created',
      patient: created,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/patients/:id
patientRouter.get('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
    await assertAuthorizedPatient(patientId, ctx);

    const patient = await prisma.patientProfile.findUnique({
      where: { id: patientId },
      include: {
        linkedUser: { select: { id: true, username: true } },
        consents: { orderBy: { grantedAt: 'desc' }, take: 20 },
        consultations: {
          where: { clinicId: ctx.clinicId },
          orderBy: { consultationDate: 'desc' },
          include: {
            doctorProfile: { select: { id: true, fullName: true } },
          },
        },
        clinicalNotes: {
          where: { clinicId: ctx.clinicId },
          orderBy: { createdAt: 'desc' },
          include: {
            authorDoctor: { select: { id: true, fullName: true } },
          },
        },
        appointments: {
          where: { clinicId: ctx.clinicId },
          orderBy: { scheduledAt: 'desc' },
        },
        followUps: {
          where: { clinicId: ctx.clinicId },
          orderBy: { dueDate: 'asc' },
        },
      },
    });

    if (!patient) {
      throw new AppError(404, 'PATIENT_NOT_FOUND', 'Patient record not found');
    }

    const timeline = [
      {
        id: `patient-${patient.id}`,
        type: 'PATIENT_REGISTERED',
        title: 'Patient profile registered',
        timestamp: patient.createdAt.toISOString(),
        detail: `Clinic workspace registration`,
      },
      ...patient.consultations.map((c) => ({
        id: `consult-${c.id}`,
        type: 'CONSULTATION',
        title: `Consultation (${c.status})`,
        timestamp: c.consultationDate.toISOString(),
        detail: c.chiefComplaints,
      })),
      ...patient.clinicalNotes.map((n) => ({
        id: `note-${n.id}`,
        type: n.noteType === 'VIKRITI' ? 'VIKRITI_OBSERVATION' : 'CLINICAL_NOTE',
        title:
          n.noteType === 'VIKRITI'
            ? 'Vikriti observation recorded'
            : n.noteType === 'EXAMINATION'
              ? 'Examination note recorded'
              : 'Clinical note added',
        timestamp: n.createdAt.toISOString(),
        detail: n.content,
      })),
      ...patient.appointments.map((a) => ({
        id: `appt-${a.id}`,
        type: 'APPOINTMENT',
        title: `Appointment (${a.status})`,
        timestamp: a.scheduledAt.toISOString(),
        detail: a.reason,
      })),
      ...patient.followUps.map((f) => ({
        id: `fu-${f.id}`,
        type: 'FOLLOW_UP',
        title: `Follow-up (${f.status})`,
        timestamp: f.dueDate.toISOString(),
        detail: f.instructions,
      })),
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    res.json({
      patient: {
        ...patient,
        status: patient.archivedAt ? 'ARCHIVED' : 'ACTIVE',
      },
      timeline,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/patients/:id
patientRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
    const existing = await assertAuthorizedPatient(patientId, ctx);

    const parsed = patientUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    const input = parsed.data;
    if (input.dateOfBirth) {
      const parsedDob = new Date(`${input.dateOfBirth}T00:00:00.000Z`);
      if (Number.isNaN(parsedDob.getTime()) || parsedDob > new Date()) {
        throw new AppError(400, 'INVALID_DOB', 'Date of birth cannot be in the future');
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.patientProfile.update({
        where: { id: existing.id },
        data: {
          ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
          ...(input.dateOfBirth !== undefined
            ? {
                dateOfBirth: input.dateOfBirth
                  ? new Date(`${input.dateOfBirth}T00:00:00.000Z`)
                  : null,
              }
            : {}),
          ...(input.age !== undefined ? { age: input.age } : {}),
          ...(input.gender !== undefined ? { gender: input.gender } : {}),
          ...(input.contactNumber !== undefined ? { contactNumber: input.contactNumber } : {}),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.occupation !== undefined ? { occupation: input.occupation } : {}),
          ...(input.generalNotes !== undefined ? { generalNotes: input.generalNotes } : {}),
        },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: 'PATIENT_UPDATED',
          resourceType: 'PatientProfile',
          resourceId: existing.id,
          metadata: { clinicId: ctx.clinicId },
          ipAddress: req.ip ?? null,
        },
        tx
      );

      return next;
    });

    res.json({ message: 'Patient updated', patient: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/patients/:id -> Archive patient (non-destructive)
patientRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
    const existing = await assertAuthorizedPatient(patientId, ctx);

    const archived = await prisma.$transaction(async (tx) => {
      const next = await tx.patientProfile.update({
        where: { id: existing.id },
        data: { archivedAt: new Date() },
      });

      await recordAuditLog(
        {
          actorUserId: ctx.userId,
          action: 'PATIENT_ARCHIVED',
          resourceType: 'PatientProfile',
          resourceId: existing.id,
          metadata: { clinicId: ctx.clinicId },
          ipAddress: req.ip ?? null,
        },
        tx
      );
      return next;
    });

    res.json({ message: 'Patient archived', patient: archived });
  } catch (err) {
    next(err);
  }
});

// POST /api/patients/:id/restore -> Restore archived patient
patientRouter.post('/:id/restore', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
    const existing = await assertAuthorizedPatient(patientId, ctx);

    const restored = await prisma.patientProfile.update({
      where: { id: existing.id },
      data: { archivedAt: null },
    });

    await recordAuditLog({
      actorUserId: ctx.userId,
      action: 'PATIENT_RESTORED',
      resourceType: 'PatientProfile',
      resourceId: existing.id,
      metadata: { clinicId: ctx.clinicId },
      ipAddress: req.ip ?? null,
    });

    res.json({ message: 'Patient restored', patient: restored });
  } catch (err) {
    next(err);
  }
});

// POST /api/patients/:id/notes -> Add clinical or Vikriti observation note
patientRouter.post('/:id/notes', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const ctx = await resolveDoctorClinicContext(req);
    const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
    await assertAuthorizedPatient(patientId, ctx);

    const parsed = noteCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
      return;
    }

    if (parsed.data.consultationId) {
      const consult = await prisma.consultation.findFirst({
        where: {
          id: parsed.data.consultationId,
          patientProfileId: patientId,
          clinicId: ctx.clinicId,
        },
        select: { id: true },
      });
      if (!consult) {
        throw new AppError(404, 'CONSULTATION_NOT_FOUND', 'Linked consultation was not found for this patient');
      }
    }

    const note = await prisma.clinicalNote.create({
      data: {
        patientProfileId: patientId,
        authorDoctorId: ctx.doctorProfileId,
        clinicId: ctx.clinicId,
        consultationId: parsed.data.consultationId ?? null,
        noteType: parsed.data.noteType,
        content: parsed.data.content,
      },
      include: {
        authorDoctor: { select: { id: true, fullName: true } },
      },
    });

    await recordAuditLog({
      actorUserId: ctx.userId,
      action: `CLINICAL_NOTE_${parsed.data.noteType}_CREATED`,
      resourceType: 'ClinicalNote',
      resourceId: note.id,
      metadata: { patientProfileId: patientId },
      ipAddress: req.ip ?? null,
    });

    res.status(201).json({ message: 'Clinical note saved', note });
  } catch (err) {
    next(err);
  }
});

// POST /api/patients/:id/consent-link -> Explicit consent-based account linking/unlinking
patientRouter.post(
  '/:id/consent-link',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (req.auth?.isDemo) {
        throw new AppError(
          403,
          'DEMO_LINK_DISABLED',
          'Linking real user accounts is disabled in Demo Mode.'
        );
      }
      const ctx = await resolveDoctorClinicContext(req);
      const patientId = z.string().uuid('Invalid patient ID').parse(req.params.id);
      const existing = await assertAuthorizedPatient(patientId, ctx);

      const parsed = consentLinkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ message: 'Incorrect format', error: parsed.error.errors });
        return;
      }

      const { granted, username, consentConfirmed, notes } = parsed.data;

      if (!granted) {
        const updated = await prisma.$transaction(async (tx) => {
          const next = await tx.patientProfile.update({
            where: { id: existing.id },
            data: { linkedUserId: null },
          });
          await tx.consentRecord.create({
            data: {
              patientProfileId: existing.id,
              userId: existing.linkedUserId,
              recordedByUserId: ctx.userId,
              purpose: 'LINK_ACCOUNT',
              granted: false,
              revokedAt: new Date(),
              notes: notes ?? 'Account link revoked',
            },
          });
          return next;
        });
        res.json({ message: 'Patient account link revoked', patient: updated });
        return;
      }

      if (!consentConfirmed || !username) {
        throw new AppError(
          400,
          'EXPLICIT_CONSENT_REQUIRED',
          'Linking an existing account requires explicit consent confirmation and target username'
        );
      }

      const targetUser = await prisma.user.findUnique({
        where: { username },
        select: { id: true, role: true, username: true },
      });
      if (!targetUser || targetUser.role !== 'USER') {
        throw new AppError(404, 'PATIENT_USER_NOT_FOUND', 'No eligible patient user account found');
      }

      const alreadyLinked = await prisma.patientProfile.findFirst({
        where: { linkedUserId: targetUser.id, NOT: { id: existing.id } },
        select: { id: true },
      });
      if (alreadyLinked) {
        throw new AppError(409, 'USER_ALREADY_LINKED', 'That user account is already linked to a patient profile');
      }

      const updated = await prisma.$transaction(async (tx) => {
        const next = await tx.patientProfile.update({
          where: { id: existing.id },
          data: { linkedUserId: targetUser.id },
        });
        await tx.consentRecord.create({
          data: {
            patientProfileId: existing.id,
            userId: targetUser.id,
            recordedByUserId: ctx.userId,
            purpose: 'LINK_ACCOUNT',
            granted: true,
            notes: notes ?? 'Explicit patient consent recorded for account linking',
          },
        });
        await recordAuditLog(
          {
            actorUserId: ctx.userId,
            action: 'PATIENT_CONSENT_LINK_GRANTED',
            resourceType: 'PatientProfile',
            resourceId: existing.id,
            metadata: { linkedUserId: targetUser.id },
            ipAddress: req.ip ?? null,
          },
          tx
        );
        return next;
      });

      res.json({ message: 'Patient account linked with recorded consent', patient: updated });
    } catch (err) {
      next(err);
    }
  }
);
