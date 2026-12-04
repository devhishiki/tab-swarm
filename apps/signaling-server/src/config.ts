import { parseAllowedOrigins } from "./origins.js";
import { DEFAULT_MAX_GUESTS } from "./room-service.js";
import type { IceConfig } from "./turn.js";

export type ServerConfig = {
  host: string;
  port: number;
  /** Exact origins allowed to call the API and open sockets. */
  allowedOrigins: string[];
  /** Approved + pending guests per room. */
  maxGuests: number;
  ice: IceConfig;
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

/**
 * Read the configuration from the environment. Misconfiguration throws instead of
 * falling back: an unusable origin list or a half-configured TURN server must stop
 * the server, not weaken it. With no `ALLOWED_ORIGINS` nobody is allowed in.
 */
export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const turnUrls = list(env.TURN_URLS);
  const turnSecret = env.TURN_SECRET ?? "";
  if (turnUrls.length > 0 !== (turnSecret !== "")) {
    throw new Error("TURN_URLS and TURN_SECRET must be set together");
  }
  const port = integer("PORT", env.PORT, DEFAULT_PORT);
  if (port > 65535) throw new Error("PORT must be at most 65535");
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
  };
}
