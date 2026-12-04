import { describe, expect, it, vi } from "vitest";
import {
  AUTH_SESSION_STORAGE_KEY,
  createAuthSessionStore,
  createChromeSessionStorageAdapter,
  type SessionStorageAdapter,
} from "./chromeSessionStore.js";

function createFakeStorageAdapter() {
  const backing = new Map<string, unknown>();
  const setAccessLevel = vi.fn(
    async (_opts: { accessLevel: "TRUSTED_CONTEXTS" }) => {},
  );

  const adapter: SessionStorageAdapter = {
    async get(keys) {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        if (backing.has(key)) {
          result[key] = backing.get(key);
        }
      }
      return result;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        backing.set(k, v);
      }
    },
    async remove(keys) {
      for (const key of keys) {
        backing.delete(key);
      }
    },
    setAccessLevel,
  };

  return { adapter, backing, setAccessLevel };
}

describe("AuthSessionStore", () => {
  it("enforces TRUSTED_CONTEXTS access level and persists valid sessions", async () => {
    const { adapter, setAccessLevel } = createFakeStorageAdapter();
    let currentTime = 1_000_000;
    const store = createAuthSessionStore(adapter, () => currentTime);

    await store.save({
      token: "id-token-value",
      idToken: "id-token-value",
      email: "dev@example.com",
      expiresAt: currentTime + 60_000,
    });

    expect(setAccessLevel).toHaveBeenCalledWith({
      accessLevel: "TRUSTED_CONTEXTS",
    });

    const loaded = await store.load();
    expect(loaded).toEqual({
      token: "id-token-value",
      idToken: "id-token-value",
      email: "dev@example.com",
      expiresAt: currentTime + 60_000,
    });

    currentTime += 60_000;
    expect(await store.load()).toBeNull();
  });

  it("clears malformed stored payloads", async () => {
    const { adapter, backing } = createFakeStorageAdapter();
    backing.set(AUTH_SESSION_STORAGE_KEY, { invalid: true });
    const store = createAuthSessionStore(adapter, () => 1000);

    expect(await store.load()).toBeNull();
    expect(backing.has(AUTH_SESSION_STORAGE_KEY)).toBe(false);
  });

  it("fails closed when chrome.storage.session is unavailable", () => {
    expect(() => createChromeSessionStorageAdapter()).toThrow(
      /chrome\.storage\.session is unavailable/,
    );
  });
});
