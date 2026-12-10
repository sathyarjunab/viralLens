import { Router } from 'express';
import {
  askSchema,
  createConversationSchema,
  updateConversationSchema,
  type ChatStreamEvent,
} from '@docchat/shared';
import {
  currentUser,
  limiter,
  parseBody,
  parseUuidParam,
  requireAuth,
} from '../../http/middleware.js';
import { AppError } from '../../lib/errors.js';
import type { ChatService } from './chat.service.js';

export function chatRoutes(chat: ChatService): Router {
  const router = Router();
  router.use(requireAuth);

  const askLimiter = limiter({
    windowMs: 60 * 1000,
    limit: 12,
    keyGenerator: (req) => req.user?.id ?? 'anon',
  });

  router.get('/', async (req, res) => {
    res.json({ conversations: await chat.list(currentUser(req).id) });
  });

  router.post('/', async (req, res) => {
    const input = parseBody(createConversationSchema, req.body);
    res.status(201).json({ conversation: await chat.create(currentUser(req).id, input) });
  });

  router.get('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Conversation');
    res.json({ conversation: await chat.get(currentUser(req).id, id) });
  });

  router.patch('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Conversation');
    const input = parseBody(updateConversationSchema, req.body);
    res.json({ conversation: await chat.update(currentUser(req).id, id, input) });
  });

  router.delete('/:id', async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Conversation');
    await chat.delete(currentUser(req).id, id);
    res.status(204).end();
  });

  /**
   * Ask a question. Responds with Server-Sent Events:
   * user_message → status* → delta* → done (or error).
   * Validation, auth and quota errors are returned as normal JSON before the stream starts.
   */
  router.post('/:id/messages', askLimiter, async (req, res) => {
    const id = parseUuidParam(req.params.id, 'Conversation');
    const { question } = parseBody(askSchema, req.body);
    const userId = currentUser(req).id;

    const controller = new AbortController();
    let started = false;
    const send = (event: ChatStreamEvent) => {
      if (!started) {
        started = true;
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const heartbeat = setInterval(() => {
      if (started && !res.writableEnded) res.write(': keep-alive\n\n');
    }, 15_000);

    try {
      const message = await chat.ask(
        userId,
        id,
        question,
        (e) => send(e as ChatStreamEvent),
        controller.signal,
      );
      send({ type: 'done', message });
      res.end();
    } catch (err) {
      if (!started) throw err; // handled by the JSON error middleware
      const message =
        err instanceof AppError ? err.message : 'Something went wrong. Please try again.';
      send({ type: 'error', error: message });
      res.end();
    } finally {
      clearInterval(heartbeat);
    }
  });

  return router;
}
