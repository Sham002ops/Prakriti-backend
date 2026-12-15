import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';

export interface ChunkInsertInput {
  chunkIndex: number;
  chunkText: string;
  pageNumber?: number | null;
  metadata?: Record<string, unknown>;
  embedding: number[];
}

export interface SearchChunkResult {
  id: string;
  documentId: string;
  documentTitle: string;
  documentSource: string;
  subject: string;
  chunkIndex: number;
  pageNumber: number | null;
  chunkText: string;
  metadata: unknown;
  similarity: number;
}

export function validateVectorDimensions(vector: number[], expectedDims = env.EMBEDDING_DIMENSIONS): void {
  if (!Array.isArray(vector) || vector.length !== expectedDims) {
    throw new AppError(
      400,
      'INVALID_VECTOR_DIMENSIONS',
      `Vector must contain exactly ${expectedDims} dimensions, received ${Array.isArray(vector) ? vector.length : 0}`
    );
  }
  for (let i = 0; i < vector.length; i += 1) {
    if (!Number.isFinite(vector[i])) {
      throw new AppError(400, 'INVALID_VECTOR_VALUE', `Vector contains non-finite value at index ${i}`);
    }
  }
}

export function toPgVectorLiteral(vector: number[], expectedDims = env.EMBEDDING_DIMENSIONS): string {
  validateVectorDimensions(vector, expectedDims);
  return `[${vector.join(',')}]`;
}

export class VectorService {
  async findDocumentByChecksum(checksum: string) {
    return prisma.document.findUnique({
      where: { contentChecksum: checksum },
      include: { _count: { select: { chunks: true } } },
    });
  }

  async storeDocumentWithChunks(params: {
    title: string;
    source: string;
    subject: string;
    originalFilename: string;
    contentChecksum: string;
    uploadedById: string;
    approvedForRag: boolean;
    embeddingModel: string;
    chunks: ChunkInsertInput[];
  }): Promise<{ documentId: string; chunksStored: number }> {
    for (const chunk of params.chunks) {
      validateVectorDimensions(chunk.embedding);
    }

    const result = await prisma.$transaction(async (tx) => {
      const doc = await tx.document.create({
        data: {
          title: params.title,
          source: params.source,
          subject: params.subject,
          originalFilename: params.originalFilename,
          contentChecksum: params.contentChecksum,
          status: 'PROCESSING',
          approvedForRag: params.approvedForRag,
          uploadedById: params.uploadedById,
        },
      });

      for (const chunk of params.chunks) {
        const chunkId = crypto.randomUUID();
        const vectorLiteral = toPgVectorLiteral(chunk.embedding);
        const metadataJson = JSON.stringify(chunk.metadata ?? {});

        await tx.$executeRaw`
          INSERT INTO "document_chunks" (
            "id",
            "document_id",
            "chunk_text",
            "chunk_index",
            "page_number",
            "metadata",
            "embedding",
            "embedding_model",
            "created_at"
          )
          VALUES (
            ${chunkId},
            ${doc.id},
            ${chunk.chunkText},
            ${chunk.chunkIndex},
            ${chunk.pageNumber ?? null},
            ${metadataJson}::jsonb,
            ${vectorLiteral}::vector,
            ${params.embeddingModel},
            NOW()
          )
        `;
      }

      await tx.document.update({
        where: { id: doc.id },
        data: { status: 'COMPLETED' },
      });

      return { documentId: doc.id, chunksStored: params.chunks.length };
    });

    return result;
  }

  async similaritySearch(
    queryEmbedding: number[],
    options: {
      limit?: number;
      minSimilarity?: number;
      subject?: string;
      approvedOnly?: boolean;
    } = {}
  ): Promise<SearchChunkResult[]> {
    const vectorLiteral = toPgVectorLiteral(queryEmbedding);
    const limit = Math.min(Math.max(options.limit ?? 6, 1), 25);
    const minSimilarity = options.minSimilarity ?? 0.35;
    const approvedOnly = options.approvedOnly ?? true;
    const subjectFilter = options.subject?.trim();

    const approvedClause = approvedOnly
      ? Prisma.sql`AND d."approved_for_rag" = true`
      : Prisma.empty;
    const subjectClause = subjectFilter
      ? Prisma.sql`AND d."subject" = ${subjectFilter}`
      : Prisma.empty;

    const rows = await prisma.$queryRaw<SearchChunkResult[]>`
      SELECT
        dc."id",
        dc."document_id" AS "documentId",
        d."title" AS "documentTitle",
        d."source" AS "documentSource",
        d."subject",
        dc."chunk_index" AS "chunkIndex",
        dc."page_number" AS "pageNumber",
        dc."chunk_text" AS "chunkText",
        dc."metadata",
        (1 - (dc."embedding" <=> ${vectorLiteral}::vector))::float8 AS "similarity"
      FROM "document_chunks" dc
      INNER JOIN "documents" d ON d."id" = dc."document_id"
      WHERE dc."embedding" IS NOT NULL
        AND d."status" = 'COMPLETED'
        ${approvedClause}
        ${subjectClause}
        AND (1 - (dc."embedding" <=> ${vectorLiteral}::vector)) >= ${minSimilarity}
      ORDER BY dc."embedding" <=> ${vectorLiteral}::vector ASC
      LIMIT ${limit}
    `;

    return rows;
  }

  async searchBySubject(subject: string, limit = 10, approvedOnly = true) {
    return prisma.documentChunk.findMany({
      where: {
        document: {
          subject: { equals: subject, mode: 'insensitive' },
          status: 'COMPLETED',
          ...(approvedOnly ? { approvedForRag: true } : {}),
        },
      },
      select: {
        id: true,
        documentId: true,
        chunkIndex: true,
        pageNumber: true,
        chunkText: true,
        metadata: true,
        document: {
          select: {
            title: true,
            source: true,
            subject: true,
          },
        },
      },
      take: Math.min(Math.max(limit, 1), 25),
      orderBy: [{ documentId: 'asc' }, { chunkIndex: 'asc' }],
    });
  }
}

export const vectorService = new VectorService();
