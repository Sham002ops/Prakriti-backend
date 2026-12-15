import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { SignJWT, jwtVerify, JWTPayload } from 'jose';
import { Role } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';

const JWT_ISSUER = 'prakriti-parikshan-api';
const JWT_AUDIENCE = 'prakriti-parikshan-client';
const JWT_EXPIRATION = '7d';
const WS_TICKET_TTL_MS = 60 * 1000;

export interface AccessTokenPayload extends JWTPayload {
  sub: string;
  role: Role;
  tokenVersion: number;
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(env.JWT_PASSWORD);
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, env.BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function signAccessToken(params: {
  userId: string;
  role: Role;
  tokenVersion: number;
}): Promise<string> {
  return new SignJWT({
    role: params.role,
    tokenVersion: params.tokenVersion,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(params.userId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(JWT_EXPIRATION)
    .sign(getSecretKey());
}

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload> {
  const { payload } = await jwtVerify(token, getSecretKey(), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });

  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    (payload.role !== 'USER' && payload.role !== 'ADMIN') ||
    typeof payload.tokenVersion !== 'number'
  ) {
    throw new Error('Malformed token claims');
  }

  return payload as AccessTokenPayload;
}

export function hashTicket(rawTicket: string): string {
  return crypto.createHash('sha256').update(rawTicket).digest('hex');
}

export async function issueWsTicket(userId: string): Promise<{
  ticket: string;
  expiresAt: Date;
}> {
  const rawTicket = crypto.randomBytes(32).toString('hex');
  const ticketHash = hashTicket(rawTicket);
  const expiresAt = new Date(Date.now() + WS_TICKET_TTL_MS);

  // Opportunistic cleanup of expired tickets for this user
  await prisma.wsTicket.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: new Date() } }, { usedAt: { not: null } }],
    },
  });

  await prisma.wsTicket.create({
    data: {
      ticketHash,
      userId,
      expiresAt,
    },
  });

  return { ticket: rawTicket, expiresAt };
}

export async function consumeWsTicket(rawTicket: string): Promise<{
  userId: string;
  role: Role;
} | null> {
  if (!rawTicket || rawTicket.length < 32) {
    return null;
  }

  const ticketHash = hashTicket(rawTicket);
  const now = new Date();

  const ticketRecord = await prisma.wsTicket.findUnique({
    where: { ticketHash },
    include: { user: { select: { id: true, role: true } } },
  });

  if (!ticketRecord || ticketRecord.usedAt !== null || ticketRecord.expiresAt <= now) {
    return null;
  }

  // Atomic single-use claim
  const claimed = await prisma.wsTicket.updateMany({
    where: {
      id: ticketRecord.id,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now },
  });

  if (claimed.count !== 1) {
    return null;
  }

  return {
    userId: ticketRecord.user.id,
    role: ticketRecord.user.role,
  };
}
