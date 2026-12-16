import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_PASSWORD = 'vitest_super_secret_jwt_key_32_chars_min';
process.env.BCRYPT_ROUNDS = '4';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:6543/postgres';
process.env.GEMINI_API_KEY = 'test-gemini-key';

const mockPrisma = vi.hoisted(() => ({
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
  conversation: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  message: {
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  wsTicket: {
    deleteMany: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  question: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  document: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  documentChunk: {
    findMany: vi.fn(),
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
import { checkDatabaseReadiness } from '../src/db/prisma';
import { hashPassword, signAccessToken } from '../src/services/authService';
import { geminiService } from '../src/services/geminiService';
import { ragService } from '../src/services/ragService';
import { vectorService } from '../src/services/vectorService';
import { env } from '../src/config/env';
import { AppError } from '../src/middleware/errorHandler';

describe('Prakriti Backend HTTP API', () => {
  const app = createApp();

  beforeEach(() => {
    vi.clearAllMocks();
    env.GEMINI_API_KEY = 'test-gemini-key';
  });

  describe('Health & Readiness', () => {
    it('GET /health returns 200 ok without calling DB', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(checkDatabaseReadiness).not.toHaveBeenCalled();
    });

    it('GET /ready returns 200 when database and pgvector are ready', async () => {
      const res = await request(app).get('/ready');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ready');
      expect(res.body.database).toEqual({
        configured: true,
        connected: true,
        pgvectorEnabled: true,
      });
      expect(res.body.ai.configured).toBe(true);
    });

    it('GET /ready returns 503 when database is down', async () => {
      vi.mocked(checkDatabaseReadiness).mockResolvedValueOnce({
        configured: true,
        connected: false,
        pgvectorEnabled: false,
        error: 'Database connection check failed',
      });
      const res = await request(app).get('/ready');
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('degraded');
    });
  });

  describe('Authentication & Authorization', () => {
    it('POST /api/signup creates user with hashed password', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce(null);
      mockPrisma.user.create.mockResolvedValueOnce({ id: 'u1' });

      const res = await request(app).post('/api/signup').send({
        username: 'doctor_asha',
        email: 'asha@example.com',
        password: 'StrongPassword1!',
      });

      expect(res.status).toBe(201);
      expect(res.body.message).toBe('User signed up');
      expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    });

    it('POST /api/signup returns 409 on duplicate username or email', async () => {
      mockPrisma.user.findFirst.mockResolvedValueOnce({
        id: 'u1',
        username: 'doctor_asha',
        email: 'asha@example.com',
      });

      const res = await request(app).post('/api/signup').send({
        username: 'doctor_asha',
        email: 'asha@example.com',
        password: 'StrongPassword1!',
      });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/already exists/i);
    });

    it('POST /api/signin verifies bcrypt password and issues JWT', async () => {
      const passwordHash = await hashPassword('StrongPassword1!');
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-123',
        username: 'doctor_asha',
        email: 'asha@example.com',
        passwordHash,
        role: 'USER',
        tokenVersion: 0,
      });

      const res = await request(app).post('/api/signin').send({
        username: 'doctor_asha',
        password: 'StrongPassword1!',
      });

      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user.username).toBe('doctor_asha');
    });

    it('POST /api/signin rejects invalid credentials with 401', async () => {
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);

      const res = await request(app).post('/api/signin').send({
        username: 'nobody',
        password: 'WrongPassword1!',
      });

      expect(res.status).toBe(401);
    });

    it('rejects unauthenticated and tampered tokens on protected endpoints', async () => {
      const noAuth = await request(app).get('/api/me');
      expect(noAuth.status).toBe(401);

      const badAuth = await request(app)
        .get('/api/me')
        .set('Authorization', 'Bearer invalid.jwt.token');
      expect(badAuth.status).toBe(401);
    });

    it('issues single-use WS ticket for authenticated users', async () => {
      const token = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
        doctorProfile: null,
      });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        role: 'USER',
        doctorProfile: null,
      });
      mockPrisma.wsTicket.deleteMany.mockResolvedValueOnce({ count: 0 });
      mockPrisma.wsTicket.create.mockResolvedValueOnce({ id: 't1' });

      const res = await request(app)
        .post('/api/ws-ticket')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(201);
      expect(typeof res.body.ticket).toBe('string');
      expect(res.body.ticket.length).toBeGreaterThanOrEqual(32);
    });
  });

  describe('Conversation Ownership & Persistence', () => {
    it('prevents user from reading another user conversation', async () => {
      const token = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
      });
      mockPrisma.conversation.findFirst.mockResolvedValueOnce(null);

      const res = await request(app)
        .get('/api/conversations/11111111-1111-4111-8111-111111111111/messages')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
    });
  });

  describe('Questions & Admin RBAC', () => {
    it('GET /api/questions lists active questions', async () => {
      mockPrisma.question.findMany.mockResolvedValueOnce([
        { id: 1, section: 'DARSHAN', parameter: 'Shariram', options: [] },
      ]);

      const res = await request(app).get('/api/questions');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);
    });

    it('blocks non-admin from creating questions and uploading PDFs', async () => {
      const userToken = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
      });

      const qRes = await request(app)
        .post('/api/questions')
        .set('Authorization', `Bearer ${userToken}`)
        .send({});
      expect(qRes.status).toBe(403);

      const pdfRes = await request(app)
        .post('/api/upload-pdf?subject=Ayurveda')
        .set('Authorization', `Bearer ${userToken}`);
      expect(pdfRes.status).toBe(403);
    });

    it('rejects non-PDF and malformed PDF uploads with HTTP 400, cleans up temp files, and persists nothing', async () => {
      const adminToken = await signAccessToken({ userId: 'admin-1', role: 'ADMIN', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        username: 'admin_vaidya',
        role: 'ADMIN',
        tokenVersion: 0,
      });

      const uploadsDir = path.resolve(process.cwd(), 'uploads');
      const beforeUploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];

      const badExt = path.join(os.tmpdir(), `bad-upload-${Date.now()}.txt`);
      fs.writeFileSync(badExt, 'not a pdf');
      const badExtRes = await request(app)
        .post('/api/upload-pdf?subject=Ayurveda')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', badExt);
      fs.unlinkSync(badExt);
      expect(badExtRes.status).toBe(400);
      expect(badExtRes.body.error).toBe('INVALID_FILE_TYPE');

      const malformedPdf = path.join(os.tmpdir(), `malformed-upload-${Date.now()}.pdf`);
      fs.writeFileSync(malformedPdf, '%PDF-1.7\nInvalidBodyWithoutXref');
      mockPrisma.document.findUnique.mockResolvedValueOnce(null);

      const malformedRes = await request(app)
        .post('/api/upload-pdf?subject=Ayurveda')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', malformedPdf);
      fs.unlinkSync(malformedPdf);

      expect(malformedRes.status).toBe(400);
      expect(malformedRes.body.error).toBe('INVALID_PDF');
      expect(malformedRes.body.message).toBe('Uploaded file has an invalid or unreadable PDF structure');
      expect(mockPrisma.document.create).not.toHaveBeenCalled();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();

      const afterUploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];
      expect(afterUploads.length).toBe(beforeUploads.length);
    });

    it('allows admin to upload valid synthetic PDF, extracts text, chunks, embeds, stores unapproved by default, and cleans up temp file', async () => {
      const adminToken = await signAccessToken({ userId: 'admin-1', role: 'ADMIN', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        username: 'admin_vaidya',
        role: 'ADMIN',
        tokenVersion: 0,
      });

      const fixturePdfPath = path.resolve(__dirname, 'fixtures', 'synthetic-sample.pdf');
      const syntheticPdfPath = path.join(os.tmpdir(), `synthetic-valid-${Date.now()}.pdf`);
      fs.copyFileSync(fixturePdfPath, syntheticPdfPath);

      mockPrisma.document.findUnique.mockResolvedValueOnce(null);
      const fakeVector = Array.from({ length: 768 }, () => 0.01);
      const embedSpy = vi.spyOn(geminiService, 'embedTexts').mockResolvedValueOnce([fakeVector]);

      const txMock = {
        document: {
          create: vi.fn().mockResolvedValueOnce({ id: 'doc-syn-1' }),
          update: vi.fn().mockResolvedValueOnce({ id: 'doc-syn-1', status: 'COMPLETED' }),
        },
        $executeRaw: vi.fn().mockResolvedValue(1),
      };
      mockPrisma.$transaction.mockImplementationOnce(async (cb: (tx: typeof txMock) => unknown) => cb(txMock));

      const uploadsDir = path.resolve(process.cwd(), 'uploads');
      const beforeUploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];

      const validRes = await request(app)
        .post('/api/upload-pdf?subject=Ayurveda&title=SyntheticNote')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', syntheticPdfPath);
      fs.unlinkSync(syntheticPdfPath);

      expect(validRes.status, `Body: ${JSON.stringify(validRes.body)}`).toBe(201);
      expect(validRes.body).toMatchObject({
        success: true,
        documentId: 'doc-syn-1',
        chunksStored: 1,
        duplicate: false,
      });
      expect(embedSpy).toHaveBeenCalledWith(
        ['Synthetic Ayurvedic Dosha equilibrium educational summary.'],
        'RETRIEVAL_DOCUMENT'
      );
      expect(txMock.document.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subject: 'Ayurveda',
            title: 'SyntheticNote',
            approvedForRag: false,
            uploadedById: 'admin-1',
          }),
        })
      );
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.document.update).toHaveBeenCalledWith({
        where: { id: 'doc-syn-1' },
        data: { status: 'COMPLETED' },
      });

      const afterUploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];
      expect(afterUploads.length).toBe(beforeUploads.length);
    });
  });

  describe('RAG & Missing/Quota AI Credentials Handling', () => {
    it('returns 503 when GEMINI_API_KEY is missing without breaking auth', async () => {
      env.GEMINI_API_KEY = '';
      const token = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
      });

      const res = await request(app)
        .get('/api/rag/semantic-search?query=Vata%20diet')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(503);
      expect(res.body.error).toBe('AI_UNAVAILABLE');
    });

    it('returns 429 when Gemini quota is exceeded', async () => {
      const token = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
      });

      vi.spyOn(ragService, 'answerDoubt').mockRejectedValueOnce(
        new AppError(429, 'AI_QUOTA_EXCEEDED', 'AI rate limit or free-tier quota exceeded.')
      );

      const res = await request(app)
        .get('/api/rag/ask-doubt?query=What%20is%20Vata')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(429);
      expect(res.body.error).toBe('AI_QUOTA_EXCEEDED');
    });

    it('performs mocked semantic search and returns grounded chunks', async () => {
      const token = await signAccessToken({ userId: 'user-1', role: 'USER', tokenVersion: 0 });
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'user-1',
        username: 'asha',
        role: 'USER',
        tokenVersion: 0,
      });

      const fakeVector = Array.from({ length: 768 }, () => 0.01);
      vi.spyOn(geminiService, 'embedTexts').mockResolvedValueOnce([fakeVector]);
      vi.spyOn(vectorService, 'similaritySearch').mockResolvedValueOnce([
        {
          id: 'chunk-1',
          documentId: 'doc-1',
          documentTitle: 'Ayurveda Basics',
          documentSource: 'Charaka Reference',
          subject: 'Prakriti',
          chunkIndex: 0,
          pageNumber: 1,
          chunkText: 'Vata is characterized by dryness and mobility.',
          metadata: {},
          similarity: 0.91,
        },
      ]);

      const res = await request(app)
        .get('/api/rag/semantic-search?query=Vata%20characteristics')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.chunks).toHaveLength(1);
      expect(res.body.chunks[0].documentTitle).toBe('Ayurveda Basics');
    });
  });
});
