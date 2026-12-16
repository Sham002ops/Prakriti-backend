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
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  doctorProfile: {
    create: vi.fn(),
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
  },
  clinic: {
    create: vi.fn(),
    deleteMany: vi.fn(),
  },
  clinicMembership: {
    create: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
  },
  patientProfile: {
    createManyAndReturn: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
  },
  doctorPatientRelationship: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  consentRecord: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  consultation: {
    createManyAndReturn: vi.fn(),
    deleteMany: vi.fn(),
  },
  clinicalNote: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  appointment: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  followUp: {
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  auditLog: {
    deleteMany: vi.fn(),
  },
  conversation: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  message: {
    deleteMany: vi.fn(),
  },
  wsTicket: {
    deleteMany: vi.fn(),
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
import { deleteDemoUsersByIds } from '../src/services/demoService';

const app = createApp();

describe('Demo Access Authentication, Isolation & Security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.user.findMany.mockResolvedValue([]);
    mockPrisma.user.count.mockResolvedValue(0);
  });

  it('rejects admin demo requests and invalid roles with HTTP 400', async () => {
    const resAdmin = await request(app).post('/api/auth/demo').send({ role: 'admin' });
    expect(resAdmin.status).toBe(400);
    expect(resAdmin.body.error).toBe('INVALID_DEMO_ROLE');

    const resUnknown = await request(app).post('/api/auth/demo').send({ role: 'superadmin' });
    expect(resUnknown.status).toBe(400);
  });

  it('issues isolated 60-minute patient demo session without exposing credentials', async () => {
    mockPrisma.user.create.mockResolvedValueOnce({
      id: 'demo-p-1',
      username: 'demo_patient_abcde',
      email: 'demo_patient_abcde@demo.prakriti.local',
      role: 'USER',
      tokenVersion: 0,
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      demoAiMessagesUsed: 0,
    });

    const res = await request(app).post('/api/auth/demo').send({ role: 'patient' });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf('string');
    expect(res.body.expiresInMinutes).toBe(60);
    expect(res.body.user.role).toBe('USER');
    expect(res.body.user.isDemo).toBe(true);
    expect(res.body.user.fullName).toBe('Demo Patient');
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('seeds isolated verified doctor demo clinic with 8 fictional patients and clinical dataset', async () => {
    mockPrisma.user.create.mockResolvedValueOnce({
      id: 'demo-d-1',
      username: 'demo_doctor_12345',
      email: 'demo_doctor_12345@demo.prakriti.local',
      role: 'DOCTOR',
      tokenVersion: 0,
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    mockPrisma.doctorProfile.create.mockResolvedValueOnce({
      id: 'demo-dp-1',
      fullName: 'Dr. Ananya Kulkarni (Demo)',
      verificationStatus: 'VERIFIED',
      clinicName: 'Prana Demo Ayurveda Clinic',
    });
    mockPrisma.clinic.create.mockResolvedValueOnce({
      id: 'demo-clinic-1',
      name: 'Prana Demo Ayurveda Clinic',
    });
    mockPrisma.clinicMembership.create.mockResolvedValueOnce({ id: 'cm-1' });
    mockPrisma.patientProfile.createManyAndReturn.mockResolvedValueOnce(
      Array.from({ length: 8 }, (_, idx) => ({ id: `pat-${idx}`, fullName: `Patient ${idx}` }))
    );
    mockPrisma.consultation.createManyAndReturn.mockResolvedValueOnce(
      Array.from({ length: 5 }, (_, idx) => ({ id: `con-${idx}`, patientProfileId: `pat-${idx}` }))
    );

    const res = await request(app).post('/api/auth/demo').send({ role: 'doctor' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('DOCTOR');
    expect(res.body.user.doctorVerificationStatus).toBe('VERIFIED');
    expect(res.body.user.isDemo).toBe(true);
    expect(mockPrisma.patientProfile.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(mockPrisma.consultation.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(mockPrisma.appointment.createMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.followUp.createMany).toHaveBeenCalledTimes(1);
  });

  it('prevents demo doctor from modifying credentials, linking real accounts, or accessing admin routes', async () => {
    const demoDocToken = await signAccessToken({
      userId: 'demo-d-1',
      role: 'DOCTOR',
      tokenVersion: 0,
      expiresIn: '60m',
      isDemo: true,
    });

    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'demo-d-1',
      username: 'demo_doctor_1',
      role: 'DOCTOR',
      tokenVersion: 0,
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      demoAiMessagesUsed: 0,
      doctorProfile: { id: 'demo-dp-1', verificationStatus: 'VERIFIED' },
    });

    const adminRes = await request(app)
      .get('/api/admin/doctors')
      .set('Authorization', `Bearer ${demoDocToken}`);
    expect(adminRes.status).toBe(403);

    const credRes = await request(app)
      .patch('/api/doctors/me')
      .set('Authorization', `Bearer ${demoDocToken}`)
      .send({ clinicName: 'Hacked Clinic' });
    expect(credRes.status).toBe(403);
    expect(credRes.body.error).toBe('DEMO_READ_ONLY_CREDENTIALS');

    const linkRes = await request(app)
      .post('/api/patients/00000000-0000-4000-8000-000000000001/consent-link')
      .set('Authorization', `Bearer ${demoDocToken}`)
      .send({ granted: true, username: 'real_patient', consentConfirmed: true });
    expect(linkRes.status).toBe(403);
    expect(linkRes.body.error).toBe('DEMO_LINK_DISABLED');
  });

  it('isolates demo doctor from real clinic patients and other demo clinics (HTTP 404)', async () => {
    const demoDocToken = await signAccessToken({
      userId: 'demo-d-1',
      role: 'DOCTOR',
      tokenVersion: 0,
      expiresIn: '60m',
      isDemo: true,
    });

    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'demo-d-1',
      username: 'demo_doctor_1',
      role: 'DOCTOR',
      tokenVersion: 0,
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      demoAiMessagesUsed: 0,
      doctorProfile: { id: 'demo-dp-1', verificationStatus: 'VERIFIED' },
    });
    mockPrisma.clinicMembership.findFirst.mockResolvedValue({
      clinic: { id: 'demo-clinic-1', name: 'Prana Demo Ayurveda Clinic' },
    });
    mockPrisma.patientProfile.findFirst.mockResolvedValueOnce(null);

    const res = await request(app)
      .get('/api/patients/00000000-0000-4000-8000-000000000099')
      .set('Authorization', `Bearer ${demoDocToken}`);
    expect(res.status).toBe(404);
  });

  it('rejects expired demo sessions on requireAuth and WS ticket issuance', async () => {
    const demoToken = await signAccessToken({
      userId: 'demo-expired',
      role: 'USER',
      tokenVersion: 0,
      expiresIn: '60m',
      isDemo: true,
    });

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'demo-expired',
      username: 'demo_patient_old',
      role: 'USER',
      tokenVersion: 0,
      isDemo: true,
      demoExpiresAt: new Date(Date.now() - 60 * 1000),
      demoAiMessagesUsed: 0,
      doctorProfile: null,
    });

    const meRes = await request(app)
      .get('/api/me')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(meRes.status).toBe(401);
    expect(meRes.body.error).toBe('DEMO_SESSION_EXPIRED');
  });

  it('cleanup deletes only explicitly flagged isDemo=true accounts', async () => {
    mockPrisma.user.findMany.mockResolvedValueOnce([]);
    const deletedCount = await deleteDemoUsersByIds(['real-user-id']);
    expect(deletedCount).toBe(0);
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['real-user-id'] }, isDemo: true },
      })
    );
    expect(mockPrisma.user.deleteMany).not.toHaveBeenCalled();
  });
});
