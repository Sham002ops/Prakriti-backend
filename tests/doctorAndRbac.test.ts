import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const { mockPrisma, mockCloseUserWebSockets } = vi.hoisted(() => ({
  mockPrisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    $disconnect: vi.fn(),
    user: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    doctorProfile: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    clinic: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    clinicMembership: {
      upsert: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
    wsTicket: {
      deleteMany: vi.fn(),
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    conversation: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    message: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    question: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    document: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    documentChunk: { findMany: vi.fn() },
  },
  mockCloseUserWebSockets: vi.fn(),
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

vi.mock('../src/ws/wsServer', () => ({
  setupWebSocket: vi.fn(),
  closeUserWebSockets: mockCloseUserWebSockets,
}));

import { createApp } from '../src/app';
import { hashPassword, signAccessToken } from '../src/services/authService';

const VALID_DOCTOR_PAYLOAD = {
  fullName: 'Dr. Kavita Kulkarni',
  username: 'dr_kavita',
  email: 'kavita@ayurclinic.example',
  password: 'StrongPassword1!',
  qualification: 'BAMS, MD (Ayurveda)',
  specialization: 'Kayachikitsa & Prakriti',
  registrationNumber: 'MCIM-2026-9912',
  registrationAuthority: 'Maharashtra Council of Indian Medicine',
  clinicName: 'Prana Ayurveda Clinic',
  bio: 'Synthetic test practitioner profile',
};

describe('Milestone 7.1 — Auth, Doctor Verification, RBAC & Audit Security', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: typeof mockPrisma) => Promise<unknown>)(mockPrisma);
      }
      if (Array.isArray(arg)) {
        return Promise.all(arg);
      }
      return arg;
    });
  });

  it('preserves existing USER and ADMIN login compatibility', async () => {
    const hash = await hashPassword('StrongPassword1!');

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'user-existing',
      username: 'patient_one',
      email: 'p1@example.com',
      passwordHash: hash,
      role: 'USER',
      tokenVersion: 0,
      doctorProfile: null,
    });

    const userRes = await request(app).post('/api/signin').send({
      username: 'patient_one',
      password: 'StrongPassword1!',
    });
    expect(userRes.status).toBe(200);
    expect(userRes.body.user.role).toBe('USER');

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'admin-existing',
      username: 'admin_one',
      email: 'admin@example.com',
      passwordHash: hash,
      role: 'ADMIN',
      tokenVersion: 0,
      doctorProfile: null,
    });

    const adminRes = await request(app).post('/api/signin').send({
      username: 'admin_one',
      password: 'StrongPassword1!',
    });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.user.role).toBe('ADMIN');
  });

  it('prevents client-supplied ADMIN or VERIFIED privileges during signup and doctor registration', async () => {
    const signupAdminRes = await request(app).post('/api/signup').send({
      username: 'hacker1',
      email: 'hacker1@example.com',
      password: 'StrongPassword1!',
      role: 'ADMIN',
    });
    expect(signupAdminRes.status).toBe(400);

    const docAdminRes = await request(app).post('/api/doctors/register').send({
      ...VALID_DOCTOR_PAYLOAD,
      role: 'ADMIN',
      verificationStatus: 'VERIFIED',
    });
    expect(docAdminRes.status).toBe(400);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it('registers a doctor transactionally with PENDING status and audit log', async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce(null);
    mockPrisma.user.create.mockResolvedValueOnce({
      id: 'doc-user-1',
      username: 'dr_kavita',
      email: 'kavita@ayurclinic.example',
      role: 'DOCTOR',
    });
    mockPrisma.doctorProfile.create.mockResolvedValueOnce({
      id: 'doc-prof-1',
      userId: 'doc-user-1',
      fullName: VALID_DOCTOR_PAYLOAD.fullName,
      verificationStatus: 'PENDING',
    });
    mockPrisma.auditLog.create.mockResolvedValueOnce({ id: 'audit-1' });

    const res = await request(app).post('/api/doctors/register').send(VALID_DOCTOR_PAYLOAD);
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('DOCTOR');
    expect(res.body.doctorProfile.verificationStatus).toBe('PENDING');
    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'DOCTOR_REGISTERED',
          resourceType: 'DoctorProfile',
          resourceId: 'doc-prof-1',
        }),
      })
    );
  });

  it('rejects duplicate username/email and invalid doctor registration payloads', async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce({
      username: 'dr_kavita',
      email: 'other@example.com',
    });

    const dupRes = await request(app).post('/api/doctors/register').send(VALID_DOCTOR_PAYLOAD);
    expect(dupRes.status).toBe(409);

    const invalidRes = await request(app).post('/api/doctors/register').send({
      username: 'a',
      email: 'bad-email',
      password: 'weak',
    });
    expect(invalidRes.status).toBe(400);
  });

  it('allows PENDING doctor to read /api/doctors/me but blocks clinical /api/doctors/dashboard', async () => {
    const docToken = await signAccessToken({ userId: 'doc-user-1', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'doc-user-1',
      username: 'dr_kavita',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: { id: 'doc-prof-1', verificationStatus: 'PENDING' },
    });
    mockPrisma.doctorProfile.findUnique.mockResolvedValueOnce({
      id: 'doc-prof-1',
      userId: 'doc-user-1',
      verificationStatus: 'PENDING',
    });
    mockPrisma.clinic.findUnique.mockResolvedValueOnce(null);

    const meRes = await request(app)
      .get('/api/doctors/me')
      .set('Authorization', `Bearer ${docToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.doctorProfile.verificationStatus).toBe('PENDING');

    const dashRes = await request(app)
      .get('/api/doctors/dashboard')
      .set('Authorization', `Bearer ${docToken}`);
    expect(dashRes.status).toBe(403);
    expect(dashRes.body.error).toBe('DOCTOR_NOT_VERIFIED');
  });

  it('enforces cross-role protection (USER cannot access doctor/admin routes; DOCTOR cannot access admin routes)', async () => {
    const userToken = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      username: 'patient_one',
      role: 'USER',
      tokenVersion: 0,
      doctorProfile: null,
    });

    const userToDoc = await request(app)
      .get('/api/doctors/me')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userToDoc.status).toBe(403);

    const userToAdmin = await request(app)
      .get('/api/admin/doctors')
      .set('Authorization', `Bearer ${userToken}`);
    expect(userToAdmin.status).toBe(403);

    const docToken = await signAccessToken({ userId: 'doc-user-1', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'doc-user-1',
      username: 'dr_kavita',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: { id: 'doc-prof-1', verificationStatus: 'VERIFIED' },
    });

    const docToVerify = await request(app)
      .patch('/api/admin/doctors/11111111-1111-4111-8111-111111111111/verification')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ status: 'VERIFIED' });
    expect(docToVerify.status).toBe(403);
  });

  it('approves doctor idempotently (no duplicate clinic/membership) and records AuditLog', async () => {
    const adminToken = await signAccessToken({ userId: 'admin-1', role: 'ADMIN', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      username: 'admin_one',
      role: 'ADMIN',
      tokenVersion: 0,
      doctorProfile: null,
    });

    const docId = '11111111-1111-4111-8111-111111111111';
    mockPrisma.doctorProfile.findUnique.mockResolvedValue({
      id: docId,
      userId: 'doc-user-1',
      clinicName: 'Prana Ayurveda Clinic',
      verificationStatus: 'PENDING',
    });
    mockPrisma.doctorProfile.update.mockResolvedValue({
      id: docId,
      userId: 'doc-user-1',
      verificationStatus: 'VERIFIED',
    });
    mockPrisma.clinic.upsert.mockResolvedValue({
      id: 'clinic-1',
      name: 'Prana Ayurveda Clinic',
      ownerUserId: 'doc-user-1',
    });
    mockPrisma.clinicMembership.upsert.mockResolvedValue({ id: 'cm-1' });
    mockPrisma.auditLog.create.mockResolvedValue({ id: 'audit-verify' });

    const res1 = await request(app)
      .patch(`/api/admin/doctors/${docId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'VERIFIED' });

    const res2 = await request(app)
      .patch(`/api/admin/doctors/${docId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'VERIFIED' });

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(mockPrisma.clinic.upsert).toHaveBeenCalledTimes(2);
    expect(mockPrisma.clinicMembership.upsert).toHaveBeenCalledTimes(2);
    expect(mockPrisma.auditLog.create).toHaveBeenCalledTimes(2);
  });

  it('suspends doctor, revokes existing sessions/WS immediately, and blocks clinical & WS access', async () => {
    const adminToken = await signAccessToken({ userId: 'admin-1', role: 'ADMIN', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'admin-1',
      username: 'admin_one',
      role: 'ADMIN',
      tokenVersion: 0,
      doctorProfile: null,
    });

    const docId = '11111111-1111-4111-8111-111111111111';
    mockPrisma.doctorProfile.findUnique.mockResolvedValueOnce({
      id: docId,
      userId: 'doc-user-1',
      verificationStatus: 'VERIFIED',
    });
    mockPrisma.doctorProfile.update.mockResolvedValueOnce({
      id: docId,
      userId: 'doc-user-1',
      verificationStatus: 'SUSPENDED',
      rejectionReason: 'License expired pending renewal',
    });
    mockPrisma.user.update.mockResolvedValueOnce({ id: 'doc-user-1', tokenVersion: 1 });
    mockPrisma.wsTicket.deleteMany.mockResolvedValueOnce({ count: 1 });
    mockPrisma.auditLog.create.mockResolvedValueOnce({ id: 'audit-susp' });

    const suspRes = await request(app)
      .patch(`/api/admin/doctors/${docId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'SUSPENDED', reason: 'License expired pending renewal' });

    expect(suspRes.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'doc-user-1' },
        data: { tokenVersion: { increment: 1 } },
      })
    );
    expect(mockPrisma.wsTicket.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'doc-user-1' },
    });
    expect(mockCloseUserWebSockets).toHaveBeenCalledWith(
      'doc-user-1',
      expect.stringContaining('SUSPENDED')
    );

    // Old token (tokenVersion=0) is rejected immediately
    const oldToken = await signAccessToken({ userId: 'doc-user-1', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'doc-user-1',
      username: 'dr_kavita',
      role: 'DOCTOR',
      tokenVersion: 1,
      doctorProfile: { id: docId, verificationStatus: 'SUSPENDED' },
    });

    const oldSessionDash = await request(app)
      .get('/api/doctors/dashboard')
      .set('Authorization', `Bearer ${oldToken}`);
    expect(oldSessionDash.status).toBe(401);
    expect(oldSessionDash.body.error).toBe('SESSION_REVOKED');

    // Fresh token (tokenVersion=1) still blocked from clinical dashboard & WS tickets
    const freshToken = await signAccessToken({ userId: 'doc-user-1', role: 'DOCTOR', tokenVersion: 1 });
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'doc-user-1',
      username: 'dr_kavita',
      role: 'DOCTOR',
      tokenVersion: 1,
      doctorProfile: { id: docId, verificationStatus: 'SUSPENDED' },
    });

    const newDashRes = await request(app)
      .get('/api/doctors/dashboard')
      .set('Authorization', `Bearer ${freshToken}`);
    expect(newDashRes.status).toBe(403);

    const wsTicketRes = await request(app)
      .post('/api/ws-ticket')
      .set('Authorization', `Bearer ${freshToken}`);
    expect(wsTicketRes.status).toBe(403);
    expect(wsTicketRes.body.error).toBe('ACCOUNT_SUSPENDED');
  });

  it('resets verificationStatus to PENDING and logs AuditLog when doctor edits registration credentials', async () => {
    const docToken = await signAccessToken({ userId: 'doc-user-1', role: 'DOCTOR', tokenVersion: 0 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'doc-user-1',
      username: 'dr_kavita',
      role: 'DOCTOR',
      tokenVersion: 0,
      doctorProfile: { id: 'doc-prof-1', verificationStatus: 'VERIFIED' },
    });
    mockPrisma.doctorProfile.findUnique.mockResolvedValueOnce({
      id: 'doc-prof-1',
      userId: 'doc-user-1',
      qualification: 'BAMS',
      specialization: 'Kayachikitsa',
      registrationNumber: 'OLD-REG-123',
      registrationAuthority: 'MCIM',
      verificationStatus: 'VERIFIED',
    });
    mockPrisma.doctorProfile.update.mockResolvedValueOnce({
      id: 'doc-prof-1',
      registrationNumber: 'NEW-REG-456',
      verificationStatus: 'PENDING',
    });
    mockPrisma.auditLog.create.mockResolvedValueOnce({ id: 'audit-reverify' });

    const res = await request(app)
      .put('/api/doctors/me')
      .set('Authorization', `Bearer ${docToken}`)
      .send({ registrationNumber: 'NEW-REG-456' });

    expect(res.status).toBe(200);
    expect(res.body.doctorProfile.verificationStatus).toBe('PENDING');
    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'DOCTOR_CREDENTIALS_UPDATED_REQUIRES_REVIEW',
        }),
      })
    );
  });
});
