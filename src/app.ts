import 'dotenv/config';
import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer, Server as HttpServer } from 'http';
import { WebSocketServer } from 'ws';
import { env, getAllowedOrigins, isGeminiConfigured } from './config/env';
import { checkDatabaseReadiness, disconnectPrisma } from './db/prisma';
import routes from './Http/index';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { setupWebSocket } from './ws/wsServer';

export function createApp(): Express {
  const app = express();
  const allowedOrigins = getAllowedOrigins();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = origin.trim().replace(/\/+$/, '');
        if (allowedOrigins.includes(normalized)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  app.use(express.json({ limit: '1mb' }));

  app.get('/', (_req, res) => {
    res.json({
      message: 'Prakriti Backend API',
      status: 'running',
      timestamp: new Date().toISOString(),
    });
  });

  // Liveness endpoint (never calls DB or AI quota)
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness endpoint (checks DB connectivity & config without exposing secrets)
  app.get('/ready', async (_req, res) => {
    const db = await checkDatabaseReadiness();
    const ready = db.connected && db.pgvectorEnabled;

    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'degraded',
      database: {
        configured: db.configured,
        connected: db.connected,
        pgvectorEnabled: db.pgvectorEnabled,
      },
      ai: {
        configured: isGeminiConfigured(),
        chatModel: env.GEMINI_CHAT_MODEL,
        embeddingModel: env.GEMINI_EMBEDDING_MODEL,
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export function startServer(): {
  app: Express;
  server: HttpServer;
  wss: WebSocketServer;
} {
  const app = createApp();
  const server = createServer(app);
  const wss = setupWebSocket(server);

  server.listen(env.PORT, env.HOST, () => {
    console.log(`Server listening on http://${env.HOST}:${env.PORT} (${env.NODE_ENV})`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Shutting down gracefully...`);

    for (const client of wss.clients) {
      client.close(1001, 'Server shutting down');
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    await disconnectPrisma();
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  return { app, server, wss };
}

if (require.main === module) {
  startServer();
}
