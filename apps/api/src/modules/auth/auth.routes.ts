import { Router } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { loginSchema, signupSchema } from '@docchat/shared';
import {
  SESSION_COOKIE,
  currentUser,
  limiter,
  parseBody,
  requireAuth,
  sessionCookieOptions,
} from '../../http/middleware.js';
import type { AuthService } from './auth.service.js';

export function authRoutes(auth: AuthService): Router {
  const router = Router();

  const signupLimiter = limiter({ windowMs: 60 * 60 * 1000, limit: 10 });
  const loginLimiter = limiter({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    // Per IP + email so one attacker can't lock everyone out, and one account can't be brute-forced.
    keyGenerator: (req) =>
      `${ipKeyGenerator(req.ip ?? 'unknown')}:${String(req.body?.email ?? '')
        .toLowerCase()
        .slice(0, 254)}`,
  });

  router.post('/signup', signupLimiter, async (req, res) => {
    const input = parseBody(signupSchema, req.body);
    const session = await auth.signup(input, req.header('user-agent'));
    res.cookie(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
    res.status(201).json({ user: session.user });
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const input = parseBody(loginSchema, req.body);
    const session = await auth.login(input, req.header('user-agent'));
    res.cookie(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
    res.json({ user: session.user });
  });

  router.post('/logout', async (req, res) => {
    if (req.sessionId) await auth.logout(req.sessionId);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: currentUser(req) });
  });

  return router;
}
