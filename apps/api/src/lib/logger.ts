import { pino } from 'pino';
import { env } from './env.js';

/**
 * Structured logger. Document text must never reach logs: we only log ids and counts, and
 * redact anything that could carry user content or credentials as a safety net.
 */
export const logger = pino({
  level: env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : 'info'),
  base: { service: process.env.SERVICE_NAME ?? 'api' },
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.content',
      '*.text',
      '*.question',
      '*.excerpt',
      '*.apiKey',
    ],
    censor: '[redacted]',
  },
  ...(env.NODE_ENV === 'development'
    ? { transport: { target: 'pino-pretty', options: { colorize: true, singleLine: true } } }
    : {}),
});

export type Logger = typeof logger;
