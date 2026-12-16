import { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import multer from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: 'Not found',
    code: 'NOT_FOUND',
    message: `Route ${req.method} ${req.path} does not exist`,
  });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (!req.complete) {
    req.resume();
  }
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.errors,
      code: 'VALIDATION_ERROR',
      message: 'Incorrect format',
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    res.status(status).json({
      error: err.code,
      code: err.code,
      message:
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Uploaded file exceeds the 10 MB size limit'
          : err.message,
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      res.status(409).json({
        error: 'CONFLICT',
        code: 'UNIQUE_CONSTRAINT_VIOLATION',
        message: 'A record with these details already exists',
      });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        error: 'NOT_FOUND',
        code: 'RECORD_NOT_FOUND',
        message: 'Requested record was not found',
      });
      return;
    }
    if (err.code === 'P1001' || err.code === 'P2024') {
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database is temporarily unavailable',
      });
      return;
    }
  }

  if (err instanceof Prisma.PrismaClientInitializationError) {
    res.status(503).json({
      error: 'SERVICE_UNAVAILABLE',
      code: 'DATABASE_UNAVAILABLE',
      message: 'Database connection is unavailable',
    });
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({
      error: 'INVALID_JSON',
      code: 'INVALID_JSON',
      message: 'Malformed JSON request body',
    });
    return;
  }

  const message = err instanceof Error ? err.message : 'Unexpected error';
  console.error('Unhandled request error:', message);

  res.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    code: 'INTERNAL_SERVER_ERROR',
    message: env.NODE_ENV === 'production' ? 'Internal server error' : message,
  });
}
