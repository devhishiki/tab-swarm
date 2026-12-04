import { z } from "zod";

export const AUTH_SESSION_STORAGE_KEY = "tab_swarm_auth_session";

export const AuthSessionSchema = z.strictObject({
  token: z.string().min(1),
  idToken: z.string().min(1),
  accessToken: z.string().min(1).optional(),
  email: z.email(),
  expiresAt: z.number().int().positive(),
});

export type AuthSession = z.infer<typeof AuthSessionSchema>;

export interface SessionStorageAdapter {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
  setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void>;
}

/**
 * Wraps `chrome.storage.session` restricted to `TRUSTED_CONTEXTS`.
 * Fails closed if `chrome.storage.session` is unavailable; never falls back to
 * web storage.
 */
export function createChromeSessionStorageAdapter(): SessionStorageAdapter {
  const sessionArea = globalThis.chrome?.storage?.session;
  if (!sessionArea) {
    throw new Error(
      "chrome.storage.session is unavailable; cannot persist auth tokens safely.",
    );
  }

  return {
    get: (keys) => sessionArea.get(keys),
    set: (items) => sessionArea.set(items),
    remove: (keys) => sessionArea.remove(keys),
    setAccessLevel: (options) =>
      typeof sessionArea.setAccessLevel === "function"
        ? sessionArea.setAccessLevel(options)
        : Promise.resolve(),
  };
}

export interface AuthSessionStore {
  save(session: AuthSession): Promise<void>;
  load(): Promise<AuthSession | null>;
  clear(): Promise<void>;
}

export function createAuthSessionStore(
  adapter: SessionStorageAdapter,
  now: () => number = () => Date.now(),
): AuthSessionStore {
  let accessLevelConfigured = false;

  async function ensureTrustedContextsOnly(): Promise<void> {
    if (!accessLevelConfigured && adapter.setAccessLevel) {
      await adapter.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      accessLevelConfigured = true;
    }
  }

  return {
    async save(session: AuthSession): Promise<void> {
      const validated = AuthSessionSchema.parse(session);
      await ensureTrustedContextsOnly();
      await adapter.set({ [AUTH_SESSION_STORAGE_KEY]: validated });
    },

    async load(): Promise<AuthSession | null> {
      await ensureTrustedContextsOnly();
      const rawMap = await adapter.get([AUTH_SESSION_STORAGE_KEY]);
      const raw = rawMap[AUTH_SESSION_STORAGE_KEY];
      if (raw === undefined) {
        return null;
      }

      const parsed = AuthSessionSchema.safeParse(raw);
      if (!parsed.success || parsed.data.expiresAt <= now()) {
        await adapter.remove([AUTH_SESSION_STORAGE_KEY]);
        return null;
      }

      return parsed.data;
    },

    async clear(): Promise<void> {
      await ensureTrustedContextsOnly();
      await adapter.remove([AUTH_SESSION_STORAGE_KEY]);
    },
  };
}
