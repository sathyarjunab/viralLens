import './http/types.js';
import cookieParser from 'cookie-parser';
import express, { type Express, type Router } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { sql } from 'drizzle-orm';
import { db } from './db/client.js';
import {
  errorHandler,
  notFoundHandler,
  originCheck,
  requestId,
  sessionLoader,
} from './http/middleware.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';

export interface AppDeps {
  auth: AuthService;
  /** Feature routers mounted under /api once auth is resolved. */
  routes?: Record<string, Router>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id ?? 'unknown',
      // Log method, path and status only — never bodies or query strings (may contain user text).
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/healthz' || req.url === '/readyz' },
    }),
  );
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/readyz', async (_req, res) => {
    try {
      await db.execute(sql`select 1`);
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  const api = express.Router();
  api.use(originCheck);
  api.use(sessionLoader(deps.auth));
  api.use('/auth', authRoutes(deps.auth));
  for (const [prefix, router] of Object.entries(deps.routes ?? {})) {
    api.use(prefix, router);
  }
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
