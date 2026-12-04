export interface PkceChallengePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
}

/** Encode arbitrary bytes as unpadded URL-safe base64 (RFC 4648 §5). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** Generate a cryptographically random URL-safe token for PKCE, state, or nonce. */
export function generateRandomToken(byteLength = 32): string {
  if (byteLength < 16) {
    throw new RangeError("Random token must be at least 16 bytes");
  }
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** Derive the OAuth 2.0 PKCE S256 code challenge from a code verifier. */
export async function deriveCodeChallengeS256(
  codeVerifier: string,
): Promise<string> {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) {
    throw new RangeError(
      "PKCE code_verifier length must be between 43 and 128 characters",
    );
  }
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

/** Generate a fresh PKCE S256 verifier/challenge pair. */
export async function createPkcePair(): Promise<PkceChallengePair> {
  const codeVerifier = generateRandomToken(32);
  const codeChallenge = await deriveCodeChallengeS256(codeVerifier);
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}
