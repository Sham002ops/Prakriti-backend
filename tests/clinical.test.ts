import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_PASSWORD = 'vitest_super_secret_jwt_key_32_chars_min';
process.env.BCRYPT_ROUNDS = '4';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:6543/postgres';

const mockPrisma = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: typeof mockPrisma) => unknown)(mockPrisma);
    }
    return Promise.all(arg as Promise<unknown>[]);
  }),
  $disconnect: vi.fn(),
  user: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  doctorProfile: {
    findUnique: vi.fn(),
  },
  clinic: {
    findUnique: vi.fn(),
  },
  clinicMembership: {
    findFirst: vi.fn(),
  },
  patientProfile: {
    count: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  doctorPatientRelationship: {
    create: vi.fn(),
  },
  consentRecord: {
    create: vi.fn(),
  },
  consultation: {
    count: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  clinicalNote: {
    create: vi.fn(),
  },
  appointment: {
    count: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  followUp: {
    count: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  auditLog: {
    create: vi.fn(),
  },
}));

vi.mock('../src/db/prisma', () => ({
  prisma: mockPrisma,
  checkDatabaseReadiness: vi.fn(async () => ({
    configured: true,
    connected: true,
    pgvectorEnabled: true,
  })),
  disconnectPrisma: vi.fn(async () => undefined),
}));

import { createApp } from '../src/app';
import { signAccessToken } from '../src/services/authService';

const DOC_A_USER_ID = '11111111-1111-4111-8111-111111111111';
const DOC_A_PROF_ID = '22222222-2222-4222-8222-222222222222';
const CLINIC_A_ID = '33333333-3333-4333-8333-333333333333';
const PATIENT_A_ID = '44444444-4444-4444-8444-444444444444';

function mockVerifiedDoctorA() {
  mockPrisma.user.findUnique.mockResolvedValue({
    id: DOC_A_USER_ID,
    username: 'dr_verified_a',
    role: 'DOCTOR',
    tokenVersion: 0,
    doctorProfile: { id: DOC_A_PROF_ID, verificationStatus: 'VERIFIED' },
  });
  mockPrisma.clinicMembership.findFirst.mockResolvedValue({
    id: 'cm-a',
    clinicId: CLINIC_A_ID,
    userId: DOC_A_USER_ID,
    clinicRole: 'OWNER',
    active: true,
    clinic: { id: CLINIC_A_ID, name: 'Clinic A Wellness' },
  });
}

describe('Milestone 7.2 Clinical Workspace & Cross-Clinic Authorization', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: typeof mockPrisma) => unknown)(mockPrisma);
      }
      return Promise.all(arg as Promise<unknown>[]);
    });
  });

  it('denies USER, PENDING DOCTOR, and SUSPENDED DOCTOR from all clinical endpoints', async () => {
    const userToken = await signAccessToken({ userId: 'u-1', role: 'USER', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-1',
      username: 'pat',
      role: 'USER',
      tokenVersion: 0,
      doctorProfile: null,
    });
    expect(
      (await request(app).get('/api/patients').set('Authorization', `Bearer ${userToken}`)).status
    ).toBe(403);

    const pendToken = await signAccessToken({ userId: 'd-pend', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'd-pend',
      username: 'dr_pend',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: { id: 'dp-p', verificationStatus: 'PENDING' },
    });
    expect(
      (await request(app).get('/api/consultations').set('Authorization', `Bearer ${pendToken}`)).status
    ).toBe(403);

    const suspToken = await signAccessToken({ userId: 'd-susp', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'd-susp',
      username: 'dr_susp',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: { id: 'dp-s', verificationStatus: 'SUSPENDED' },
    });
    expect(
      (await request(app).get('/api/appointments').set('Authorization', `Bearer ${suspToken}`)).status
    ).toBe(403);
  });

  it('blocks cross-clinic IDOR access when unrelated doctor requests unauthorized patientId', async () => {
    const docBToken = await signAccessToken({
      userId: '55555555-5555-4555-8555-555555555555',
      role: 'DOCTOR',
      tokenVersion: 0,
    });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      username: 'dr_b',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: {
        id: '66666666-6666-4666-8666-666666666666',
        verificationStatus: 'VERIFIED',
      },
    });
    mockPrisma.clinicMembership.findFirst.mockResolvedValue({
      id: 'cm-b',
      clinicId: '77777777-7777-4777-8777-777777777777',
      clinic: { id: '77777777-7777-4777-8777-777777777777', name: 'Clinic B' },
    });
    mockPrisma.patientProfile.findFirst.mockResolvedValue(null);

    const getRes = await request(app)
      .get(`/api/patients/${PATIENT_A_ID}`)
      .set('Authorization', `Bearer ${docBToken}`);
    expect(getRes.status).toBe(404);
    expect(getRes.body.error).toBe('PATIENT_NOT_FOUND');

    const consultRes = await request(app)
      .post('/api/consultations')
      .set('Authorization', `Bearer ${docBToken}`)
      .send({ patientProfileId: PATIENT_A_ID, chiefComplaints: 'Unauthorized probe' });
    expect(consultRes.status).toBe(404);
  });

  it('creates practitioner-managed patient without silent account linking and supports explicit consent linking', async () => {
    const docToken = await signAccessToken({ userId: DOC_A_USER_ID, role: 'DOCTOR', tokenVersion: 0 });
    mockVerifiedDoctorA();

    mockPrisma.patientProfile.create.mockResolvedValueOnce({
      id: PATIENT_A_ID,
      clinicId: CLINIC_A_ID,
      linkedUserId: null,
      fullName: 'Rohan Kulkarni',
      age: 34,
    });
    mockPrisma.doctorPatientRelationship.create.mockResolvedValueOnce({ id: 'rel-1' });
    mockPrisma.consentRecord.create.mockResolvedValue({ id: 'cons-1' });
    mockPrisma.auditLog.create.mockResolvedValue({ id: 'aud-1' });

    const createRes = await request(app)
      .post('/api/patients')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ fullName: 'Rohan Kulkarni', age: 34, email: 'rohan@synthetic.example' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.patient.linkedUserId).toBeNull();
    expect(mockPrisma.doctorPatientRelationship.create).toHaveBeenCalledTimes(1);

    // Reject linking without explicit consentConfirmed
    mockPrisma.patientProfile.findFirst.mockResolvedValueOnce({
      id: PATIENT_A_ID,
      clinicId: CLINIC_A_ID,
      linkedUserId: null,
    });
    const noConsentRes = await request(app)
      .post(`/api/patients/${PATIENT_A_ID}/consent-link`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ granted: true, username: 'patient_one', consentConfirmed: false });
    expect(noConsentRes.status).toBe(400);
    expect(noConsentRes.body.error).toBe('EXPLICIT_CONSENT_REQUIRED');

    // Allow linking with explicit consent
    mockPrisma.patientProfile.findFirst.mockResolvedValueOnce({
      id: PATIENT_A_ID,
      clinicId: CLINIC_A_ID,
      linkedUserId: null,
    });
    mockPrisma.user.findUnique
      .mockResolvedValueOnce({
        id: DOC_A_USER_ID,
        username: 'dr_verified_a',
        role: 'DOCTOR',
        tokenVersion: 0,
        doctorProfile: { id: DOC_A_PROF_ID, verificationStatus: 'VERIFIED' },
      })
      .mockResolvedValueOnce({
        id: '88888888-8888-4888-8888-888888888888',
        username: 'patient_one',
        role: 'USER',
      });
    mockPrisma.patientProfile.findFirst.mockResolvedValueOnce(null);
    mockPrisma.patientProfile.update.mockResolvedValueOnce({
      id: PATIENT_A_ID,
      linkedUserId: '88888888-8888-4888-8888-888888888888',
    });

    const linkRes = await request(app)
      .post(`/api/patients/${PATIENT_A_ID}/consent-link`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ granted: true, username: 'patient_one', consentConfirmed: true });
    expect(linkRes.status).toBe(200);
    expect(linkRes.body.patient.linkedUserId).toBe('88888888-8888-4888-8888-888888888888');
  });

  it('prevents overlapping appointments (409) and completes follow-ups cleanly', async () => {
    const docToken = await signAccessToken({ userId: DOC_A_USER_ID, role: 'DOCTOR', tokenVersion: 0 });
    mockVerifiedDoctorA();

    const futureSlot = new Date(Date.now() + 24 * 60 * 60_000);
    mockPrisma.patientProfile.findFirst.mockResolvedValue({
      id: PATIENT_A_ID,
      clinicId: CLINIC_A_ID,
    });
    mockPrisma.appointment.findMany.mockResolvedValueOnce([
      {
        id: 'appt-existing',
        scheduledAt: futureSlot,
        durationMinutes: 30,
      },
    ]);

    const conflictRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${docToken}`)
      .send({
        patientProfileId: PATIENT_A_ID,
        scheduledAt: new Date(futureSlot.getTime() + 10 * 60_000).toISOString(),
        durationMinutes: 30,
        reason: 'Follow-up Nadi evaluation',
      });

    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error).toBe('APPOINTMENT_CONFLICT');

    const fuId = '99999999-9999-4999-8999-999999999999';
    mockPrisma.followUp.findFirst.mockResolvedValueOnce({
      id: fuId,
      patientProfileId: PATIENT_A_ID,
      clinicId: CLINIC_A_ID,
      doctorProfileId: DOC_A_PROF_ID,
      status: 'PENDING',
    });
    mockPrisma.followUp.update.mockResolvedValueOnce({
      id: fuId,
      status: 'COMPLETED',
      completedAt: new Date(),
    });
    mockPrisma.auditLog.create.mockResolvedValueOnce({ id: 'aud-fu' });

    const fuRes = await request(app)
      .patch(`/api/follow-ups/${fuId}`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ status: 'COMPLETED' });
    expect(fuRes.status).toBe(200);
    expect(fuRes.body.followUp.status).toBe('COMPLETED');
  });

  it('returns real database-derived metrics and lists on GET /api/doctors/dashboard', async () => {
    const docToken = await signAccessToken({ userId: DOC_A_USER_ID, role: 'DOCTOR', tokenVersion: 0 });
    mockVerifiedDoctorA();
    mockPrisma.doctorProfile.findUnique.mockResolvedValueOnce({
      id: DOC_A_PROF_ID,
      fullName: 'Dr. Verified A',
      verificationStatus: 'VERIFIED',
    });
    mockPrisma.patientProfile.count.mockResolvedValueOnce(2);
    mockPrisma.appointment.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);
    mockPrisma.consultation.count.mockResolvedValueOnce(4);
    mockPrisma.followUp.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    mockPrisma.patientProfile.findMany.mockResolvedValueOnce([]);
    mockPrisma.consultation.findMany.mockResolvedValueOnce([]);
    mockPrisma.appointment.findMany.mockResolvedValueOnce([]);
    mockPrisma.followUp.findMany.mockResolvedValueOnce([]);

    const dashRes = await request(app)
      .get('/api/doctors/dashboard')
      .set('Authorization', `Bearer ${docToken}`);

    expect(dashRes.status).toBe(200);
    expect(dashRes.body.metrics).toEqual({
      authorizedPatients: 2,
      appointmentsToday: 1,
      upcomingAppointments: 3,
      completedConsultations: 4,
      pendingFollowUps: 2,
      overdueFollowUps: 1,
    });
  });
});
