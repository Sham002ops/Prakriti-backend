import { NextFunction, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { prisma } from '../db/prisma';
import { verifyAccessToken } from '../services/authService';
import { AppError } from './errorHandler';

export interface AuthenticatedRequest extends Request {
  auth?: {
    userId: string;
    role: Role;
    username: string;
  };
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  return token || null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication token is required');
    }

    let payload;
    try {
      payload = await verifyAccessToken(token);
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token');
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, username: true, role: true, tokenVersion: true },
    });

    if (!user || user.tokenVersion !== payload.tokenVersion) {
      throw new AppError(401, 'SESSION_REVOKED', 'Session is no longer valid');
    }

    req.auth = {
      userId: user.id,
      role: user.role,
      username: user.username,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication token is required'));
    return;
  }
  if (req.auth.role !== 'ADMIN') {
    next(new AppError(403, 'FORBIDDEN', 'Administrator access is required'));
    return;
  }
  next();
}
