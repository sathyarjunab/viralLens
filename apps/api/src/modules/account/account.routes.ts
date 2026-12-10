import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { deleteAccountSchema } from '@docchat/shared';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import {
  SESSION_COOKIE,
  currentUser,
  limiter,
  parseBody,
  requireAuth,
} from '../../http/middleware.js';
import { env } from '../../lib/env.js';
import { UnauthorizedError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { userPrefix, type Storage } from '../../lib/storage.js';
import type { AuthService } from '../auth/auth.service.js';
import type { ChatService } from '../chat/chat.service.js';

export function accountRoutes(deps: {
  auth: AuthService;
  storage: Storage;
  chat: ChatService;
}): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/limits', async (req, res) => {
    res.json({
      questionsPerDay: deps.chat.limits.questionsPerDay,
      questionsUsed: await deps.chat.questionsUsed(currentUser(req).id),
      pagesLimit: env.PAGES_PER_USER,
    });
  });

  /**
   * Deletes the account and everything in it: files, documents, vectors, conversations, sessions.
   * Requires the password again so a hijacked session can't wipe an account silently.
   */
  router.delete('/', limiter({ windowMs: 15 * 60 * 1000, limit: 5 }), async (req, res) => {
    const user = currentUser(req);
    const { password } = parseBody(deleteAccountSchema, req.body);
    if (!(await deps.auth.verifyPassword(user.id, password))) {
      throw new UnauthorizedError('Password is incorrect');
    }
    // Rows first (cascades to every user-owned table), then the files.
    await db.delete(users).where(eq(users.id, user.id));
    try {
      await deps.storage.deletePrefix(userPrefix(user.id));
    } catch (err) {
      logger.error({ err, userId: user.id }, 'failed to delete stored files for deleted account');
    }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  });

  return router;
}
