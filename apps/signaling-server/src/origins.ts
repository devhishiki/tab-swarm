/*
 * Exact `Origin` allowlisting. An origin is accepted only if it is byte-for-byte equal to
 * one configured entry: no prefix, suffix, wildcard or pattern matching, and a request
 * without an `Origin` header is never accepted where an origin check applies.
 */

const WEB_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

/** Validate the configured origins; throws on anything that is not an exact origin. */
export function parseAllowedOrigins(entries: readonly string[]): string[] {
  const origins: string[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    if (entry === "") continue;
    if (!WEB_ORIGIN.test(entry) && !EXTENSION_ORIGIN.test(entry)) {
      throw new Error(
        "Invalid allowed origin: expected an exact http(s) origin or chrome-extension://<32-char-id> (no wildcards, paths or prefixes)",
      );
    }
    origins.push(entry);
  }
  return origins;
}

export function isOriginAllowed(
  origin: string | undefined,
  allowed: readonly string[],
): boolean {
  return origin !== undefined && allowed.includes(origin);
}
