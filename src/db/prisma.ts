import { PrismaClient } from '@prisma/client';
import { env, isDatabaseConfigured } from '../config/env';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export interface DatabaseReadiness {
  configured: boolean;
  connected: boolean;
  pgvectorEnabled: boolean;
  error?: string;
}

export async function checkDatabaseReadiness(): Promise<DatabaseReadiness> {
  if (!isDatabaseConfigured()) {
    return {
      configured: false,
      connected: false,
      pgvectorEnabled: false,
      error: 'DATABASE_URL is not configured',
    };
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    const extRows = await prisma.$queryRaw<Array<{ extname: string }>>`
      SELECT extname FROM pg_extension WHERE extname = 'vector'
    `;
    return {
      configured: true,
      connected: true,
      pgvectorEnabled: extRows.length > 0,
    };
  } catch {
    return {
      configured: true,
      connected: false,
      pgvectorEnabled: false,
      error: 'Database connection check failed',
    };
  }
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
