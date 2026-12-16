import crypto from 'crypto';
import fs from 'fs/promises';
import pdfParse = require('pdf-parse/lib/pdf-parse');
import { env } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { geminiService } from './geminiService';
import { vectorService } from './vectorService';

export function chunkTextWithOverlap(
  text: string,
  wordsPerChunk = 350,
  overlapWords = 50
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const words = cleaned.split(' ');
  if (words.length <= wordsPerChunk) {
    return [cleaned];
  }

  const step = Math.max(1, wordsPerChunk - overlapWords);
  const chunks: string[] = [];

  for (let i = 0; i < words.length; i += step) {
    const chunk = words.slice(i, i + wordsPerChunk).join(' ').trim();
    if (chunk) {
      chunks.push(chunk);
    }
    if (i + wordsPerChunk >= words.length) {
      break;
    }
  }

  return chunks;
}

export function isValidPdfBuffer(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

export async function ingestPdfFile(params: {
  filePath: string;
  originalFilename: string;
  subject: string;
  title?: string;
  source?: string;
  approvedForRag: boolean;
  uploadedById: string;
}): Promise<{
  documentId: string;
  chunksStored: number;
  duplicate: boolean;
  embeddingModel: string;
}> {
  try {
    const buffer = await fs.readFile(params.filePath);

    if (!isValidPdfBuffer(buffer)) {
      throw new AppError(400, 'INVALID_PDF', 'Uploaded file is not a valid PDF document');
    }

    const contentChecksum = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = await vectorService.findDocumentByChecksum(contentChecksum);

    if (existing) {
      return {
        documentId: existing.id,
        chunksStored: existing._count.chunks,
        duplicate: true,
        embeddingModel: env.GEMINI_EMBEDDING_MODEL,
      };
    }

    let parsed: Awaited<ReturnType<typeof pdfParse>>;
    try {
      parsed = await pdfParse(buffer);
    } catch {
      throw new AppError(
        400,
        'INVALID_PDF',
        'Uploaded file has an invalid or unreadable PDF structure'
      );
    }
    const extractedText = parsed.text?.trim() || '';
    if (!extractedText) {
      throw new AppError(400, 'EMPTY_PDF_TEXT', 'PDF contains no extractable text');
    }

    const chunks = chunkTextWithOverlap(extractedText, 350, 50);
    if (chunks.length === 0) {
      throw new AppError(400, 'EMPTY_PDF_CHUNKS', 'No text chunks could be produced from PDF');
    }

    if (chunks.length > 250) {
      throw new AppError(
        400,
        'PDF_TOO_LARGE_CHUNKS',
        `PDF produced ${chunks.length} chunks, exceeding the 250-chunk limit for free-tier ingestion`
      );
    }

    const embeddings = await geminiService.embedTexts(chunks, 'RETRIEVAL_DOCUMENT');

    const title =
      params.title?.trim() ||
      (typeof parsed.info?.Title === 'string' && parsed.info.Title.trim()) ||
      params.originalFilename;
    const source = params.source?.trim() || params.originalFilename;

    const stored = await vectorService.storeDocumentWithChunks({
      title,
      source,
      subject: params.subject.trim(),
      originalFilename: params.originalFilename,
      contentChecksum,
      uploadedById: params.uploadedById,
      approvedForRag: params.approvedForRag,
      embeddingModel: env.GEMINI_EMBEDDING_MODEL,
      chunks: chunks.map((chunkText, idx) => ({
        chunkIndex: idx,
        chunkText,
        pageNumber: null,
        metadata: {
          subject: params.subject.trim(),
          totalPages: parsed.numpages ?? null,
          totalChunks: chunks.length,
        },
        embedding: embeddings[idx],
      })),
    });

    return {
      ...stored,
      duplicate: false,
      embeddingModel: env.GEMINI_EMBEDDING_MODEL,
    };
  } finally {
    await fs.unlink(params.filePath).catch(() => undefined);
  }
}
