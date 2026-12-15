import { GoogleGenAI, Content } from '@google/genai';
import { env, isGeminiConfigured } from '../config/env';
import { AppError } from '../middleware/errorHandler';

export interface ConversationTurn {
  role: 'user' | 'model';
  text: string;
}

export interface GenerateOptions {
  systemInstruction?: string;
  history?: ConversationTurn[];
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  responseMimeType?: string;
}

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_RETRIES = 2;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

export function getGeminiClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new AppError(
      503,
      'AI_UNAVAILABLE',
      'AI service is unavailable because GEMINI_API_KEY is not configured'
    );
  }

  if (!cachedClient || cachedApiKey !== env.GEMINI_API_KEY) {
    cachedClient = new GoogleGenAI({
      vertexai: false,
      apiKey: env.GEMINI_API_KEY,
    });
    cachedApiKey = env.GEMINI_API_KEY;
  }

  return cachedClient;
}

export function resetGeminiClientForTests(): void {
  cachedClient = null;
  cachedApiKey = '';
}

function getErrorStatusCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null) {
    const anyErr = err as { status?: number; statusCode?: number; code?: number };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.statusCode === 'number') return anyErr.statusCode;
  }
  return undefined;
}

export function normalizeGeminiError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }

  if (err instanceof Error && err.name === 'AbortError') {
    return new AppError(499, 'AI_REQUEST_CANCELLED', 'AI generation was cancelled');
  }

  const status = getErrorStatusCode(err);
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (status === 429 || lower.includes('quota') || lower.includes('rate limit') || lower.includes('resource_exhausted')) {
    return new AppError(
      429,
      'AI_QUOTA_EXCEEDED',
      'AI rate limit or free-tier quota exceeded. Please try again later.'
    );
  }

  if (status === 401 || status === 403 || lower.includes('api key')) {
    return new AppError(503, 'AI_AUTH_FAILED', 'AI provider credentials are invalid or unauthorized.');
  }

  if (lower.includes('timeout') || lower.includes('timed out')) {
    return new AppError(504, 'AI_TIMEOUT', 'AI provider request timed out.');
  }

  if (status === 503 || status === 502 || lower.includes('unavailable')) {
    return new AppError(503, 'AI_UPSTREAM_UNAVAILABLE', 'AI provider is temporarily unavailable.');
  }

  return new AppError(502, 'AI_GENERATION_FAILED', 'Failed to generate AI response.');
}

function isRetryableGeminiError(err: unknown): boolean {
  const status = getErrorStatusCode(err);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return msg.includes('resource_exhausted') || msg.includes('temporarily unavailable');
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      },
      { once: true }
    );
  });
}

async function withRetry<T>(
  operation: () => Promise<T>,
  signal?: AbortSignal,
  maxRetries = MAX_RETRIES
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      if (signal?.aborted) {
        throw normalizeGeminiError(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }
      if (attempt >= maxRetries || !isRetryableGeminiError(err)) {
        throw normalizeGeminiError(err);
      }
      const backoffMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 150);
      attempt += 1;
      await sleep(backoffMs, signal);
    }
  }
}

function buildContents(prompt: string, history?: ConversationTurn[]): Content[] {
  const contents: Content[] = [];
  if (history?.length) {
    for (const turn of history) {
      if (!turn.text.trim()) continue;
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
  }
  contents.push({
    role: 'user',
    parts: [{ text: prompt }],
  });
  return contents;
}

function createCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export function l2Normalize(vector: number[]): number[] {
  let sumSq = 0;
  for (const v of vector) {
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vector;
  return vector.map((v) => v / norm);
}

export class GeminiService {
  async generateText(prompt: string, options: GenerateOptions = {}): Promise<string> {
    const ai = getGeminiClient();
    const { signal, cleanup } = createCombinedSignal(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal
    );

    try {
      const response = await withRetry(
        () =>
          ai.models.generateContent({
            model: env.GEMINI_CHAT_MODEL,
            contents: buildContents(prompt, options.history),
            config: {
              ...(options.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
              temperature: options.temperature ?? 0.4,
              ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
              ...(options.responseMimeType ? { responseMimeType: options.responseMimeType } : {}),
              abortSignal: signal,
            },
          }),
        signal
      );

      return response.text?.trim() || '';
    } catch (err) {
      throw normalizeGeminiError(err);
    } finally {
      cleanup();
    }
  }

  async *streamText(prompt: string, options: GenerateOptions = {}): AsyncGenerator<string> {
    const ai = getGeminiClient();
    const { signal, cleanup } = createCombinedSignal(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal
    );

    try {
      const stream = await withRetry(
        () =>
          ai.models.generateContentStream({
            model: env.GEMINI_CHAT_MODEL,
            contents: buildContents(prompt, options.history),
            config: {
              ...(options.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
              temperature: options.temperature ?? 0.4,
              ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
              abortSignal: signal,
            },
          }),
        signal
      );

      for await (const chunk of stream) {
        if (signal.aborted) {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        const text = chunk.text;
        if (text) {
          yield text;
        }
      }
    } catch (err) {
      throw normalizeGeminiError(err);
    } finally {
      cleanup();
    }
  }

  async embedTexts(
    texts: string[],
    taskType: EmbeddingTaskType,
    signal?: AbortSignal
  ): Promise<number[][]> {
    if (texts.length === 0) return [];
    const ai = getGeminiClient();
    const expectedDims = env.EMBEDDING_DIMENSIONS;
    const model = env.GEMINI_EMBEDDING_MODEL;

    // Note: Per Gemini docs, gemini-embedding-001 returns one embedding per array item,
    // whereas gemini-embedding-2 aggregates arrays into a single embedding.
    const supportsBatchArray = model.includes('gemini-embedding-001');
    const batchSize = supportsBatchArray ? 20 : 1;
    const allVectors: number[][] = [];

    for (let i = 0; i < texts.length; i += batchSize) {
      const slice = texts.slice(i, i + batchSize);
      const { signal: callSignal, cleanup } = createCombinedSignal(DEFAULT_TIMEOUT_MS, signal);

      try {
        const response = await withRetry(
          () =>
            ai.models.embedContent({
              model,
              contents: supportsBatchArray ? slice : slice[0],
              config: {
                outputDimensionality: expectedDims,
                taskType,
                abortSignal: callSignal,
              },
            }),
          callSignal
        );

        const embeddings = response.embeddings ?? [];
        if (embeddings.length !== slice.length) {
          throw new AppError(
            502,
            'EMBEDDING_COUNT_MISMATCH',
            `Expected ${slice.length} embeddings from ${model}, received ${embeddings.length}`
          );
        }

        for (const item of embeddings) {
          const values = item.values ?? [];
          if (values.length !== expectedDims) {
            throw new AppError(
              502,
              'EMBEDDING_DIMENSION_MISMATCH',
              `Expected ${expectedDims}-dimensional embedding, received ${values.length}`
            );
          }
          // Truncated Matryoshka embeddings (< 3072) should be L2-normalized for cosine similarity
          allVectors.push(expectedDims < 3072 ? l2Normalize(values) : values);
        }
      } catch (err) {
        throw normalizeGeminiError(err);
      } finally {
        cleanup();
      }
    }

    return allVectors;
  }
}

export const geminiService = new GeminiService();
