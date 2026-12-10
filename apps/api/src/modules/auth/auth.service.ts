import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { LoginInput, SignupInput, UserDto } from '@docchat/shared';
import { db, type Db } from '../../db/client.js';
import { sessions, users, type User } from '../../db/schema.js';
import { ConflictError, UnauthorizedError } from '../../lib/errors.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;

// OWASP-recommended argon2id parameters (19 MiB, 2 iterations).
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

// Verified against when the email does not exist, so response time does not reveal accounts.
const DUMMY_HASH_PROMISE = hash('not-a-real-password-just-timing', ARGON_OPTS);

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function toUserDto(user: Pick<User, 'id' | 'email' | 'createdAt'>): UserDto {
  return { id: user.id, email: user.email, createdAt: user.createdAt.toISOString() };
}

export interface SessionResult {
  user: UserDto;
  /** Raw token for the cookie. Only its hash is stored. */
  token: string;
  expiresAt: Date;
}

export class AuthService {
  constructor(private readonly database: Db = db) {}

  async signup(input: SignupInput, userAgent?: string): Promise<SessionResult> {
    const existing = await this.database.query.users.findFirst({
      where: eq(users.email, input.email),
      columns: { id: true },
    });
    if (existing)
      throw new ConflictError('An account with this email already exists', 'email_taken');

    const passwordHash = await hash(input.password, ARGON_OPTS);
    const [user] = await this.database
      .insert(users)
      .values({ email: input.email, passwordHash })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!user) throw new ConflictError('An account with this email already exists', 'email_taken');
    return this.createSession(user, userAgent);
  }

  async login(input: LoginInput, userAgent?: string): Promise<SessionResult> {
    const user = await this.database.query.users.findFirst({ where: eq(users.email, input.email) });
    const ok = user
      ? await verify(user.passwordHash, input.password)
      : await verify(await DUMMY_HASH_PROMISE, input.password).then(() => false);
    if (!user || !ok) throw new UnauthorizedError('Email or password is incorrect');
    return this.createSession(user, userAgent);
  }

  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const user = await this.database.query.users.findFirst({ where: eq(users.id, userId) });
    return !!user && (await verify(user.passwordHash, password));
  }

  async createSession(user: User, userAgent?: string): Promise<SessionResult> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await this.database.insert(sessions).values({
      id: hashToken(token),
      userId: user.id,
      userAgent: userAgent?.slice(0, 300),
      expiresAt,
    });
    return { user: toUserDto(user), token, expiresAt };
  }

  /** Resolves a cookie token to its user, sliding the expiry forward at most once a day. */
  async resolveSession(
    token: string,
  ): Promise<{ user: UserDto; sessionId: string; refreshedExpiry?: Date } | null> {
    const sessionId = hashToken(token);
    const rows = await this.database
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date())))
      .limit(1);
    const row = rows[0];
    if (!row) return null;

    let refreshedExpiry: Date | undefined;
    if (Date.now() - row.session.lastSeenAt.getTime() > SESSION_REFRESH_AFTER_MS) {
      refreshedExpiry = new Date(Date.now() + SESSION_TTL_MS);
      await this.database
        .update(sessions)
        .set({ lastSeenAt: new Date(), expiresAt: refreshedExpiry })
        .where(eq(sessions.id, sessionId));
    }
    return { user: toUserDto(row.user), sessionId, refreshedExpiry };
  }

  async logout(sessionId: string): Promise<void> {
    await this.database.delete(sessions).where(eq(sessions.id, sessionId));
  }

  async purgeExpiredSessions(): Promise<number> {
    const deleted = await this.database
      .delete(sessions)
      .where(lt(sessions.expiresAt, new Date()))
      .returning({ id: sessions.id });
    return deleted.length;
  }
}
