import { z } from "zod";
import type { OidcConfig } from "../config.js";
import type { AuthSession, AuthSessionStore } from "./chromeSessionStore.js";
import {
  createPkcePair,
  generateRandomBase64Url,
  type RandomBytesProvider,
} from "./pkce.js";

export type WebAuthFlowLauncher = (details: {
  url: string;
  interactive: boolean;
}) => Promise<string | undefined>;

export interface OidcSignInDeps {
  config: OidcConfig;
  redirectUri: string;
  launchWebAuthFlow: WebAuthFlowLauncher;
  sessionStore: AuthSessionStore;
  fetchFn?: typeof fetch;
  getRandomValues?: RandomBytesProvider;
  now?: () => number;
}

const TokenResponseSchema = z.object({
  id_token: z.string().min(1),
  access_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  token_type: z.string().optional(),
});

const IdTokenClaimsSchema = z.object({
  nonce: z.string().min(1),
  email: z.email(),
  exp: z.number().positive().optional(),
});

export class OidcAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OidcAuthError";
  }
}

export function buildAuthorizationUrl(params: {
  config: OidcConfig;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  nonce: string;
}): string {
  const url = new URL(params.config.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.config.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.config.scope);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  return url.toString();
}

export function parseAuthorizationCallback(
  callbackUrl: string,
  expectedState: string,
): { code: string } {
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    throw new OidcAuthError("Invalid OIDC redirect URL.");
  }

  const error = parsed.searchParams.get("error");
  if (error) {
    const desc = parsed.searchParams.get("error_description");
    throw new OidcAuthError(
      desc ? `OIDC error (${error}): ${desc}` : `OIDC error: ${error}`,
    );
  }

  const state = parsed.searchParams.get("state");
  if (!state || state !== expectedState) {
    throw new OidcAuthError("OIDC state mismatch; rejecting callback.");
  }

  const code = parsed.searchParams.get("code");
  if (!code) {
    throw new OidcAuthError("OIDC callback missing authorization code.");
  }

  return { code };
}

function decodeBase64UrlToUtf8(segment: string): string {
  const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padding = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padding);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) {
    throw new OidcAuthError("Malformed JWT returned by OIDC token endpoint.");
  }

  try {
    const decoded = decodeBase64UrlToUtf8(parts[1]);
    const parsed: unknown = JSON.parse(decoded);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new OidcAuthError("JWT payload is not a JSON object.");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof OidcAuthError) {
      throw err;
    }
    throw new OidcAuthError("Failed to decode JWT payload.");
  }
}

export function createChromeWebAuthFlowLauncher(): WebAuthFlowLauncher {
  return (details) =>
    new Promise((resolve, reject) => {
      if (!globalThis.chrome?.identity?.launchWebAuthFlow) {
        reject(
          new OidcAuthError(
            "chrome.identity.launchWebAuthFlow is unavailable.",
          ),
        );
        return;
      }
      globalThis.chrome.identity.launchWebAuthFlow(details, (responseUrl) => {
        const lastError = globalThis.chrome.runtime?.lastError;
        if (lastError) {
          reject(new OidcAuthError(lastError.message ?? "WebAuthFlow failed."));
          return;
        }
        resolve(responseUrl);
      });
    });
}

export async function signInWithOidcPkce(
  deps: OidcSignInDeps,
): Promise<AuthSession> {
  const now = deps.now ?? (() => Date.now());
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  const pkce = await createPkcePair(deps.getRandomValues);
  const state = generateRandomBase64Url(24, deps.getRandomValues);
  const nonce = generateRandomBase64Url(24, deps.getRandomValues);

  const authUrl = buildAuthorizationUrl({
    config: deps.config,
    redirectUri: deps.redirectUri,
    codeChallenge: pkce.codeChallenge,
    state,
    nonce,
  });

  const callbackUrl = await deps.launchWebAuthFlow({
    url: authUrl,
    interactive: true,
  });
  if (!callbackUrl) {
    throw new OidcAuthError("OIDC sign-in was cancelled or returned no URL.");
  }

  const { code } = parseAuthorizationCallback(callbackUrl, state);

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: deps.redirectUri,
    client_id: deps.config.clientId,
    code_verifier: pkce.codeVerifier,
  });

  const response = await fetchFn(deps.config.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new OidcAuthError(
      `OIDC token exchange failed with HTTP ${response.status}.`,
    );
  }

  const tokenJson: unknown = await response.json();
  const tokenParsed = TokenResponseSchema.safeParse(tokenJson);
  if (!tokenParsed.success) {
    throw new OidcAuthError("OIDC token response missing required fields.");
  }

  const claimsRaw = decodeJwtPayload(tokenParsed.data.id_token);
  const claims = IdTokenClaimsSchema.safeParse(claimsRaw);
  if (!claims.success) {
    throw new OidcAuthError("ID token missing required nonce or email claims.");
  }

  if (claims.data.nonce !== nonce) {
    throw new OidcAuthError("ID token nonce mismatch.");
  }

  const currentMs = now();
  const expiresAt = claims.data.exp
    ? claims.data.exp * 1000
    : tokenParsed.data.expires_in
      ? currentMs + tokenParsed.data.expires_in * 1000
      : null;

  if (expiresAt === null || expiresAt <= currentMs) {
    throw new OidcAuthError("ID token is expired or missing expiration.");
  }

  const session: AuthSession = {
    token: tokenParsed.data.id_token,
    idToken: tokenParsed.data.id_token,
    ...(tokenParsed.data.access_token
      ? { accessToken: tokenParsed.data.access_token }
      : {}),
    email: claims.data.email,
    expiresAt: Math.trunc(expiresAt),
  };

  await deps.sessionStore.save(session);
  return session;
}
