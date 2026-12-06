/*
 * Authentication and authorization ports.
 *
 * Verifying a token is the job of an injected `Authenticator` (the strict OIDC JWT
 * verifier lives behind this interface); this module only defines what the signaling
 * layer needs from it and the fail-closed authorization rule built on top.
 */

import type { AllowlistRepository } from "./repository.js";

export type AuthenticatedUser = {
  /** Verified e-mail address (lower case). */
  email: string;
  /** True for bootstrap administrators (`ADMIN_EMAILS` or a verified admin claim). */
  admin: boolean;
  /** Token expiration timestamp in Unix epoch milliseconds, when provided by the verifier. */
  expiresAt?: number;
};

/** Resolves a bearer token to a user, or `undefined` when it is missing or invalid. */
export type Authenticator = (
  token: string,
) => Promise<AuthenticatedUser | undefined>;

/** Rejects every token: the fail-closed default when no verifier is configured. */
export const denyAllAuthenticator: Authenticator = async () => undefined;

/** Extract the token from an `Authorization: Bearer <token>` header value. */
export function parseBearerToken(
  header: string | undefined,
): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  return match?.[1];
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Fail-closed room access: administrators, or users explicitly registered in the
 * allowlist. An empty allowlist authorizes nobody but administrators.
 */
export async function isAuthorized(
  user: AuthenticatedUser,
  allowlist: AllowlistRepository,
): Promise<boolean> {
  if (user.admin) return true;
  return allowlist.has(user.email);
}
