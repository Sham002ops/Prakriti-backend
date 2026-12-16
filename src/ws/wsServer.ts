import { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { env, getAllowedOrigins, isGeminiConfigured } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { consumeWsTicket } from '../services/authService';
import { ConversationTurn } from '../services/geminiService';
import { RagCitation, ragService } from '../services/ragService';

const MAX_MESSAGE_BYTES = 4096;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_MESSAGES_PER_WINDOW = 15;

const incomingWsMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('prakriti-doubt'),
    question: z.string().trim().min(1).max(2000),
    conversationId: z.string().uuid().optional(),
  }),
  z.object({
    type: z.literal('cancel'),
  }),
]);

function isOriginAllowed(originHeader: string | undefined): boolean {
  if (!originHeader) {
    // Non-browser WS clients (e.g., CLI/tests) do not send an Origin header
    return true;
  }
  const normalized = originHeader.trim().replace(/\/+$/, '');
  return getAllowedOrigins().includes(normalized);
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

const activeUserSockets = new Map<string, Set<WebSocket>>();

export function closeUserWebSockets(userId: string, reason = 'Session access revoked'): void {
  const sockets = activeUserSockets.get(userId);
  if (!sockets) return;
  for (const ws of sockets) {
    sendJson(ws, { type: 'error', error: reason });
    try {
      ws.close(1008, reason);
    } catch {
      // ignore close errors
    }
  }
  activeUserSockets.delete(userId);
}

export function setupWebSocket(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    maxPayload: MAX_MESSAGE_BYTES,
  });

  const activeUserGenerations = new Set<string>();
  const userRateWindows = new Map<string, { count: number; resetAt: number }>();
  let globalDemoHourWindow = { count: 0, resetAt: Date.now() + 60 * 60 * 1000 };

  const consumeGlobalDemoQuota = (): boolean => {
    const now = Date.now();
    if (now >= globalDemoHourWindow.resetAt) {
      globalDemoHourWindow = { count: 1, resetAt: now + 60 * 60 * 1000 };
      return true;
    }
    if (globalDemoHourWindow.count >= env.DEMO_GLOBAL_AI_HOURLY_CAP) {
      return false;
    }
    globalDemoHourWindow.count += 1;
    return true;
  };

  const checkRateLimit = (userId: string): boolean => {
    const now = Date.now();
    const entry = userRateWindows.get(userId);
    if (!entry || now >= entry.resetAt) {
      userRateWindows.set(userId, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    if (entry.count >= MAX_MESSAGES_PER_WINDOW) {
      return false;
    }
    entry.count += 1;
    return true;
  };

  wss.on('connection', (ws, req) => {
    if (!isOriginAllowed(req.headers.origin)) {
      sendJson(ws, { type: 'error', error: 'Origin not allowed' });
      ws.close(1008, 'Origin not allowed');
      return;
    }

    let userId: string | null = null;
    let isDemoUser = false;
    let activeAbortController: AbortController | null = null;

    const authPromise = (async (): Promise<string | null> => {
      try {
        const requestUrl = new URL(req.url || '/', 'http://localhost');
        const ticket = requestUrl.searchParams.get('ticket');

        if (!ticket) {
          sendJson(ws, { type: 'error', error: 'Missing authentication ticket' });
          ws.close(1008, 'Missing authentication ticket');
          return null;
        }

        const claimed = await consumeWsTicket(ticket);
        if (!claimed) {
          sendJson(ws, { type: 'error', error: 'Invalid or expired authentication ticket' });
          ws.close(1008, 'Invalid authentication ticket');
          return null;
        }

        userId = claimed.userId;
        isDemoUser = Boolean(claimed.isDemo);
        const set = activeUserSockets.get(claimed.userId) ?? new Set<WebSocket>();
        set.add(ws);
        activeUserSockets.set(claimed.userId, set);
        return claimed.userId;
      } catch {
        sendJson(ws, { type: 'error', error: 'Authentication failed' });
        ws.close(1011, 'Authentication error');
        return null;
      }
    })();

    const cleanupConnection = () => {
      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }
      if (userId) {
        activeUserGenerations.delete(userId);
        const set = activeUserSockets.get(userId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) activeUserSockets.delete(userId);
        }
      }
    };

    ws.on('close', cleanupConnection);
    ws.on('error', () => {
      cleanupConnection();
    });

    ws.on('message', async (raw) => {
      const authedUserId = await authPromise;
      if (!authedUserId) return;

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw.toString());
      } catch {
        sendJson(ws, { type: 'error', error: 'invalid_json' });
        return;
      }

      const parsedMsg = incomingWsMessageSchema.safeParse(parsedJson);
      if (!parsedMsg.success) {
        sendJson(ws, { type: 'error', error: 'bad_message_shape' });
        return;
      }

      if (parsedMsg.data.type === 'cancel') {
        if (activeAbortController) {
          activeAbortController.abort();
          activeAbortController = null;
        }
        return;
      }

      if (!isGeminiConfigured()) {
        sendJson(ws, {
          type: 'error',
          error: 'AI service is not configured on the server.',
        });
        return;
      }

      if (!checkRateLimit(authedUserId)) {
        sendJson(ws, {
          type: 'error',
          error: 'Rate limit exceeded. Please wait before sending more questions.',
        });
        return;
      }

      if (activeUserGenerations.has(authedUserId)) {
        sendJson(ws, {
          type: 'error',
          error: 'A response is already generating for your session.',
        });
        return;
      }

      const { question, conversationId: requestedConvId } = parsedMsg.data;
      activeUserGenerations.add(authedUserId);
      activeAbortController = new AbortController();
      const abortSignal = activeAbortController.signal;

      let assistantMessageId: string | null = null;
      let fullAnswer = '';
      let citations: RagCitation[] = [];
      let demoAiRemaining: number | undefined;

      try {
        // Enforce demo session expiry + per-session and global demo AI quota caps
        if (isDemoUser) {
          const caller = await prisma.user.findUnique({
            where: { id: authedUserId },
            select: {
              id: true,
              isDemo: true,
              demoExpiresAt: true,
              demoAiMessagesUsed: true,
            },
          });

          if (!caller || !caller.isDemo || !caller.demoExpiresAt || caller.demoExpiresAt <= new Date()) {
            sendJson(ws, {
              type: 'error',
              code: 'DEMO_SESSION_EXPIRED',
              error: 'Demo session has expired. Start a new demo session to continue.',
            });
            return;
          }

          if (!consumeGlobalDemoQuota()) {
            sendJson(ws, {
              type: 'error',
              code: 'DEMO_GLOBAL_AI_CAP',
              error: 'Public demo AI capacity is temporarily busy. Please try again later or sign up for a personal account.',
            });
            return;
          }

          const incremented = await prisma.user.updateMany({
            where: {
              id: caller.id,
              isDemo: true,
              demoAiMessagesUsed: { lt: env.DEMO_AI_MESSAGE_LIMIT },
            },
            data: { demoAiMessagesUsed: { increment: 1 } },
          });

          if (incremented.count !== 1) {
            sendJson(ws, {
              type: 'error',
              code: 'DEMO_AI_LIMIT_REACHED',
              error: `Demo AI limit reached (${env.DEMO_AI_MESSAGE_LIMIT} messages per session). Register a patient account to continue.`,
            });
            return;
          }

          demoAiRemaining = Math.max(
            0,
            env.DEMO_AI_MESSAGE_LIMIT - (caller.demoAiMessagesUsed + 1)
          );
        }

        let conversation = requestedConvId
          ? await prisma.conversation.findFirst({
              where: { id: requestedConvId, userId: authedUserId },
              select: { id: true },
            })
          : null;

        if (requestedConvId && !conversation) {
          sendJson(ws, { type: 'error', error: 'Conversation not found or unauthorized' });
          return;
        }

        if (!conversation) {
          conversation = await prisma.conversation.create({
            data: {
              userId: authedUserId,
              title: question.slice(0, 80),
            },
            select: { id: true },
          });
        }

        const recentMessages = await prisma.message.findMany({
          where: {
            conversationId: conversation.id,
            status: 'COMPLETED',
          },
          orderBy: { createdAt: 'desc' },
          take: 8,
          select: { role: true, content: true },
        });

        const history: ConversationTurn[] = recentMessages
          .reverse()
          .filter((m) => m.role === 'USER' || m.role === 'ASSISTANT')
          .map((m) => ({
            role: m.role === 'USER' ? 'user' : 'model',
            text: m.content,
          }));

        await prisma.message.create({
          data: {
            conversationId: conversation.id,
            role: 'USER',
            content: question,
            status: 'COMPLETED',
          },
        });

        const assistantMsg = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            role: 'ASSISTANT',
            content: '',
            status: 'STREAMING',
          },
          select: { id: true },
        });
        assistantMessageId = assistantMsg.id;

        for await (const event of ragService.streamGroundedAnswer({
          question,
          history,
          signal: abortSignal,
        })) {
          if (event.type === 'citations') {
            citations = event.citations;
          } else {
            fullAnswer += event.text;
            sendJson(ws, {
              type: 'prakriti-answer-part',
              part: event.text,
              conversationId: conversation.id,
            });
          }
        }

        await prisma.$transaction([
          prisma.message.update({
            where: { id: assistantMessageId },
            data: {
              content: fullAnswer || 'No response generated.',
              status: 'COMPLETED',
              citations: citations as unknown as object,
            },
          }),
          prisma.conversation.update({
            where: { id: conversation.id },
            data: { updatedAt: new Date() },
          }),
        ]);

        sendJson(ws, {
          type: 'prakriti-answer-complete',
          conversationId: conversation.id,
          citations,
          ...(demoAiRemaining !== undefined ? { demoAiRemaining } : {}),
        });
      } catch (err) {
        const isCancelled =
          abortSignal.aborted ||
          (err instanceof AppError && err.code === 'AI_REQUEST_CANCELLED');

        if (assistantMessageId) {
          await prisma.message
            .update({
              where: { id: assistantMessageId },
              data: {
                content: fullAnswer,
                status: isCancelled ? 'CANCELLED' : 'FAILED',
              },
            })
            .catch(() => undefined);
        }

        if (!isCancelled) {
          const message =
            err instanceof AppError ? err.message : 'Failed to generate response.';
          sendJson(ws, { type: 'error', error: message });
        }
      } finally {
        activeAbortController = null;
        activeUserGenerations.delete(authedUserId);
      }
    });
  });

  return wss;
}
