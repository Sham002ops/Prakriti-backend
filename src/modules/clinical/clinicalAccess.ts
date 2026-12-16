import { prisma } from '../../db/prisma';
import { AuthenticatedRequest } from '../../middleware/authMiddleware';
import { AppError } from '../../middleware/errorHandler';

export interface DoctorClinicContext {
  userId: string;
  doctorProfileId: string;
  clinicId: string;
  clinicName: string;
}

export async function resolveDoctorClinicContext(
  req: AuthenticatedRequest
): Promise<DoctorClinicContext> {
  if (!req.auth?.userId || !req.auth.doctorProfileId) {
    throw new AppError(403, 'DOCTOR_PROFILE_REQUIRED', 'Verified doctor profile is required');
  }

  const membership = await prisma.clinicMembership.findFirst({
    where: {
      userId: req.auth.userId,
      active: true,
    },
    include: {
      clinic: {
        select: { id: true, name: true },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  if (!membership) {
    throw new AppError(
      403,
      'CLINIC_MEMBERSHIP_REQUIRED',
      'No active clinic workspace is assigned to this practitioner'
    );
  }

  return {
    userId: req.auth.userId,
    doctorProfileId: req.auth.doctorProfileId,
    clinicId: membership.clinic.id,
    clinicName: membership.clinic.name,
  };
}

export async function assertAuthorizedPatient(patientId: string, ctx: DoctorClinicContext) {
  const patient = await prisma.patientProfile.findFirst({
    where: {
      id: patientId,
      clinicId: ctx.clinicId,
      relationships: {
        some: {
          doctorProfileId: ctx.doctorProfileId,
          clinicId: ctx.clinicId,
          status: 'ACTIVE',
        },
      },
    },
  });

  if (!patient) {
    throw new AppError(
      404,
      'PATIENT_NOT_FOUND',
      'Patient record not found or not authorized for this practitioner'
    );
  }

  return patient;
}
