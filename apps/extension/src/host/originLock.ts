/**
 * Parse a tab URL into a strict, non-opaque `http:` / `https:` Origin.
 * Returns `null` for missing URLs, opaque origins (`about:blank`, `data:`,
 * `blob:`), `chrome://`, or `chrome-extension://` URLs so Origin Lock fails closed.
 */
export function parseTrustedOrigin(url: string | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (!parsed.origin || parsed.origin === "null") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isSamePinnedOrigin(
  pinnedOrigin: string,
  candidateUrl: string | undefined,
): boolean {
  const candidateOrigin = parseTrustedOrigin(candidateUrl);
  return candidateOrigin !== null && candidateOrigin === pinnedOrigin;
}
