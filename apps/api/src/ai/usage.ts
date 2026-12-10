import { gte, sql } from 'drizzle-orm';
import { db as defaultDb, type Db } from '../db/client.js';
import { usageEvents } from '../db/schema.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { ServiceUnavailableError } from '../lib/errors.js';
import { estimateCostUsd } from './pricing.js';

export interface UsageRecord {
  userId: string | null;
  kind: 'embedding' | 'answer' | 'rewrite' | 'overview' | 'vision';
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** Records token usage (no content) and enforces the deployment-wide daily spend cap. */
export class UsageTracker {
  private cachedSpend: { value: number; at: number } | null = null;

  constructor(private readonly db: Db = defaultDb) {}

  async record(u: UsageRecord): Promise<void> {
    try {
      await this.db.insert(usageEvents).values({
        userId: u.userId,
        kind: u.kind,
        model: u.model,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        costUsd: estimateCostUsd(u.model, u.inputTokens, u.outputTokens).toFixed(6),
      });
      this.cachedSpend = null;
    } catch (err) {
      logger.warn({ err }, 'failed to record usage');
    }
  }

  async spentTodayUsd(): Promise<number> {
    if (this.cachedSpend && Date.now() - this.cachedSpend.at < 10_000)
      return this.cachedSpend.value;
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    const [row] = await this.db
      .select({ total: sql<string>`coalesce(sum(${usageEvents.costUsd}), 0)` })
      .from(usageEvents)
      .where(gte(usageEvents.createdAt, since));
    const value = Number(row?.total ?? 0);
    this.cachedSpend = { value, at: Date.now() };
    return value;
  }

  /** Throws once today's estimated spend reaches the cap, protecting a public demo's API budget. */
  async assertWithinBudget(): Promise<void> {
    if ((await this.spentTodayUsd()) >= env.DAILY_SPEND_LIMIT_USD) {
      throw new ServiceUnavailableError(
        'This demo has reached its daily AI usage limit. Please try again tomorrow.',
      );
    }
  }
}
