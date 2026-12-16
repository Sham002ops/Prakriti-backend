import { describe, expect, it } from 'vitest';
import { getAllowedOrigins, isDatabaseConfigured, isGeminiConfigured, parseEnv } from '../src/config/env';

describe('Environment configuration validation', () => {
  it('fails fast when JWT_PASSWORD is missing', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
      })
    ).toThrow(/JWT_PASSWORD/);
  });

  it('allows startup without GEMINI_API_KEY and marks AI disabled', () => {
    const parsed = parseEnv({
      NODE_ENV: 'development',
      JWT_PASSWORD: 'test_secret_at_least_16_chars',
    });

    expect(parsed.PORT).toBe(5000);
    expect(parsed.HOST).toBe('0.0.0.0');
    expect(parsed.GEMINI_CHAT_MODEL).toBe('gemini-3.5-flash-lite');
    expect(parsed.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-001');
    expect(parsed.EMBEDDING_DIMENSIONS).toBe(768);
    expect(isGeminiConfigured(parsed)).toBe(false);
    expect(isDatabaseConfigured(parsed)).toBe(false);
  });

  it('parses FRONTEND_ORIGINS and trims trailing slashes', () => {
    const parsed = parseEnv({
      NODE_ENV: 'test',
      JWT_PASSWORD: 'test_secret_at_least_16_chars',
      FRONTEND_ORIGINS: 'http://localhost:5173/, https://example.vercel.app/ ',
    });
    expect(getAllowedOrigins(parsed)).toEqual([
      'http://localhost:5173',
      'https://example.vercel.app',
    ]);
  });

  it('enforces stricter DATABASE_URL and JWT length in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        JWT_PASSWORD: 'short_but_over_16_chars',
      })
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:6543/db',
        JWT_PASSWORD: 'short_but_over_16_chars',
      })
    ).toThrow(/32 characters/);
  });
});
