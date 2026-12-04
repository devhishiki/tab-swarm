import { describe, expect, it, vi } from "vitest";
import type { OidcConfig } from "../config.js";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  OidcAuthError,
  parseOidcCallbackSearch,
} from "./oidc.js";

const baseConfig: OidcConfig = {
  authorizationEndpoint: "https://idp.example.com/authorize",
  tokenEndpoint: "https://idp.example.com/token",
  clientId: "tab-swarm-admin",
  redirectUri: "https://admin.example.com/",
  issuer: "https://idp.example.com",
  hostedDomain: "example.com",
  scope: "openid email profile",
  allowedAlgs: ["RS256"],
};

describe("OIDC PKCE client", () => {
  it("builds a complete PKCE S256 authorization URL", () => {
    const authUrl = new URL(
      buildAuthorizationUrl(baseConfig, {
        codeChallenge: "challenge-abc",
        state: "state-123",
        nonce: "nonce-456",
      }),
    );

    expect(authUrl.origin + authUrl.pathname).toBe(
      "https://idp.example.com/authorize",
    );
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe("tab-swarm-admin");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      "https://admin.example.com/",
    );
    expect(authUrl.searchParams.get("code_challenge")).toBe("challenge-abc");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("state")).toBe("state-123");
    expect(authUrl.searchParams.get("nonce")).toBe("nonce-456");
    expect(authUrl.searchParams.get("hd")).toBe("example.com");
  });

  it("rejects missing config or insecure non-localhost HTTP endpoint", () => {
    expect(() =>
      buildAuthorizationUrl(
        { ...baseConfig, clientId: "" },
        { codeChallenge: "c", state: "s", nonce: "n" },
      ),
    ).toThrow(OidcAuthError);

    expect(() =>
      buildAuthorizationUrl(
        { ...baseConfig, authorizationEndpoint: "http://idp.example.com/auth" },
        { codeChallenge: "c", state: "s", nonce: "n" },
      ),
    ).toThrow("HTTPS");
  });

  it("exchanges authorization code with code_verifier using fake fetch", async () => {
    const fakeFetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method).toBe("POST");
        const params = new URLSearchParams(String(init?.body));
        expect(params.get("grant_type")).toBe("authorization_code");
        expect(params.get("code")).toBe("auth-code-1");
        expect(params.get("code_verifier")).toBe("verifier-xyz");
        return new Response(
          JSON.stringify({ id_token: "header.payload.sig", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    ) as unknown as typeof fetch;

    const result = await exchangeAuthorizationCode(
      baseConfig,
      { code: "auth-code-1", codeVerifier: "verifier-xyz" },
      fakeFetch,
    );

    expect(result).toEqual({
      idToken: "header.payload.sig",
      expiresIn: 3600,
    });
  });

  it("fails closed when token endpoint returns error or lacks id_token", async () => {
    const errorFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "invalid_grant",
            error_description: "PKCE verification failed",
          }),
          { status: 400 },
        ),
    ) as unknown as typeof fetch;

    await expect(
      exchangeAuthorizationCode(
        baseConfig,
        { code: "bad", codeVerifier: "bad" },
        errorFetch,
      ),
    ).rejects.toThrow("PKCE verification failed");

    const missingIdTokenFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: "opaque" }), {
          status: 200,
        }),
    ) as unknown as typeof fetch;

    await expect(
      exchangeAuthorizationCode(
        baseConfig,
        { code: "ok", codeVerifier: "ok" },
        missingIdTokenFetch,
      ),
    ).rejects.toThrow("missing required id_token");
  });

  it("parses callback query params", () => {
    expect(parseOidcCallbackSearch("?code=abc&state=xyz")).toEqual({
      hasCallbackParams: true,
      code: "abc",
      state: "xyz",
    });
    expect(parseOidcCallbackSearch("")).toEqual({
      hasCallbackParams: false,
    });
  });
});
