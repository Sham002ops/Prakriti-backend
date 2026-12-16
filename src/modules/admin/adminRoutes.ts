import { Router, Response, NextFunction } from 'express';
import { DoctorVerificationStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { AuthenticatedRequest, requireAdmin, requireAuth } from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';
import { recordAuditLog } from '../../services/auditService';
import { closeUserWebSockets } from '../../ws/wsServer';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

const listDoctorsQuerySchema = z.object({
  status: z.enum(['ALL', 'PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED']).default('ALL'),
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const verifyDoctorBodySchema = z
  .object({
    status: z.enum(['VERIFIED', 'REJECTED', 'SUSPENDED']),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if ((val.status === 'REJECTED' || val.status === 'SUSPENDED') && (!val.reason || val.reason.length < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'A reason of at least 5 characters is required when rejecting or suspending a doctor',
      });
    }
  });

// GET /api/admin/doctors -> search & filter doctor verification applications
adminRouter.get(
  '/doctors',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { status, search, page, limit } = listDoctorsQuerySchema.parse(req.query);

      const where: Prisma.DoctorProfileWhereInput = {
        ...(status !== 'ALL' ? { verificationStatus: status as DoctorVerificationStatus } : {}),
        ...(search
          ? {
              OR: [
                { fullName: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
                { registrationNumber: { contains: search, mode: 'insensitive' } },
                { clinicName: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const [total, items] = await prisma.$transaction([
        prisma.doctorProfile.count({ where }),
        prisma.doctorProfile.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
          include: {
            user: {
              select: { id: true, username: true, role: true, createdAt: true },
            },
            reviewedBy: {
              select: { id: true, username: true },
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
  }
);

// PATCH /api/admin/doctors/:id/verification -> approve (idempotent clinic creation), reject, or suspend
adminRouter.patch(
  '/doctors/:id/verification',
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const doctorProfileId = z.string().uuid('Invalid doctor profile ID').parse(req.params.id);
      const parsedBody = verifyDoctorBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        res.status(400).json({
          message: 'Incorrect format',
          error: parsedBody.error.errors,
        });
        return;
      }

      const { status, reason } = parsedBody.data;
      const existing = await prisma.doctorProfile.findUnique({
        where: { id: doctorProfileId },
      });

      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Doctor application not found');
      }

      const result = await prisma.$transaction(async (tx) => {
        const updatedProfile = await tx.doctorProfile.update({
          where: { id: doctorProfileId },
          data: {
            verificationStatus: status,
            reviewedById: req.auth!.userId,
            reviewedAt: new Date(),
            rejectionReason: status === 'VERIFIED' ? null : (reason ?? null),
          },
        });

        let clinic = null;
        if (status === 'VERIFIED') {
          // Idempotent single-practitioner clinic + membership creation
          clinic = await tx.clinic.upsert({
            where: { ownerUserId: existing.userId },
            update: { name: existing.clinicName },
            create: {
              name: existing.clinicName,
              ownerUserId: existing.userId,
            },
          });

          await tx.clinicMembership.upsert({
            where: {
              clinicId_userId: {
                clinicId: clinic.id,
                userId: existing.userId,
              },
            },
            update: { active: true, clinicRole: 'OWNER' },
            create: {
              clinicId: clinic.id,
              userId: existing.userId,
              clinicRole: 'OWNER',
              active: true,
            },
          });
        } else if (status === 'SUSPENDED' || status === 'REJECTED') {
          // Revoke existing JWT sessions & unused WS tickets immediately
          await tx.user.update({
            where: { id: existing.userId },
            data: { tokenVersion: { increment: 1 } },
          });
          await tx.wsTicket.deleteMany({
            where: { userId: existing.userId },
          });
        }

        await recordAuditLog(
          {
            actorUserId: req.auth!.userId,
            action: `DOCTOR_${status}`,
            resourceType: 'DoctorProfile',
            resourceId: doctorProfileId,
            metadata: {
              targetUserId: existing.userId,
              previousStatus: existing.verificationStatus,
              newStatus: status,
              ...(reason ? { reason } : {}),
              ...(clinic ? { clinicId: clinic.id } : {}),
            },
            ipAddress: req.ip ?? null,
          },
          tx
        );

        return { updatedProfile, clinic };
      });

      if (status === 'SUSPENDED' || status === 'REJECTED') {
        closeUserWebSockets(
          existing.userId,
          `Doctor verification status changed to ${status}`
        );
      }

      res.json({
        message: `Doctor verification status updated to ${status}`,
        doctorProfile: result.updatedProfile,
        clinic: result.clinic,
      });
    } catch (err) {
      next(err);
    }
  }
);
