import {
  createHmac,
  createPublicKey,
  createVerify,
  type KeyObject,
  timingSafeEqual,
  type webcrypto,
} from "node:crypto";
import { MAX_EMAIL_LENGTH } from "@tab-swarm/shared";
import { z } from "zod";
import { type Authenticator, normalizeEmail } from "./auth.js";

export type JsonWebKey = webcrypto.JsonWebKey;

export type JwtAlgorithm = "RS256" | "HS256";

export const MIN_HS256_SECRET_BYTES = 32;
export const MAX_JWT_BYTES = 16 * 1024;
export const DEFAULT_JWKS_CACHE_TTL_MS = 5 * 60_000;

export interface JwksKeyProvider {
  getKey(kid?: string): Promise<KeyObject | JsonWebKey | undefined>;
}

export type JwtVerifierConfig = (
  | {
      alg: "RS256";
      jwks: JwksKeyProvider;
    }
  | {
      alg: "HS256";
      secret: string | Uint8Array;
    }
) & {
  issuer: string;
  audience: string;
  hostedDomain?: string;
  adminEmails?: readonly string[];
  clockToleranceSeconds?: number;
  nowMs?: () => number;
};

type JwkEntry = JsonWebKey & {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
};

const EmailSchema = z.email().max(MAX_EMAIL_LENGTH);

function decodeBase64UrlJson(
  segment: string,
): Record<string, unknown> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
  try {
    const raw = Buffer.from(segment, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function decodeBase64UrlBytes(segment: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
  try {
    return Buffer.from(segment, "base64url");
  } catch {
    return undefined;
  }
}

function isAudienceMatch(aud: unknown, expected: string): boolean {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud)) {
    return aud.some((item) => typeof item === "string" && item === expected);
  }
  return false;
}

function toRsaPublicKey(key: KeyObject | JsonWebKey): KeyObject | undefined {
  try {
    const keyObj =
      "type" in key && typeof key.type === "string"
        ? (key as KeyObject)
        : createPublicKey({ key: key as JsonWebKey, format: "jwk" });
    if (keyObj.type !== "public" || keyObj.asymmetricKeyType !== "rsa") {
      return undefined;
    }
    return keyObj;
  } catch {
    return undefined;
  }
}

/**
 * Fetches and caches RSA signing keys from an OIDC JWKS endpoint, refreshing on
 * unknown `kid` misses (subject to cache TTL throttling).
 */
export function createHttpJwksProvider(
  jwksUri: string,
  options?: {
    fetchFn?: typeof fetch;
    cacheTtlMs?: number;
    nowMs?: () => number;
  },
): JwksKeyProvider {
  const parsedUri = new URL(jwksUri);
  if (parsedUri.protocol !== "https:" && parsedUri.protocol !== "http:") {
    throw new Error("JWKS URI must use https or http");
  }

  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_JWKS_CACHE_TTL_MS;
  const nowMs = options?.nowMs ?? Date.now;

  let cachedKeys: JwkEntry[] = [];
  let lastFetchedAt = 0;
  let inflight: Promise<JwkEntry[]> | undefined;

  async function refresh(force: boolean): Promise<JwkEntry[]> {
    const now = nowMs();
    if (!force && cachedKeys.length > 0 && now - lastFetchedAt < cacheTtlMs) {
      return cachedKeys;
    }
    if (inflight) return inflight;

    inflight = (async () => {
      try {
        const res = await fetchFn(parsedUri.toString(), {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) {
          throw new Error(`JWKS fetch failed with status ${res.status}`);
        }
        const body: unknown = await res.json();
        if (
          typeof body !== "object" ||
          body === null ||
          !Array.isArray((body as { keys?: unknown }).keys)
        ) {
          throw new Error("Invalid JWKS payload");
        }
        const keys = (body as { keys: unknown[] }).keys.filter(
          (entry): entry is JwkEntry =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as JwkEntry).kty === "RSA" &&
            ((entry as JwkEntry).use === undefined ||
              (entry as JwkEntry).use === "sig"),
        );
        cachedKeys = keys;
        lastFetchedAt = nowMs();
        return cachedKeys;
      } finally {
        inflight = undefined;
      }
    })();

    return inflight;
  }

  function findKey(keys: JwkEntry[], kid?: string): JwkEntry | undefined {
    if (kid !== undefined) {
      return keys.find((k) => k.kid === kid);
    }
    return keys.length === 1 ? keys[0] : undefined;
  }

  return {
    async getKey(kid?: string): Promise<KeyObject | undefined> {
      let keys = await refresh(false).catch(() => cachedKeys);
      let match = findKey(keys, kid);
      if (match === undefined && kid !== undefined) {
        keys = await refresh(true).catch(() => cachedKeys);
        match = findKey(keys, kid);
      }
      if (match === undefined) return undefined;
      return toRsaPublicKey(match);
    },
  };
}

/**
 * Create a strict, pinned-algorithm OIDC JWT `Authenticator`.
 * Never switches algorithms based on untrusted token headers, and validates
 * `iss`, `aud`, `exp`, optional `nbf`, `email_verified: true`, and optional `hd`.
 */
export function createJwtAuthenticator(
  config: JwtVerifierConfig,
): Authenticator {
  const issuer = config.issuer.trim();
  const audience = config.audience.trim();
  if (!issuer || !audience) {
    throw new Error("JWT verifier requires non-empty issuer and audience");
  }

  const clockToleranceSeconds = config.clockToleranceSeconds ?? 0;
  if (!Number.isFinite(clockToleranceSeconds) || clockToleranceSeconds < 0) {
    throw new Error("clockToleranceSeconds must be a non-negative number");
  }

  const hostedDomain = config.hostedDomain?.trim().toLowerCase() || undefined;
  const adminEmails = new Set(
    (config.adminEmails ?? [])
      .map(normalizeEmail)
      .filter((email) => email.length > 0),
  );
  const nowMs = config.nowMs ?? Date.now;

  let hs256Secret: Buffer | undefined;
  if (config.alg === "HS256") {
    hs256Secret =
      typeof config.secret === "string"
        ? Buffer.from(config.secret, "utf8")
        : Buffer.from(config.secret);
    if (hs256Secret.byteLength < MIN_HS256_SECRET_BYTES) {
      throw new Error(
        `HS256 secret must be at least ${MIN_HS256_SECRET_BYTES} bytes (256 bits)`,
      );
    }
  }

  return async (token: string) => {
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > MAX_JWT_BYTES
    ) {
      return undefined;
    }

    const parts = token.split(".");
    if (parts.length !== 3) return undefined;
    const [rawHeader, rawPayload, rawSignature] = parts;
    if (!rawHeader || !rawPayload || !rawSignature) return undefined;

    const header = decodeBase64UrlJson(rawHeader);
    if (header === undefined) return undefined;
    // Pin algorithm strictly to server configuration; reject any header mismatch or `crit`.
    if (header.alg !== config.alg || header.crit !== undefined) {
      return undefined;
    }

    const signature = decodeBase64UrlBytes(rawSignature);
    if (signature === undefined || signature.byteLength === 0) {
      return undefined;
    }

    const signingInput = `${rawHeader}.${rawPayload}`;
    if (config.alg === "HS256") {
      if (hs256Secret === undefined) return undefined;
      const expected = createHmac("sha256", hs256Secret)
        .update(signingInput)
        .digest();
      if (
        signature.byteLength !== expected.byteLength ||
        !timingSafeEqual(signature, expected)
      ) {
        return undefined;
      }
    } else {
      const kid = typeof header.kid === "string" ? header.kid : undefined;
      const rawKey = await config.jwks.getKey(kid).catch(() => undefined);
      if (rawKey === undefined) return undefined;
      const publicKey = toRsaPublicKey(rawKey);
      if (publicKey === undefined) return undefined;
      const verifier = createVerify("RSA-SHA256");
      verifier.update(signingInput);
      verifier.end();
      if (!verifier.verify(publicKey, signature)) {
        return undefined;
      }
    }

    const payload = decodeBase64UrlJson(rawPayload);
    if (payload === undefined) return undefined;

    if (payload.iss !== issuer) return undefined;
    if (!isAudienceMatch(payload.aud, audience)) return undefined;

    const nowSeconds = nowMs() / 1000;
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return undefined;
    }
    if (nowSeconds >= payload.exp + clockToleranceSeconds) {
      return undefined;
    }

    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) {
        return undefined;
      }
      if (nowSeconds + clockToleranceSeconds < payload.nbf) {
        return undefined;
      }
    }

    if (payload.email_verified !== true) return undefined;
    if (typeof payload.email !== "string") return undefined;
    const emailParsed = EmailSchema.safeParse(payload.email.trim());
    if (!emailParsed.success) return undefined;
    const email = normalizeEmail(emailParsed.data);

    if (hostedDomain !== undefined) {
      if (
        typeof payload.hd !== "string" ||
        payload.hd.trim().toLowerCase() !== hostedDomain
      ) {
        return undefined;
      }
    }

    const isAdmin = adminEmails.has(email) || payload.role === "admin";

    return {
      email,
      admin: isAdmin,
      expiresAt: Math.trunc(payload.exp * 1000),
    };
  };
}
