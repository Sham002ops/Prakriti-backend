import { NextFunction, Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../../config/env';
import { AuthenticatedRequest, requireAuth } from '../../middleware/authMiddleware';
import { createDemoSession, revokeAndCleanupDemoSession } from '../../services/demoService';

export const demoRouter = Router();

const demoCreateRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many demo sessions started from this network. Please try again later.',
  },
});

const demoAuthBodySchema = z
  .object({
    role: z.enum(['patient', 'doctor']),
  })
  .strict();

// POST /api/auth/demo -> Start an isolated ephemeral patient or doctor demo session
demoRouter.post(
  '/demo',
  demoCreateRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = demoAuthBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_DEMO_ROLE',
          message: 'Demo role must be either "patient" or "doctor". Administrator demo access is not permitted.',
        });
        return;
      }

      const session = await createDemoSession(parsed.data.role);
      res.status(201).json(session);
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/auth/demo/logout -> Immediately revoke & purge the caller's ephemeral demo session
demoRouter.post(
  '/demo/logout',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (req.auth?.isDemo) {
        await revokeAndCleanupDemoSession(req.auth.userId);
      }
      res.json({ message: 'Demo session ended' });
    } catch (err) {
      next(err);
    }
  }
);
