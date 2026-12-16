import { Router, Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import {
  AuthenticatedRequest,
  requireAuth,
  requireDoctorRole,
  requireVerifiedDoctor,
} from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';
import { recordAuditLog } from '../../services/auditService';
import { hashPassword } from '../../services/authService';

export const doctorRouter = Router();

const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMIT_EXCEEDED',
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many registration attempts. Please try again later.',
  },
});

const doctorRegisterSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name is required').max(120),
    username: z
      .string()
      .trim()
      .min(3, 'Username must be at least 3 characters')
      .max(30, 'Username must not exceed 30 characters')
      .regex(/^[a-zA-Z0-9_]+$/, 'Username can only contain letters, numbers, and underscores'),
    email: z.string().trim().toLowerCase().email('Invalid email format').max(255),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password must not exceed 128 characters')
      .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
      .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
      .regex(/[0-9]/, 'Password must contain at least one number')
      .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character'),
    qualification: z.string().trim().min(2, 'Qualification is required').max(160),
    specialization: z.string().trim().min(2, 'Specialization is required').max(160),
    registrationNumber: z.string().trim().min(2, 'Registration number is required').max(100),
    registrationAuthority: z.string().trim().min(2, 'Registration authority is required').max(160),
    clinicName: z.string().trim().min(2, 'Clinic name is required').max(160),
    bio: z.string().trim().max(2000).optional(),
  })
  .strict();

const doctorUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    clinicName: z.string().trim().min(2).max(160).optional(),
    bio: z.string().trim().max(2000).nullable().optional(),
    qualification: z.string().trim().min(2).max(160).optional(),
    specialization: z.string().trim().min(2).max(160).optional(),
    registrationNumber: z.string().trim().min(2).max(100).optional(),
    registrationAuthority: z.string().trim().min(2).max(160).optional(),
  })
  .strict();

// POST /api/doctors/register -> transactional Doctor + PENDING DoctorProfile creation
doctorRouter.post(
  '/register',
  registerRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = doctorRegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          message: 'Incorrect format',
          error: parsed.error.errors,
        });
        return;
      }

      const data = parsed.data;
      const existing = await prisma.user.findFirst({
        where: {
          OR: [{ username: data.username }, { email: data.email }],
        },
        select: { username: true, email: true },
      });

      if (existing) {
        res.status(409).json({
          message:
            existing.username === data.username
              ? 'Username already exists'
              : 'An account with this email already exists',
        });
        return;
      }

      const passwordHash = await hashPassword(data.password);

      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            username: data.username,
            email: data.email,
            passwordHash,
            role: 'DOCTOR',
          },
          select: { id: true, username: true, email: true, role: true },
        });

        const doctorProfile = await tx.doctorProfile.create({
          data: {
            userId: user.id,
            fullName: data.fullName,
            email: data.email,
            qualification: data.qualification,
            specialization: data.specialization,
            registrationNumber: data.registrationNumber,
            registrationAuthority: data.registrationAuthority,
            clinicName: data.clinicName,
            bio: data.bio ?? null,
            verificationStatus: 'PENDING',
          },
        });

        await recordAuditLog(
          {
            actorUserId: user.id,
            action: 'DOCTOR_REGISTERED',
            resourceType: 'DoctorProfile',
            resourceId: doctorProfile.id,
            metadata: {
              verificationStatus: 'PENDING',
              registrationAuthority: data.registrationAuthority,
            },
            ipAddress: req.ip ?? null,
          },
          tx
        );

        return { user, doctorProfile };
      });

      res.status(201).json({
        message: 'Doctor registration submitted for verification',
        user: created.user,
        doctorProfile: created.doctorProfile,
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/doctors/me -> authenticated doctor profile & clinic status (any verification status)
doctorRouter.get(
  '/me',
  requireAuth,
  requireDoctorRole,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const doctorProfile = await prisma.doctorProfile.findUnique({
        where: { userId: req.auth!.userId },
      });

      if (!doctorProfile) {
        throw new AppError(404, 'DOCTOR_PROFILE_NOT_FOUND', 'Doctor profile not found');
      }

      const clinic = await prisma.clinic.findUnique({
        where: { ownerUserId: req.auth!.userId },
        include: {
          memberships: {
            where: { userId: req.auth!.userId, active: true },
            select: { id: true, clinicRole: true, active: true },
          },
        },
      });

      res.json({
        doctorProfile,
        clinic,
      });
    } catch (err) {
      next(err);
    }
  }
);

const updateDoctorProfileHandler = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    if (req.auth?.isDemo) {
      throw new AppError(
        403,
        'DEMO_READ_ONLY_CREDENTIALS',
        'Account credentials and clinic registration settings cannot be edited in Demo Mode.'
      );
    }

    const parsed = doctorUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: 'Incorrect format',
        error: parsed.error.errors,
      });
      return;
    }

    const current = await prisma.doctorProfile.findUnique({
      where: { userId: req.auth!.userId },
    });

    if (!current) {
      throw new AppError(404, 'DOCTOR_PROFILE_NOT_FOUND', 'Doctor profile not found');
    }

    if (current.verificationStatus === 'SUSPENDED') {
      throw new AppError(
        403,
        'ACCOUNT_SUSPENDED',
        'Suspended accounts cannot modify details. Contact administrator.'
      );
    }

    const input = parsed.data;
    const credentialsChanged =
      (input.qualification !== undefined && input.qualification !== current.qualification) ||
      (input.specialization !== undefined && input.specialization !== current.specialization) ||
      (input.registrationNumber !== undefined &&
        input.registrationNumber !== current.registrationNumber) ||
      (input.registrationAuthority !== undefined &&
        input.registrationAuthority !== current.registrationAuthority);

    const shouldResetToPending =
      credentialsChanged || current.verificationStatus === 'REJECTED';

    const updated = await prisma.$transaction(async (tx) => {
      const nextProfile = await tx.doctorProfile.update({
        where: { id: current.id },
        data: {
          ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
          ...(input.clinicName !== undefined ? { clinicName: input.clinicName } : {}),
          ...(input.bio !== undefined ? { bio: input.bio } : {}),
          ...(input.qualification !== undefined ? { qualification: input.qualification } : {}),
          ...(input.specialization !== undefined ? { specialization: input.specialization } : {}),
          ...(input.registrationNumber !== undefined
            ? { registrationNumber: input.registrationNumber }
            : {}),
          ...(input.registrationAuthority !== undefined
            ? { registrationAuthority: input.registrationAuthority }
            : {}),
          ...(shouldResetToPending
            ? {
                verificationStatus: 'PENDING',
                reviewedById: null,
                reviewedAt: null,
                rejectionReason: null,
              }
            : {}),
        },
      });

      await recordAuditLog(
        {
          actorUserId: req.auth!.userId,
          action: shouldResetToPending
            ? 'DOCTOR_CREDENTIALS_UPDATED_REQUIRES_REVIEW'
            : 'DOCTOR_PROFILE_UPDATED',
          resourceType: 'DoctorProfile',
          resourceId: current.id,
          metadata: {
            credentialsChanged,
            previousStatus: current.verificationStatus,
            newStatus: nextProfile.verificationStatus,
          },
          ipAddress: req.ip ?? null,
        },
        tx
      );

      return nextProfile;
    });

    res.json({
      message: shouldResetToPending
        ? 'Profile updated and submitted for verification review'
        : 'Profile updated',
      doctorProfile: updated,
    });
  } catch (err) {
    next(err);
  }
};

// PUT & PATCH /api/doctors/me -> update permitted details; credential changes trigger renewed PENDING review
doctorRouter.put('/me', requireAuth, requireDoctorRole, updateDoctorProfileHandler);
doctorRouter.patch('/me', requireAuth, requireDoctorRole, updateDoctorProfileHandler);

// GET /api/doctors/dashboard -> VERIFIED doctor workspace overview (real DB-derived metrics & lists)
doctorRouter.get(
  '/dashboard',
  requireAuth,
  requireVerifiedDoctor,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const doctorProfile = await prisma.doctorProfile.findUnique({
        where: { userId: req.auth!.userId },
      });

      const membership = await prisma.clinicMembership.findFirst({
        where: { userId: req.auth!.userId, active: true },
        include: { clinic: { select: { id: true, name: true, createdAt: true } } },
        orderBy: { createdAt: 'asc' },
      });

      const clinic = membership?.clinic ?? null;
      const doctorProfileId = req.auth!.doctorProfileId;

      if (!clinic || !doctorProfileId) {
        res.json({
          doctorProfile,
          clinic,
          metrics: {
            authorizedPatients: 0,
            appointmentsToday: 0,
            upcomingAppointments: 0,
            completedConsultations: 0,
            pendingFollowUps: 0,
            overdueFollowUps: 0,
          },
          recentPatients: [],
          recentConsultations: [],
          upcomingAppointmentsList: [],
          followUpAlerts: [],
        });
        return;
      }

      const now = new Date();
      const startOfToday = new Date(now);
      startOfToday.setHours(0, 0, 0, 0);
      const endOfToday = new Date(startOfToday);
      endOfToday.setDate(endOfToday.getDate() + 1);

      const patientScope = {
        clinicId: clinic.id,
        archivedAt: null,
        relationships: {
          some: { doctorProfileId, clinicId: clinic.id, status: 'ACTIVE' as const },
        },
      };

      const [
        authorizedPatients,
        appointmentsToday,
        upcomingAppointments,
        completedConsultations,
        pendingFollowUps,
        overdueFollowUps,
        recentPatients,
        recentConsultations,
        upcomingAppointmentsList,
        followUpAlerts,
      ] = await prisma.$transaction([
        prisma.patientProfile.count({ where: patientScope }),
        prisma.appointment.count({
          where: {
            clinicId: clinic.id,
            doctorProfileId,
            status: 'SCHEDULED',
            scheduledAt: { gte: startOfToday, lt: endOfToday },
          },
        }),
        prisma.appointment.count({
          where: {
            clinicId: clinic.id,
            doctorProfileId,
            status: 'SCHEDULED',
            scheduledAt: { gte: startOfToday },
          },
        }),
        prisma.consultation.count({
          where: { clinicId: clinic.id, doctorProfileId, status: 'COMPLETED' },
        }),
        prisma.followUp.count({
          where: { clinicId: clinic.id, doctorProfileId, status: 'PENDING' },
        }),
        prisma.followUp.count({
          where: {
            clinicId: clinic.id,
            doctorProfileId,
            status: 'PENDING',
            dueDate: { lt: startOfToday },
          },
        }),
        prisma.patientProfile.findMany({
          where: patientScope,
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, fullName: true, age: true, gender: true, contactNumber: true, createdAt: true },
        }),
        prisma.consultation.findMany({
          where: { clinicId: clinic.id, doctorProfileId },
          orderBy: { consultationDate: 'desc' },
          take: 5,
          include: { patientProfile: { select: { id: true, fullName: true } } },
        }),
        prisma.appointment.findMany({
          where: {
            clinicId: clinic.id,
            doctorProfileId,
            status: 'SCHEDULED',
            scheduledAt: { gte: startOfToday },
          },
          orderBy: { scheduledAt: 'asc' },
          take: 5,
          include: { patientProfile: { select: { id: true, fullName: true } } },
        }),
        prisma.followUp.findMany({
          where: { clinicId: clinic.id, doctorProfileId, status: 'PENDING' },
          orderBy: { dueDate: 'asc' },
          take: 5,
          include: { patientProfile: { select: { id: true, fullName: true } } },
        }),
      ]);

      res.json({
        doctorProfile,
        clinic,
        metrics: {
          authorizedPatients,
          appointmentsToday,
          upcomingAppointments,
          completedConsultations,
          pendingFollowUps,
          overdueFollowUps,
        },
        recentPatients,
        recentConsultations,
        upcomingAppointmentsList,
        followUpAlerts,
      });
    } catch (err) {
      next(err);
    }
  }
);
