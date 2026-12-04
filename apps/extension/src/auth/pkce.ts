export type RandomBytesProvider = (
  array: Uint8Array<ArrayBuffer>,
) => Uint8Array<ArrayBuffer>;

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
}

function defaultRandomBytes(
  array: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  return globalThis.crypto.getRandomValues(array);
}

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

export function generateRandomBase64Url(
  byteLength = 32,
  getRandomValues: RandomBytesProvider = defaultRandomBytes,
): string {
  const buffer = new Uint8Array(new ArrayBuffer(byteLength));
  getRandomValues(buffer);
  return base64UrlEncode(buffer);
}

export async function createCodeChallengeS256(
  codeVerifier: string,
): Promise<string> {
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

export async function createPkcePair(
  getRandomValues: RandomBytesProvider = defaultRandomBytes,
): Promise<PkcePair> {
  const codeVerifier = generateRandomBase64Url(32, getRandomValues);
  const codeChallenge = await createCodeChallengeS256(codeVerifier);
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}
