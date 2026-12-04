import { createHmac, randomUUID } from "node:crypto";

export type IceServer = {
  urls: string[];
  username?: string;
  credential?: string;
};

export type IceConfig = {
  /** STUN URLs, handed out as-is (no credentials). */
  stunUrls: readonly string[];
  /** TURN URLs and the Coturn `static-auth-secret` (`use-auth-secret`); both or neither. */
  turn?: {
    urls: readonly string[];
    secret: string;
    ttlSeconds: number;
  };
};

/**
 * Coturn REST-API credentials: `username = <expiry unix seconds>:<random id>` and
 * `credential = base64(HMAC-SHA1(secret, username))`. The id is random rather than the
 * user's e-mail so Coturn logs carry no personal data.
 */
export function createTurnCredentials(
  secret: string,
  ttlSeconds: number,
  nowMs: number = Date.now(),
  id: string = randomUUID(),
): { username: string; credential: string } {
  const expiry = Math.floor(nowMs / 1000) + ttlSeconds;
  const username = `${expiry}:${id}`;
  const credential = createHmac("sha1", secret)
    .update(username)
    .digest("base64");
  return { username, credential };
}

/**
 * ICE servers for an authenticated participant. Only what is configured is returned: an
 * unconfigured server yields an empty list, never an invented default.
 */
export function buildIceServers(
  config: IceConfig,
  nowMs: number = Date.now(),
): IceServer[] {
  const servers: IceServer[] = [];
  if (config.stunUrls.length > 0) {
    servers.push({ urls: [...config.stunUrls] });
  }
  if (config.turn !== undefined) {
    servers.push({
      urls: [...config.turn.urls],
      ...createTurnCredentials(
        config.turn.secret,
        config.turn.ttlSeconds,
        nowMs,
      ),
    });
  }
  return servers;
}
