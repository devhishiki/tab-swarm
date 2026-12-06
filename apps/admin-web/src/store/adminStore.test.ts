// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64UrlEncode } from "../auth/pkce.js";
import type { AdminWebConfig } from "../config.js";
import { createAdminStore } from "./adminStore.js";

function encodeSegment(value: Record<string, unknown>): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  return `${encodeSegment({ alg: "RS256", typ: "JWT" })}.${encodeSegment(payload)}.sig`;
}

const testConfig: AdminWebConfig = {
  signalingApiUrl: "https://signal.example.com",
  extensionId: "abcdefghijklmnopabcdefghijklmnop",
  extensionWebstoreUrl: "",
  oidc: {
    authorizationEndpoint: "https://idp.example.com/auth",
    tokenEndpoint: "https://idp.example.com/token",
    clientId: "admin-client",
    redirectUri: "https://admin.example.com/",
    issuer: "https://idp.example.com",
    hostedDomain: "example.com",
    scope: "openid email profile",
    allowedAlgs: ["RS256"],
  },
};

describe("createAdminStore", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it("completes OIDC PKCE login holding JWT strictly in memory", async () => {
    let now = 1_700_000_000_000;
    let openedUrl = "";
    const fakePopup = { close: vi.fn() } as unknown as Window;

    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === testConfig.oidc.tokenEndpoint) {
        const parsedAuth = new URL(openedUrl);
        const nonce = parsedAuth.searchParams.get("nonce");
        const idToken = makeFakeJwt({
          email: "admin@example.com",
          email_verified: true,
          exp: Math.floor(now / 1000) + 120,
          nonce,
          iss: testConfig.oidc.issuer,
          aud: testConfig.oidc.clientId,
          hd: testConfig.oidc.hostedDomain,
          role: "admin",
        });
        return new Response(JSON.stringify({ id_token: idToken }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ rooms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const store = createAdminStore({
      config: testConfig,
      fetchImpl: fakeFetch,
      nowMs: () => now,
      openAuthPopup: (url) => {
        openedUrl = url;
        return fakePopup;
      },
      pkceFactory: async () => ({
        codeVerifier: "v".repeat(43),
        codeChallenge: "c".repeat(43),
        codeChallengeMethod: "S256",
      }),
      randomToken: (() => {
        let count = 0;
        return () => {
          count += 1;
          return `tok-${count}-${"x".repeat(20)}`;
        };
      })(),
    });

    await store.getState().beginLogin();
    expect(store.getState().authStatus).toBe("signing-in");

    const parsedAuth = new URL(openedUrl);
    const state = parsedAuth.searchParams.get("state") ?? "";
    expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");

    await store.getState().completeLoginCallback({ code: "code-1", state });

    expect(store.getState().authStatus).toBe("authenticated");
    expect(store.getState().token).toBeTruthy();
    expect(store.getState().user?.email).toBe("admin@example.com");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Token expiry clears in-memory session before API call
    now += 200_000;
    await store.getState().refreshRooms();
    expect(store.getState().token).toBeNull();
    expect(store.getState().authStatus).toBe("error");
    expect(store.getState().authError).toContain("expired");
  });

  it("rejects mismatched state or blocked popups", async () => {
    const blockedStore = createAdminStore({
      config: testConfig,
      openAuthPopup: () => null,
    });
    await blockedStore.getState().beginLogin();
    expect(blockedStore.getState().authStatus).toBe("error");
    expect(blockedStore.getState().authError).toContain("blocked");

    const store = createAdminStore({
      config: testConfig,
      openAuthPopup: () => ({}) as Window,
    });
    await store.getState().beginLogin();
    await store.getState().completeLoginCallback({
      code: "abc",
      state: "wrong-state",
    });
    expect(store.getState().authStatus).toBe("error");
    expect(store.getState().token).toBeNull();
    expect(store.getState().authError).toContain("state mismatch");
  });

  it("surfaces explicit error states when rooms or allowlist API calls fail", async () => {
    const now = 1_700_000_000_000;
    const roomId = "550e8400-e29b-41d4-a716-446655440000";
    let failRooms = true;

    const fakeFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === testConfig.oidc.tokenEndpoint) {
          return new Response(
            JSON.stringify({
              id_token: makeFakeJwt({
                email: "admin@example.com",
                email_verified: true,
                exp: Math.floor(now / 1000) + 600,
                nonce: "fixed-token",
                iss: testConfig.oidc.issuer,
                aud: testConfig.oidc.clientId,
                hd: testConfig.oidc.hostedDomain,
              }),
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/rooms") && init?.method === "GET") {
          if (failRooms) {
            return new Response(JSON.stringify({ message: "Backend down" }), {
              status: 503,
            });
          }
          return new Response(
            JSON.stringify({ rooms: [{ roomId, hostEmail: "h@example.com" }] }),
            { status: 200 },
          );
        }
        if (url.endsWith(`/api/rooms/${roomId}`) && init?.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/api/allowlist") && init?.method === "GET") {
          return new Response(JSON.stringify({ allowlist: [] }), {
            status: 200,
          });
        }
        if (url.endsWith("/api/allowlist") && init?.method === "POST") {
          return new Response(JSON.stringify({ email: "guest@example.com" }), {
            status: 201,
          });
        }
        if (
          url.endsWith("/api/allowlist/guest%40example.com") &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const store = createAdminStore({
      config: testConfig,
      fetchImpl: fakeFetch,
      nowMs: () => now,
      openAuthPopup: () => ({}) as Window,
      randomToken: () => "fixed-token",
    });

    await store.getState().beginLogin();
    await store
      .getState()
      .completeLoginCallback({ code: "ok", state: "fixed-token" });

    await store.getState().refreshRooms();
    expect(store.getState().roomsStatus).toBe("error");
    expect(store.getState().roomsError).toBe("Backend down");
    expect(store.getState().rooms).toEqual([]);

    failRooms = false;
    await store.getState().refreshRooms();
    expect(store.getState().roomsStatus).toBe("loaded");
    expect(store.getState().rooms).toHaveLength(1);

    await store.getState().revokeRoom(roomId);
    expect(store.getState().rooms).toEqual([]);

    await store.getState().refreshAllowlist();
    expect(store.getState().allowlistStatus).toBe("loaded");
    expect(store.getState().allowlist).toEqual([]);

    expect(await store.getState().addAllowlistEmail("guest@example.com")).toBe(
      true,
    );
    expect(store.getState().allowlist).toEqual([
      { email: "guest@example.com" },
    ]);

    await store.getState().removeAllowlistEmail("guest@example.com");
    expect(store.getState().allowlist).toEqual([]);
  });

  it("deduplicates concurrent and repeated completeLoginCallback calls for a single-use authorization code", async () => {
    const now = 1_700_000_000_000;
    let openedUrl = "";
    const consumedCodes = new Set<string>();
    let tokenRequestCount = 0;

    const fakeFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === testConfig.oidc.tokenEndpoint) {
          tokenRequestCount += 1;
          const params = new URLSearchParams(String(init?.body ?? ""));
          const code = params.get("code") ?? "";
          if (consumedCodes.has(code)) {
            return new Response(JSON.stringify({ error: "invalid_grant" }), {
              status: 400,
            });
          }
          consumedCodes.add(code);
          const nonce = new URL(openedUrl).searchParams.get("nonce");
          const idToken = makeFakeJwt({
            email: "admin@example.com",
            email_verified: true,
            exp: Math.floor(now / 1000) + 300,
            nonce,
            iss: testConfig.oidc.issuer,
            aud: testConfig.oidc.clientId,
            hd: testConfig.oidc.hostedDomain,
            role: "admin",
          });
          return new Response(JSON.stringify({ id_token: idToken }), {
            status: 200,
          });
        }
        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const store = createAdminStore({
      config: testConfig,
      fetchImpl: fakeFetch,
      nowMs: () => now,
      openAuthPopup: (url) => {
        openedUrl = url;
        return {} as Window;
      },
    });

    await store.getState().beginLogin();
    const state = new URL(openedUrl).searchParams.get("state") ?? "";

    await Promise.all([
      store.getState().completeLoginCallback({ code: "one-time-code", state }),
      store.getState().completeLoginCallback({ code: "one-time-code", state }),
    ]);
    await store
      .getState()
      .completeLoginCallback({ code: "one-time-code", state });

    expect(tokenRequestCount).toBe(1);
    expect(store.getState().authStatus).toBe("authenticated");
    expect(store.getState().authError).toBeNull();
    expect(store.getState().user?.email).toBe("admin@example.com");
  });
});
