import type { AppDeps } from './app.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createStorage, type Storage } from './lib/storage.js';

export interface Container {
  auth: AuthService;
  storage: Storage;
  appDeps: AppDeps;
  close(): Promise<void>;
}

/** Wires services together. `role` decides whether this process serves HTTP or runs ingestion jobs. */
export async function buildContainer(_opts: { role: 'api' | 'worker' }): Promise<Container> {
  const auth = new AuthService();
  const storage = await createStorage();
  return {
    auth,
    storage,
    appDeps: { auth, routes: {} },
    async close() {},
  };
}
