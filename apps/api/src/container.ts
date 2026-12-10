import { OfflineAi } from './ai/offline.js';
import { OpenAiClient, type Ai } from './ai/openai.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { UsageTracker } from './ai/usage.js';
import type { AppDeps } from './app.js';
import { IngestService } from './ingest/ingest.service.js';
import { PgBossQueue } from './lib/queue.js';
import { createStorage, type Storage } from './lib/storage.js';
import { AuthService } from './modules/auth/auth.service.js';
import { accountRoutes } from './modules/account/account.routes.js';
import { chatRoutes } from './modules/chat/chat.routes.js';
import { ChatService } from './modules/chat/chat.service.js';
import { documentsRoutes } from './modules/documents/documents.routes.js';
import { DocumentsService } from './modules/documents/documents.service.js';

export interface Container {
  auth: AuthService;
  storage: Storage;
  ai: Ai;
  usage: UsageTracker;
  queue: PgBossQueue;
  documents: DocumentsService;
  ingest: IngestService;
  chat: ChatService;
  appDeps: AppDeps;
  close(): Promise<void>;
}

/** Wires services together. The API and the worker share this; only the worker consumes jobs. */
export async function buildContainer(_opts: { role: 'api' | 'worker' }): Promise<Container> {
  const auth = new AuthService();
  const storage = await createStorage();
  const usage = new UsageTracker();
  const ai: Ai = env.AI_PROVIDER === 'offline' ? new OfflineAi() : new OpenAiClient(usage);
  if (env.AI_PROVIDER === 'offline')
    logger.warn('Using the OFFLINE stand-in model: answers are extractive and for testing only');
  const queue = new PgBossQueue();
  const documents = new DocumentsService(storage, queue);
  const ingest = new IngestService(storage, ai, usage);
  const chat = new ChatService(ai, usage);

  return {
    auth,
    storage,
    ai,
    usage,
    queue,
    documents,
    ingest,
    chat,
    appDeps: {
      auth,
      routes: {
        '/documents': documentsRoutes(documents),
        '/conversations': chatRoutes(chat),
        '/account': accountRoutes({ auth, storage, chat }),
      },
    },
    async close() {
      await queue.stop();
    },
  };
}
