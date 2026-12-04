import { MAX_EMAIL_LENGTH } from "@tab-swarm/shared";
import { z } from "zod";

export class JwtValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JwtValidationError";
  }
}

export interface ValidatedAdminUser {
  email: string;
  name?: string;
  role?: string;
  hd?: string;
  iss?: string;
  expiresAtMs: number;
}

export interface JwtValidationOptions {
  expectedNonce?: string;
  expectedIssuer?: string;
  expectedAudience?: string;
  expectedHostedDomain?: string;
  allowedAlgs?: readonly string[];
  nowMs?: number;
}

const DEFAULT_ALLOWED_ALGS: readonly string[] = ["RS256", "ES256"];
const CLOCK_SKEW_MS = 60_000;

const JwtHeaderSchema = z.object({
  alg: z.string().min(1),
});

const JwtPayloadSchema = z.object({
  email: z.email().max(MAX_EMAIL_LENGTH),
  email_verified: z.literal(true),
  exp: z.number().finite(),
  nbf: z.number().finite().optional(),
  nonce: z.string().min(1).optional(),
  iss: z.string().min(1).optional(),
  aud: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
  hd: z.string().min(1).optional(),
  name: z.string().min(1).max(200).optional(),
  role: z.string().min(1).max(64).optional(),
});

function decodeBase64UrlJson(segment: string, label: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new JwtValidationError(`Malformed JWT ${label} encoding`);
  }
  const padded = segment
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(segment.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new JwtValidationError(`Invalid base64 in JWT ${label}`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.parse(jsonText) as unknown;
  } catch {
    throw new JwtValidationError(`Invalid JSON in JWT ${label}`);
  }
}

function matchesAudience(
  aud: string | string[] | undefined,
  expectedAudience: string,
): boolean {
  if (typeof aud === "string") {
    return aud === expectedAudience;
  }
  if (Array.isArray(aud)) {
    return aud.includes(expectedAudience);
  }
  return false;
}

/**
 * Decode and fail-closed validate OIDC ID token claims in the browser.
 * Cryptographic signature verification is additionally enforced by the signaling server.
 */
export function parseAndValidateIdToken(
  token: string,
  options: JwtValidationOptions = {},
): ValidatedAdminUser {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new JwtValidationError("JWT must have three non-empty segments");
  }

  const headerRaw = decodeBase64UrlJson(parts[0], "header");
  const headerResult = JwtHeaderSchema.safeParse(headerRaw);
  if (!headerResult.success) {
    throw new JwtValidationError("JWT header is missing required alg field");
  }

  const allowedAlgs = options.allowedAlgs ?? DEFAULT_ALLOWED_ALGS;
  if (!allowedAlgs.includes(headerResult.data.alg)) {
    throw new JwtValidationError(
      `Disallowed JWT algorithm: ${headerResult.data.alg}`,
    );
  }

  const payloadRaw = decodeBase64UrlJson(parts[1], "payload");
  const payloadResult = JwtPayloadSchema.safeParse(payloadRaw);
  if (!payloadResult.success) {
    throw new JwtValidationError(
      "JWT payload failed required claim validation (email, email_verified, exp)",
    );
  }

  const claims = payloadResult.data;
  const nowMs = options.nowMs ?? Date.now();
  const expiresAtMs = claims.exp * 1000;

  if (expiresAtMs <= nowMs) {
    throw new JwtValidationError("JWT has expired");
  }
  if (claims.nbf !== undefined && claims.nbf * 1000 > nowMs + CLOCK_SKEW_MS) {
    throw new JwtValidationError("JWT is not yet valid (nbf)");
  }
  if (
    options.expectedNonce !== undefined &&
    claims.nonce !== options.expectedNonce
  ) {
    throw new JwtValidationError("JWT nonce mismatch");
  }
  if (
    options.expectedIssuer !== undefined &&
    claims.iss !== options.expectedIssuer
  ) {
    throw new JwtValidationError("JWT issuer (iss) mismatch");
  }
  if (
    options.expectedAudience !== undefined &&
    !matchesAudience(claims.aud, options.expectedAudience)
  ) {
    throw new JwtValidationError("JWT audience (aud) mismatch");
  }
  if (
    options.expectedHostedDomain !== undefined &&
    claims.hd !== options.expectedHostedDomain
  ) {
    throw new JwtValidationError("JWT hosted domain (hd) mismatch");
  }

  return {
    email: claims.email,
    expiresAtMs,
    ...(claims.name !== undefined ? { name: claims.name } : {}),
    ...(claims.role !== undefined ? { role: claims.role } : {}),
    ...(claims.hd !== undefined ? { hd: claims.hd } : {}),
    ...(claims.iss !== undefined ? { iss: claims.iss } : {}),
  };
}
