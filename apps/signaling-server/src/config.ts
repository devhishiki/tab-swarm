import { normalizeEmail } from "./auth.js";
import { MIN_HS256_SECRET_BYTES } from "./jwt.js";
import { parseAllowedOrigins } from "./origins.js";
import { DEFAULT_MAX_GUESTS } from "./room-service.js";
import type { IceConfig } from "./turn.js";

export type AuthConfig = (
  | {
      alg: "RS256";
      jwksUri: string;
    }
  | {
      alg: "HS256";
      secret: string;
    }
) & {
  issuer: string;
  audience: string;
  hostedDomain?: string;
};

export type ServerConfig = {
  host: string;
  port: number;
  /** Exact origins allowed to call the API and open sockets. */
  allowedOrigins: string[];
  /** Approved + pending guests per room. */
  maxGuests: number;
  ice: IceConfig;
  adminEmails: string[];
  auth?: AuthConfig;
};

export const DEFAULT_PORT = 8080;
export const DEFAULT_TURN_TTL_SECONDS = 3600;

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function integer(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function loadAuthConfig(env: NodeJS.ProcessEnv): AuthConfig | undefined {
  const algRaw = env.JWT_ALG?.trim();
  const issuer = (env.OIDC_ISSUER ?? env.JWT_ISSUER)?.trim() ?? "";
  const audience = (env.OIDC_AUDIENCE ?? env.JWT_AUDIENCE)?.trim() ?? "";
  const jwksUri = (env.OIDC_JWKS_URI ?? env.JWKS_URI)?.trim() ?? "";
  const hsSecret = env.JWT_HS256_SECRET ?? "";
  const hostedDomain =
    (env.OIDC_HOSTED_DOMAIN ?? env.JWT_HOSTED_DOMAIN)?.trim() || undefined;

  const anySet =
    Boolean(algRaw) ||
    Boolean(issuer) ||
    Boolean(audience) ||
    Boolean(jwksUri) ||
    hsSecret !== "" ||
    Boolean(hostedDomain);

  if (!anySet) return undefined;

  if (!issuer || !audience) {
    throw new Error(
      "OIDC_ISSUER and OIDC_AUDIENCE are required when JWT auth is configured",
    );
  }

  const alg = algRaw || (jwksUri ? "RS256" : hsSecret ? "HS256" : "");
  if (alg === "RS256") {
    if (!jwksUri) {
      throw new Error("OIDC_JWKS_URI is required when JWT_ALG is RS256");
    }
    if (hsSecret !== "") {
      throw new Error("JWT_HS256_SECRET cannot be combined with RS256");
    }
    const parsed = new URL(jwksUri);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("OIDC_JWKS_URI must use https or http");
    }
    return {
      alg: "RS256",
      issuer,
      audience,
      jwksUri,
      ...(hostedDomain ? { hostedDomain } : {}),
    };
  }

  if (alg === "HS256") {
    if (Buffer.byteLength(hsSecret, "utf8") < MIN_HS256_SECRET_BYTES) {
      throw new Error(
        `JWT_HS256_SECRET must be at least ${MIN_HS256_SECRET_BYTES} bytes (256 bits)`,
      );
    }
    if (jwksUri) {
      throw new Error("OIDC_JWKS_URI cannot be combined with HS256");
    }
    return {
      alg: "HS256",
      issuer,
      audience,
      secret: hsSecret,
      ...(hostedDomain ? { hostedDomain } : {}),
    };
  }

  throw new Error("JWT_ALG must be RS256 or HS256");
}

/**
 * Read the configuration from the environment. Misconfiguration throws instead of
 * falling back: an unusable origin list, invalid JWT config, or a half-configured
 * TURN server must stop the server, not weaken it.
 */
export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const turnUrls = list(env.TURN_URLS);
  const turnSecret = env.TURN_SECRET ?? "";
  if (turnUrls.length > 0 !== (turnSecret !== "")) {
    throw new Error("TURN_URLS and TURN_SECRET must be set together");
  }
  const port = integer("PORT", env.PORT, DEFAULT_PORT);
  if (port > 65535) throw new Error("PORT must be at most 65535");

  const adminEmails = [...new Set(list(env.ADMIN_EMAILS).map(normalizeEmail))];
  const auth = loadAuthConfig(env);

  return {
    host: env.HOST && env.HOST !== "" ? env.HOST : "127.0.0.1",
    port,
    allowedOrigins: parseAllowedOrigins(list(env.ALLOWED_ORIGINS)),
    maxGuests: integer("MAX_GUESTS", env.MAX_GUESTS, DEFAULT_MAX_GUESTS),
    ice: {
      stunUrls: list(env.STUN_URLS),
      ...(turnUrls.length > 0
        ? {
            turn: {
              urls: turnUrls,
              secret: turnSecret,
              ttlSeconds: integer(
                "TURN_TTL_SECONDS",
                env.TURN_TTL_SECONDS,
                DEFAULT_TURN_TTL_SECONDS,
              ),
            },
          }
        : {}),
    },
    adminEmails,
    ...(auth ? { auth } : {}),
  };
}
