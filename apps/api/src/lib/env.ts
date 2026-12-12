import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
    API_PORT: z.coerce.number().int().positive().default(4000),

    /** The least-privilege connection the app runs as (RLS applies). */
    DATABASE_URL: z.string().optional(),
    /** The table owner, for migrations and the job queue. */
    DATABASE_ADMIN_URL: z.string().optional(),
    /**
     * Managed Postgres: instead of DATABASE_URL, give a password and the API creates the
     * least-privilege role `docchat_app` at boot and connects as it (see db/client.ts).
     */
    APP_DB_PASSWORD: z.string().min(16).optional(),
    RUN_MIGRATIONS: bool.default(false),
    /** Also run the ingestion worker inside the API process (single-service deployments). */
    RUN_WORKER: bool.default(false),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),

    OPENAI_API_KEY: z.string().optional(),
    /** 'offline' = deterministic stand-in model for local dev without a key and for E2E tests. */
    AI_PROVIDER: z.enum(['openai', 'offline']).default('openai'),
    /** Escape hatch so the production Docker image can run the offline E2E suite. */
    ALLOW_OFFLINE_AI: z.stringbool().default(false),
    OPENAI_CHAT_MODEL: z.string().default('gpt-6.2-sol'),
    OPENAI_FAST_MODEL: z.string().default('gpt-6-luna'),
    OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),

    WEB_ORIGIN: z.string().default('http://localhost:3000'),
    COOKIE_SECURE: bool.default(false),
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),

    STORAGE_DRIVER: z.enum(['local', 'postgres', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./data/uploads'),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default('auto'),
    S3_ENDPOINT: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),

    QUESTIONS_PER_USER_PER_DAY: z.coerce.number().int().positive().default(150),
    PAGES_PER_USER: z.coerce.number().int().positive().default(3000),
    DAILY_SPEND_LIMIT_USD: z.coerce.number().positive().default(3),
    /** Minimum cosine similarity for retrieval to count as relevant (the refusal gate). */
    RAG_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.25),
    /** Extra searches the model may run per answer, on top of the mandatory first one. */
    RAG_MAX_EXTRA_SEARCHES: z.coerce.number().int().min(0).max(5).default(3),
    /** Max pages per document sent to the vision model (scanned/table-dense pages). */
    VISION_PAGES_PER_DOCUMENT: z.coerce.number().int().min(0).default(40),
  })
  .transform((e) => {
    const DATABASE_URL =
      e.DATABASE_URL ||
      (e.APP_DB_PASSWORD && e.DATABASE_ADMIN_URL
        ? appRoleUrl(e.DATABASE_ADMIN_URL, e.APP_DB_PASSWORD)
        : '');
    return { ...e, DATABASE_URL, DATABASE_ADMIN_URL: e.DATABASE_ADMIN_URL || DATABASE_URL };
  })
  .refine((e) => e.DATABASE_URL, {
    message: 'Set DATABASE_URL, or DATABASE_ADMIN_URL together with APP_DB_PASSWORD',
    path: ['DATABASE_URL'],
  });

export const APP_DB_ROLE = 'docchat_app';

/** The admin connection string with the app role's credentials swapped in. */
function appRoleUrl(adminUrl: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = APP_DB_ROLE;
  url.password = password;
  return url.toString();
}

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    // Fail fast at boot with a readable message instead of a crash deep in a request.
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production' && env.AI_PROVIDER === 'offline' && !env.ALLOW_OFFLINE_AI) {
    throw new Error('AI_PROVIDER=offline is for development and tests only');
  }
  if (env.NODE_ENV === 'production' && env.AI_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required in production');
  }
  if (
    env.STORAGE_DRIVER === 's3' &&
    (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)
  ) {
    throw new Error(
      'STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY',
    );
  }
  return env;
}

export const env: Env = loadEnv();
