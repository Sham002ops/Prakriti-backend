process.env.NODE_ENV = 'test';
process.env.JWT_PASSWORD = 'vitest_super_secret_jwt_key_32_chars_min';
process.env.BCRYPT_ROUNDS = '4';
process.env.DATABASE_URL = 'postgresql://postgres:test@localhost:6543/postgres';
process.env.GEMINI_API_KEY = 'test-gemini-key';
