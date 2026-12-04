import { z } from "zod";
import { getMissingOidcConfigFields, type OidcConfig } from "../config.js";

export const OIDC_CALLBACK_MESSAGE_TYPE = "tab-swarm-oidc-callback" as const;

export interface OidcCallbackPayload {
  type: typeof OIDC_CALLBACK_MESSAGE_TYPE;
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export interface OidcTokenResponse {
  idToken: string;
  accessToken?: string;
  expiresIn?: number;
}

export class OidcAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OidcAuthError";
  }
}

const TokenEndpointResponseSchema = z.object({
  id_token: z.string().min(1),
  access_token: z.string().min(1).optional(),
  expires_in: z.number().finite().positive().optional(),
});

const TokenErrorResponseSchema = z.object({
  error: z.string().min(1),
  error_description: z.string().optional(),
});

export function assertOidcConfigured(config: OidcConfig): void {
  const missing = getMissingOidcConfigFields(config);
  if (missing.length > 0) {
    throw new OidcAuthError(
      `OIDC configuration incomplete: missing ${missing.join(", ")}`,
    );
  }
}

/** Build the OIDC Authorization Code + PKCE (S256) request URL. */
export function buildAuthorizationUrl(
  config: OidcConfig,
  params: { codeChallenge: string; state: string; nonce: string },
): string {
  assertOidcConfigured(config);
  let url: URL;
  try {
    url = new URL(config.authorizationEndpoint);
  } catch {
    throw new OidcAuthError("Invalid OIDC authorization endpoint URL");
  }
  if (
    url.protocol !== "https:" &&
    url.hostname !== "localhost" &&
    url.hostname !== "127.0.0.1"
  ) {
    throw new OidcAuthError(
      "OIDC authorization endpoint must use HTTPS (except localhost)",
    );
  }

  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", config.scope);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  if (config.hostedDomain) {
    url.searchParams.set("hd", config.hostedDomain);
  }
  return url.toString();
}

/** Exchange an authorization code + PKCE verifier for OIDC tokens. */
export async function exchangeAuthorizationCode(
  config: OidcConfig,
  params: { code: string; codeVerifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<OidcTokenResponse> {
  assertOidcConfigured(config);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    code_verifier: params.codeVerifier,
  });

  const response = await fetchImpl(config.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  let rawBody: unknown;
  try {
    rawBody = await response.json();
  } catch {
    throw new OidcAuthError(
      `OIDC token endpoint returned non-JSON response (HTTP ${response.status})`,
    );
  }

  if (!response.ok) {
    const errParsed = TokenErrorResponseSchema.safeParse(rawBody);
    const detail = errParsed.success
      ? (errParsed.data.error_description ?? errParsed.data.error)
      : `HTTP ${response.status}`;
    throw new OidcAuthError(`OIDC token exchange failed: ${detail}`);
  }

  const parsed = TokenEndpointResponseSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new OidcAuthError(
      "OIDC token endpoint response missing required id_token",
    );
  }

  return {
    idToken: parsed.data.id_token,
    ...(parsed.data.access_token !== undefined
      ? { accessToken: parsed.data.access_token }
      : {}),
    ...(parsed.data.expires_in !== undefined
      ? { expiresIn: parsed.data.expires_in }
      : {}),
  };
}

/** Parse OAuth2 query callback parameters from `window.location.search`. */
export function parseOidcCallbackSearch(search: string): {
  hasCallbackParams: boolean;
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
} {
  const params = new URLSearchParams(search);
  const code = params.get("code") ?? undefined;
  const state = params.get("state") ?? undefined;
  const error = params.get("error") ?? undefined;
  const errorDescription = params.get("error_description") ?? undefined;
  const hasCallbackParams = Boolean(code || error || state);

  return {
    hasCallbackParams,
    ...(code !== undefined ? { code } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(errorDescription !== undefined ? { errorDescription } : {}),
  };
}
