import express, { Request, Response, NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import { env, isGeminiConfigured } from '../config/env';
import { checkDatabaseReadiness, prisma } from '../db/prisma';
import { AuthenticatedRequest, requireAdmin, requireAuth } from '../middleware/authMiddleware';
import { AppError } from '../middleware/errorHandler';
import { adminRouter } from '../modules/admin/adminRoutes';
import { demoRouter } from '../modules/auth/demoRoutes';
import { appointmentRouter } from '../modules/clinical/appointmentRoutes';
import { consultationRouter } from '../modules/clinical/consultationRoutes';
import { followUpRouter } from '../modules/clinical/followUpRoutes';
import { patientRouter } from '../modules/clinical/patientRoutes';
import { doctorRouter } from '../modules/doctors/doctorRoutes';
import { hashPassword, issueWsTicket, signAccessToken, verifyPassword } from '../services/authService';
import { ingestPdfFile } from '../services/pdfIngestionService';
import { chatRouter } from './routes/chatRoutes';
import { questionsRouter } from './routes/questionsRoutes';
import { ragRouter } from './routes/ragRoutes';

const router = express.Router();

const uploadsDir = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({
  dest: uploadsDir,
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const isPdfMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/x-pdf';
    const isPdfExt = file.originalname.toLowerCase().endsWith('.pdf');
    if (!isPdfMime && !isPdfExt) {
      (req as Request & { fileValidationError?: string }).fileValidationError =
        'Only PDF files are allowed';
      cb(null, false);
      return;
    }
    cb(null, true);
  },
});

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === 'test' ? 1000 : 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMIT_EXCEEDED',
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Too many authentication attempts. Please try again later.',
  },
});

const aiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'AI_RATE_LIMIT_EXCEEDED',
    code: 'AI_RATE_LIMIT_EXCEEDED',
    message: 'Too many AI requests. Please wait a moment and try again.',
  },
});

const signupSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, { message: 'Username must be at least 3 characters' })
      .max(30, { message: 'Username should not contain more than 30 characters' })
      .regex(/^[a-zA-Z0-9_]+$/, {
        message: 'Username can only contain letters, numbers, and underscores',
      }),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email({ message: 'Invalid email format' })
      .min(3)
      .max(255, { message: 'Email should not contain more than 255 characters' }),
    password: z
      .string()
      .min(8, { message: 'Password must be at least 8 characters' })
      .max(128, { message: 'Password must not exceed 128 characters' })
      .regex(/[A-Z]/, { message: 'Password must contain at least one capital letter' })
      .regex(/[a-z]/, { message: 'Password must contain at least one lowercase letter' })
      .regex(/[0-9]/, { message: 'Password must contain at least one number' })
      .regex(/[^a-zA-Z0-9]/, { message: 'Password must contain at least one special character' }),
  })
  .strict();

const signinSchema = z.object({
  username: z.string().trim().min(1, { message: 'Username is required' }).max(30),
  password: z.string().min(1, { message: 'Password is required' }).max(128),
});

const uploadQuerySchema = z.object({
  subject: z.string().trim().min(1, 'Subject query parameter is required').max(120),
  title: z.string().trim().max(255).optional(),
  source: z.string().trim().max(255).optional(),
  approvedForRag: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

router.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

router.get('/ready', async (_req: Request, res: Response) => {
  const db = await checkDatabaseReadiness();
  const ready = db.connected && db.pgvectorEnabled;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'degraded',
    database: {
      configured: db.configured,
      connected: db.connected,
      pgvectorEnabled: db.pgvectorEnabled,
    },
    ai: {
      configured: isGeminiConfigured(),
      chatModel: env.GEMINI_CHAT_MODEL,
      embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    },
    timestamp: new Date().toISOString(),
  });
});

// POST /api/signup -> patient (USER) registration; strictly rejects extra/privilege fields
router.post(
  '/signup',
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          message: 'Incorrect format',
          error: parsed.error.errors,
        });
        return;
      }

      const { username, email, password } = parsed.data;
      const existing = await prisma.user.findFirst({
        where: {
          OR: [{ username }, { email }],
        },
        select: { id: true, username: true, email: true },
      });

      if (existing) {
        res.status(409).json({
          message:
            existing.username === username
              ? 'Username already exists'
              : 'An account with this email already exists',
        });
        return;
      }

      const passwordHash = await hashPassword(password);
      await prisma.user.create({
        data: {
          username,
          email,
          passwordHash,
          role: 'USER',
        },
      });

      res.status(201).json({
        message: 'User signed up',
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/signin -> compatible with USER, DOCTOR, and ADMIN accounts
router.post(
  '/signin',
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = signinSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          message: 'Incorrect format',
          error: parsed.error.errors,
        });
        return;
      }

      const { username, password } = parsed.data;
      const user = await prisma.user.findUnique({
        where: { username },
        select: {
          id: true,
          username: true,
          email: true,
          passwordHash: true,
          role: true,
          tokenVersion: true,
          doctorProfile: {
            select: {
              id: true,
              fullName: true,
              verificationStatus: true,
              clinicName: true,
              rejectionReason: true,
            },
          },
        },
      });

      if (!user) {
        res.status(401).json({ message: 'Invalid username or password' });
        return;
      }

      const passwordMatch = await verifyPassword(password, user.passwordHash);
      if (!passwordMatch) {
        res.status(401).json({ message: 'Invalid username or password' });
        return;
      }

      const token = await signAccessToken({
        userId: user.id,
        role: user.role,
        tokenVersion: user.tokenVersion,
      });

      res.json({
        token,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role,
          ...(user.doctorProfile
            ? {
                doctorVerificationStatus: user.doctorProfile.verificationStatus,
                doctorProfileId: user.doctorProfile.id,
                fullName: user.doctorProfile.fullName,
              }
            : {}),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/me -> validate active session using fresh database state
router.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.auth!.userId },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        isDemo: true,
        demoExpiresAt: true,
        demoAiMessagesUsed: true,
        createdAt: true,
        doctorProfile: {
          select: {
            id: true,
            fullName: true,
            verificationStatus: true,
            clinicName: true,
            rejectionReason: true,
          },
        },
      },
    });
    if (!user) {
      throw new AppError(401, 'SESSION_REVOKED', 'User not found');
    }
    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
        isDemo: user.isDemo,
        ...(user.isDemo
          ? {
              demoExpiresAt: user.demoExpiresAt?.toISOString(),
              demoAiLimit: env.DEMO_AI_MESSAGE_LIMIT,
              demoAiUsed: user.demoAiMessagesUsed,
              ...(user.role === 'USER' ? { fullName: 'Demo Patient' } : {}),
            }
          : {}),
        ...(user.doctorProfile
          ? {
              doctorVerificationStatus: user.doctorProfile.verificationStatus,
              doctorProfileId: user.doctorProfile.id,
              fullName: user.doctorProfile.fullName,
            }
          : {}),
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/ws-ticket -> single-use short-lived WebSocket authentication ticket
router.post(
  '/ws-ticket',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { ticket, expiresAt } = await issueWsTicket(req.auth!.userId);
      res.status(201).json({
        ticket,
        expiresAt: expiresAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/upload-pdf -> Admin-only PDF ingestion into Supabase pgvector
router.post(
  '/upload-pdf',
  requireAuth,
  requireAdmin,
  aiRateLimiter,
  upload.single('file'),
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const validationErr = (req as Request & { fileValidationError?: string }).fileValidationError;
      if (validationErr) {
        throw new AppError(400, 'INVALID_FILE_TYPE', validationErr);
      }
      if (!req.file) {
        throw new AppError(400, 'MISSING_FILE', 'A PDF file upload field named "file" is required');
      }

      const queryParsed = uploadQuerySchema.safeParse(req.query);
      if (!queryParsed.success) {
        await fs.promises.unlink(req.file.path).catch(() => undefined);
        throw queryParsed.error;
      }

      const result = await ingestPdfFile({
        filePath: req.file.path,
        originalFilename: req.file.originalname,
        subject: queryParsed.data.subject,
        title: queryParsed.data.title,
        source: queryParsed.data.source,
        approvedForRag: queryParsed.data.approvedForRag ?? false,
        uploadedById: req.auth!.userId,
      });

      res.status(result.duplicate ? 200 : 201).json({
        success: true,
        ...result,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.use('/auth', demoRouter);
router.use('/doctors', doctorRouter);
router.use('/admin', adminRouter);
router.use('/patients', patientRouter);
router.use('/consultations', consultationRouter);
router.use('/appointments', appointmentRouter);
router.use('/follow-ups', followUpRouter);
router.use('/questions', questionsRouter);
router.use('/conversations', chatRouter);
router.use('/rag', aiRateLimiter, ragRouter);

export default router;
