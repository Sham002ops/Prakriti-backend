import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

process.env.NODE_ENV = 'test';
process.env.JWT_PASSWORD = 'vitest_super_secret_jwt_key_32_chars_min';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.FRONTEND_ORIGINS = 'http://localhost:5173';

const mockPrisma = vi.hoisted(() => ({
  wsTicket: {
    deleteMany: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  conversation: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  message: {
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  $disconnect: vi.fn(),
}));

vi.mock('../src/db/prisma', () => ({
  prisma: mockPrisma,
  checkDatabaseReadiness: vi.fn(async () => ({
    configured: true,
    connected: true,
    pgvectorEnabled: true,
  })),
  disconnectPrisma: vi.fn(async () => undefined),
}));

import { createServer, Server } from 'http';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { ragService } from '../src/services/ragService';
import { setupWebSocket } from '../src/ws/wsServer';

describe('WebSocket Streaming & Single-Use Ticket Security', () => {
  let server: Server;
  let wsBaseUrl: string;

  beforeAll(async () => {
    const app = createApp();
    server = createServer(app);
    setupWebSocket(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    env.GEMINI_API_KEY = 'test-gemini-key';
  });

  it('rejects connections without a valid ticket', async () => {
    const messages: Array<{ type: string; error?: string }> = [];
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}`);
      ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
      ws.on('close', () => resolve());
    });
    expect(messages[0]?.type).toBe('error');
    expect(messages[0]?.error).toMatch(/Missing authentication ticket/);
  });

  it('rejects disallowed browser Origin headers', async () => {
    const messages: Array<{ type: string; error?: string }> = [];
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}?ticket=${'a'.repeat(64)}`, {
        origin: 'https://evil-site.example.com',
      });
      ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
      ws.on('close', () => resolve());
    });
    expect(messages[0]?.error).toMatch(/Origin not allowed/);
  });

  it('streams Gemini/RAG parts and persists conversation + messages in PostgreSQL', async () => {
    const rawTicket = 'b'.repeat(64);
    mockPrisma.wsTicket.findUnique.mockResolvedValueOnce({
      id: 'wt-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'user-1', role: 'USER' },
    });
    mockPrisma.wsTicket.updateMany.mockResolvedValueOnce({ count: 1 });

    mockPrisma.conversation.create.mockResolvedValueOnce({
      id: '11111111-1111-4111-8111-111111111111',
    });
    mockPrisma.message.findMany.mockResolvedValueOnce([]);
    mockPrisma.message.create
      .mockResolvedValueOnce({ id: 'msg-user-1' })
      .mockResolvedValueOnce({ id: 'msg-bot-1' });
    mockPrisma.message.update.mockResolvedValueOnce({ id: 'msg-bot-1' });
    mockPrisma.conversation.update.mockResolvedValueOnce({
      id: '11111111-1111-4111-8111-111111111111',
    });

    vi.spyOn(ragService, 'streamGroundedAnswer').mockImplementationOnce(async function* () {
      yield {
        type: 'citations',
        citations: [
          {
            chunkId: 'c1',
            documentId: 'd1',
            title: 'Prakriti Guide',
            source: 'Clinician PDF',
            subject: 'Prakriti',
            chunkIndex: 0,
            pageNumber: 1,
            similarity: 0.88,
          },
        ],
      };
      yield { type: 'part', text: 'Vata ' };
      yield { type: 'part', text: 'prefers warm routines.' };
    });

    const received: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}?ticket=${rawTicket}`, {
        origin: 'http://localhost:5173',
      });
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'prakriti-doubt', question: 'How to balance Vata?' }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        received.push(msg);
        if (msg.type === 'prakriti-answer-complete' || msg.type === 'error') {
          ws.close();
        }
      });
      ws.on('close', () => resolve());
      ws.on('error', reject);
    });

    expect(received).toMatchObject([
      { type: 'prakriti-answer-part', part: 'Vata ' },
      { type: 'prakriti-answer-part', part: 'prefers warm routines.' },
      { type: 'prakriti-answer-complete' },
    ]);
    expect(mockPrisma.message.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'msg-bot-1' },
        data: expect.objectContaining({
          content: 'Vata prefers warm routines.',
          status: 'COMPLETED',
        }),
      })
    );
  });

  it('rejects demo AI prompts once the per-session limit is reached', async () => {
    const rawTicket = 'c'.repeat(64);
    mockPrisma.wsTicket.findUnique.mockResolvedValueOnce({
      id: 'wt-demo-1',
      usedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'demo-p-1',
        role: 'USER',
        isDemo: true,
        demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    mockPrisma.wsTicket.updateMany.mockResolvedValueOnce({ count: 1 });
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'demo-p-1',
      isDemo: true,
      demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      demoAiMessagesUsed: 5,
    });
    mockPrisma.user.updateMany.mockResolvedValueOnce({ count: 0 });

    const received: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}?ticket=${rawTicket}`, {
        origin: 'http://localhost:5173',
      });
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'prakriti-doubt', question: '6th message test' }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        received.push(msg);
        if (msg.type === 'error') {
          ws.close();
        }
      });
      ws.on('close', () => resolve());
      ws.on('error', reject);
    });

    expect(received[0]).toMatchObject({
      type: 'error',
      code: 'DEMO_AI_LIMIT_REACHED',
    });
  });
});
