import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.JWT_PASSWORD = 'vitest_super_secret_jwt_key_32_chars_min';
process.env.GEMINI_API_KEY = 'test-gemini-key';

const { mockGenerateContent, mockGenerateContentStream, mockEmbedContent } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockGenerateContentStream: vi.fn(),
  mockEmbedContent: vi.fn(),
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn().mockImplementation(function () {
    return {
      models: {
        generateContent: mockGenerateContent,
        generateContentStream: mockGenerateContentStream,
        embedContent: mockEmbedContent,
      },
    };
  }),
}));

vi.mock('../src/db/prisma', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    document: { findUnique: vi.fn() },
  },
}));

import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { GeminiService, l2Normalize, resetGeminiClientForTests } from '../src/services/geminiService';
import { chunkTextWithOverlap, isValidPdfBuffer } from '../src/services/pdfIngestionService';
import { toPgVectorLiteral, validateVectorDimensions, VectorService } from '../src/services/vectorService';

describe('Gemini Service & Vector Pipeline (Mocked SDK)', () => {
  const gemini = new GeminiService();

  beforeEach(() => {
    vi.clearAllMocks();
    resetGeminiClientForTests();
    env.GEMINI_API_KEY = 'test-gemini-key';
    env.EMBEDDING_DIMENSIONS = 768;
    env.GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';
  });

  it('generates text using @google/genai', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: '  Vata balances with warmth.  ' });
    const out = await gemini.generateText('Tell me about Vata');
    expect(out).toBe('Vata balances with warmth.');
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });

  it('streams chunks from generateContentStream', async () => {
    mockGenerateContentStream.mockResolvedValueOnce(
      (async function* () {
        yield { text: 'Hello ' };
        yield { text: 'Ayurveda!' };
      })()
    );

    const parts: string[] = [];
    for await (const chunk of gemini.streamText('Hi')) {
      parts.push(chunk);
    }
    expect(parts.join('')).toBe('Hello Ayurveda!');
  });

  it('generates normalized 768-d embeddings and validates dimensions', async () => {
    const rawVec = Array.from({ length: 768 }, (_, i) => (i === 0 ? 3 : i === 1 ? 4 : 0));
    mockEmbedContent.mockResolvedValueOnce({
      embeddings: [{ values: rawVec }],
    });

    const [embedding] = await gemini.embedTexts(['Prakriti text'], 'RETRIEVAL_DOCUMENT');
    expect(embedding).toHaveLength(768);
    expect(embedding[0]).toBeCloseTo(0.6, 5);
    expect(embedding[1]).toBeCloseTo(0.8, 5);
  });

  it('rejects embeddings whose dimensionality does not match EMBEDDING_DIMENSIONS', async () => {
    mockEmbedContent.mockResolvedValueOnce({
      embeddings: [{ values: [0.1, 0.2, 0.3] }],
    });

    await expect(gemini.embedTexts(['bad dim'], 'RETRIEVAL_QUERY')).rejects.toThrow(
      /Expected 768-dimensional embedding/
    );
  });

  it('throws 503 AI_UNAVAILABLE when GEMINI_API_KEY is absent', async () => {
    env.GEMINI_API_KEY = '';
    await expect(gemini.generateText('Hello')).rejects.toMatchObject({
      statusCode: 503,
      code: 'AI_UNAVAILABLE',
    });
  });

  it('validates vector dimensions and non-finite entries before SQL serialization', () => {
    expect(() => validateVectorDimensions([1, 2, 3], 768)).toThrow(/768 dimensions/);
    const bad = Array.from({ length: 768 }, () => Number.NaN);
    expect(() => toPgVectorLiteral(bad, 768)).toThrow(/non-finite/);

    const valid = l2Normalize(Array.from({ length: 768 }, () => 1));
    expect(toPgVectorLiteral(valid, 768).startsWith('[')).toBe(true);
  });

  it('executes parameterized pgvector similarity search', async () => {
    const vectorSvc = new VectorService();
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    const queryVec = Array.from({ length: 768 }, () => 0.01);

    const rows = await vectorSvc.similaritySearch(queryVec, { limit: 5, subject: 'Prakriti' });
    expect(rows).toEqual([]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('validates PDF magic bytes and chunks text with overlap', () => {
    expect(isValidPdfBuffer(Buffer.from('%PDF-1.7\n...'))).toBe(true);
    expect(isValidPdfBuffer(Buffer.from('not a pdf'))).toBe(false);

    const words = Array.from({ length: 500 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkTextWithOverlap(words, 200, 50);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].split(' ')).toHaveLength(200);
  });
});
