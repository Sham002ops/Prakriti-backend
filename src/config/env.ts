import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  HOST: z.string().trim().min(1).default('0.0.0.0'),

  DATABASE_URL: z.string().trim().optional().default(''),
  DIRECT_URL: z.string().trim().optional().default(''),

  JWT_PASSWORD: z
    .string()
    .min(16, 'JWT_PASSWORD must be set and at least 16 characters long'),

  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(12),

  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_CHAT_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_EMBEDDING_MODEL: z.string().trim().min(1).default('gemini-embedding-001'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(128).max(3072).default(768),

  FRONTEND_ORIGINS: z
    .string()
    .trim()
    .default('http://localhost:5173,https://prakriti-prikshan-client.vercel.app'),

  DEMO_SESSION_TTL_MINUTES: z.coerce.number().int().min(5).max(180).default(60),
  DEMO_AI_MESSAGE_LIMIT: z.coerce.number().int().min(0).max(25).default(5),
  DEMO_ACTIVE_SESSION_CAP: z.coerce.number().int().min(5).max(500).default(50),
  DEMO_GLOBAL_AI_HOURLY_CAP: z.coerce.number().int().min(10).max(2000).default(100),
});

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  if (parsed.data.NODE_ENV === 'production') {
    if (!parsed.data.DATABASE_URL) {
      throw new Error('Invalid environment configuration: DATABASE_URL is required in production');
    }
    if (parsed.data.JWT_PASSWORD.length < 32) {
      throw new Error(
        'Invalid environment configuration: JWT_PASSWORD must be at least 32 characters in production'
      );
    }
    if (parsed.data.BCRYPT_ROUNDS < 10) {
      throw new Error(
        'Invalid environment configuration: BCRYPT_ROUNDS must be at least 10 in production'
      );
    }
  }

  return parsed.data;
}

export const env: AppEnv = parseEnv();

export function isDatabaseConfigured(config: AppEnv = env): boolean {
  return Boolean(config.DATABASE_URL);
}

export function isGeminiConfigured(config: AppEnv = env): boolean {
  return Boolean(config.GEMINI_API_KEY);
}

export function getAllowedOrigins(config: AppEnv = env): string[] {
  return config.FRONTEND_ORIGINS.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}
