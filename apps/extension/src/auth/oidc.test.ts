import { describe, expect, it, vi } from "vitest";
import type { OidcConfig } from "../config.js";
import {
  createAuthSessionStore,
  type SessionStorageAdapter,
} from "./chromeSessionStore.js";
import {
  buildAuthorizationUrl,
  OidcAuthError,
  parseAuthorizationCallback,
  signInWithOidcPkce,
} from "./oidc.js";

function encodeBase64UrlJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = encodeBase64UrlJson({ alg: "RS256", typ: "JWT" });
  const body = encodeBase64UrlJson(payload);
  return `${header}.${body}.fake-signature`;
}

function createMemorySessionAdapter(): SessionStorageAdapter {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      for (const k of keys) {
        store.delete(k);
      }
    },
    async setAccessLevel() {},
  };
}

const OIDC_CONFIG: OidcConfig = {
  authorizationEndpoint: "https://idp.example.com/authorize",
  tokenEndpoint: "https://idp.example.com/token",
  clientId: "tab-swarm-ext-client",
  scope: "openid email profile",
};

describe("OIDC PKCE flow", () => {
  it("builds authorization URL with PKCE S256, state, and nonce", () => {
    const url = buildAuthorizationUrl({
      config: OIDC_CONFIG,
      redirectUri: "https://ext-id.chromiumapp.org/oidc",
      codeChallenge: "challenge-123",
      state: "state-abc",
      nonce: "nonce-xyz",
    });

    const parsed = new URL(url);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("code_challenge")).toBe("challenge-123");
    expect(parsed.searchParams.get("state")).toBe("state-abc");
    expect(parsed.searchParams.get("nonce")).toBe("nonce-xyz");
  });

  it("validates callback state and rejects mismatches or OIDC errors", () => {
    expect(
      parseAuthorizationCallback(
        "https://ext.chromiumapp.org/oidc?code=auth-code&state=s1",
        "s1",
      ),
    ).toEqual({ code: "auth-code" });

    expect(() =>
      parseAuthorizationCallback(
        "https://ext.chromiumapp.org/oidc?code=auth-code&state=wrong",
        "s1",
      ),
    ).toThrow(OidcAuthError);

    expect(() =>
      parseAuthorizationCallback(
        "https://ext.chromiumapp.org/oidc?error=access_denied&state=s1",
        "s1",
      ),
    ).toThrow(/access_denied/);
  });

  it("completes Authorization Code + PKCE sign-in and stores verified session", async () => {
    const sessionStore = createAuthSessionStore(
      createMemorySessionAdapter(),
      () => 1_700_000_000_000,
    );

    let capturedNonce = "";
    let capturedVerifier = "";

    const launchWebAuthFlow = vi.fn(
      async ({ url }: { url: string; interactive: boolean }) => {
        const authUrl = new URL(url);
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
        capturedNonce = authUrl.searchParams.get("nonce") ?? "";
        const state = authUrl.searchParams.get("state") ?? "";
        return `https://ext.chromiumapp.org/oidc?code=code-999&state=${encodeURIComponent(state)}`;
      },
    );

    const fetchFn = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const form = new URLSearchParams(String(init?.body ?? ""));
        expect(form.get("grant_type")).toBe("authorization_code");
        expect(form.get("code")).toBe("code-999");
        capturedVerifier = form.get("code_verifier") ?? "";
        expect(capturedVerifier.length).toBeGreaterThanOrEqual(43);

        const idToken = makeFakeJwt({
          email: "alice@example.com",
          nonce: capturedNonce,
          exp: 1_700_003_600,
        });

        return new Response(
          JSON.stringify({
            id_token: idToken,
            access_token: "access-123",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    ) as unknown as typeof fetch;

    const session = await signInWithOidcPkce({
      config: OIDC_CONFIG,
      redirectUri: "https://ext.chromiumapp.org/oidc",
      launchWebAuthFlow,
      sessionStore,
      fetchFn,
      now: () => 1_700_000_000_000,
    });

    expect(session.email).toBe("alice@example.com");
    expect(session.expiresAt).toBe(1_700_003_600_000);
    expect(await sessionStore.load()).toEqual(session);
  });

  it("rejects ID token when nonce does not match", async () => {
    const sessionStore = createAuthSessionStore(
      createMemorySessionAdapter(),
      () => 1_700_000_000_000,
    );

    const launchWebAuthFlow = vi.fn(async ({ url }: { url: string }) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      return `https://ext.chromiumapp.org/oidc?code=code-1&state=${encodeURIComponent(state)}`;
    });

    const fetchFn = vi.fn(async () => {
      const idToken = makeFakeJwt({
        email: "alice@example.com",
        nonce: "tampered-nonce",
        exp: 1_700_003_600,
      });
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    await expect(
      signInWithOidcPkce({
        config: OIDC_CONFIG,
        redirectUri: "https://ext.chromiumapp.org/oidc",
        launchWebAuthFlow,
        sessionStore,
        fetchFn,
        now: () => 1_700_000_000_000,
      }),
    ).rejects.toThrow(/nonce mismatch/);

    expect(await sessionStore.load()).toBeNull();
  });
});
