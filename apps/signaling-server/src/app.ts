import cors from "@fastify/cors";
import { MAX_SDP_BYTES } from "@tab-swarm/shared";
import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify";
import { Server } from "socket.io";
import {
  type AuditLogger,
  createAuditLogger,
  createPinoAuditLogger,
  withSafeLoggerOptions,
} from "./audit.js";
import type { Authenticator } from "./auth.js";
import type { ServerConfig } from "./config.js";
import { createGuards } from "./guards.js";
import { isOriginAllowed } from "./origins.js";
import { RateLimiter } from "./rate-limit.js";
import { createInMemoryRepository, type Repository } from "./repository.js";
import { RoomService } from "./room-service.js";
import { registerRoutes } from "./routes/index.js";
import {
  attachSignaling,
  type ServerLike,
  type SignalingController,
  SocketRegistry,
} from "./socket.js";

/**
 * Headroom above `MAX_SDP_BYTES` for Socket.io packet framing, JSON envelope
 * fields (`type`, `roomId`, `toPeerId`), and JSON escaping of SDP newlines.
 */
export const SOCKET_ENVELOPE_HEADROOM_BYTES = 4 * 1024;

/** Socket.io `maxHttpBufferSize`: bounded 64 KB SDP payload + envelope headroom. */
export const MAX_SOCKET_BUFFER_BYTES =
  MAX_SDP_BYTES + SOCKET_ENVELOPE_HEADROOM_BYTES;

export type RateLimitConfig = {
  windowMs: number;
  /** Signaling messages per socket per window. */
  socketLimit: number;
  /** Signaling messages per user (all sockets) per window. */
  userLimit: number;
  /** REST requests per user per window. */
  httpLimit: number;
};

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  windowMs: 10_000,
  socketLimit: 100,
  userLimit: 200,
  httpLimit: 60,
};

export type AppOptions = {
  config: Pick<ServerConfig, "allowedOrigins" | "maxGuests" | "ice">;
  /** Verifies bearer tokens. Required: there is no implicit way to let anyone in. */
  authenticator: Authenticator;
  repository?: Repository;
  rateLimits?: RateLimitConfig;
  logger?: FastifyServerOptions["logger"];
  audit?: AuditLogger;
  nowMs?: () => number;
};

export type App = {
  app: FastifyInstance;
  io: Server;
  rooms: RoomService;
  repository: Repository;
  signaling: SignalingController;
};

export async function createApp(options: AppOptions): Promise<App> {
  const { config, authenticator } = options;
  const repository = options.repository ?? createInMemoryRepository();
  const limits = options.rateLimits ?? DEFAULT_RATE_LIMITS;
  const app = Fastify({ logger: withSafeLoggerOptions(options.logger) });
  const audit =
    options.audit ??
    (options.logger ? createPinoAuditLogger(app.log) : createAuditLogger());

  // Exact-origin allowlist for the API: a browser origin that is not listed is refused
  // before any route runs (requests without an Origin header are not browser calls and
  // must still pass authentication). /healthz stays open for probes.
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (
      origin !== undefined &&
      request.routeOptions.url !== "/healthz" &&
      !isOriginAllowed(origin, config.allowedOrigins)
    ) {
      audit.access({
        eventType: "auth-rejected",
        reason: "origin-not-allowed",
      });
      await reply.code(403).send({ error: "origin-not-allowed" });
    }
  });
  await app.register(cors, {
    origin: config.allowedOrigins,
    methods: ["GET", "POST", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
  });

  app.setErrorHandler(async (error, request, reply) => {
    // Never echo error details (they can quote request content) back to the caller.
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;
    const status =
      statusCode !== undefined && statusCode < 500 ? statusCode : 500;
    if (status >= 500) {
      request.log.error({ err: error }, "request-error");
    }
    await reply
      .code(status)
      .send({ error: status < 500 ? "invalid-request" : "internal-error" });
  });

  const registry = new SocketRegistry();
  const rooms = new RoomService(
    repository.rooms,
    registry.send,
    config.maxGuests,
    undefined,
    audit,
  );

  let signaling: SignalingController | undefined;

  registerRoutes(app, {
    guards: createGuards({
      authenticator,
      allowlist: repository.allowlist,
      limiter: new RateLimiter(limits.httpLimit, limits.windowMs),
      audit,
    }),
    rooms,
    allowlist: repository.allowlist,
    ice: config.ice,
    audit,
    onRevokeEmail: (email) => signaling?.revokeEmail(email),
  });

  const io = new Server(app.server, {
    maxHttpBufferSize: MAX_SOCKET_BUFFER_BYTES,
    transports: ["websocket"],
    serveClient: false,
    cors: { origin: config.allowedOrigins },
    // Exact Origin match; a handshake without an Origin header is refused.
    allowRequest: (request, callback) => {
      const allowed = isOriginAllowed(
        request.headers.origin,
        config.allowedOrigins,
      );
      if (!allowed) {
        audit.access({
          eventType: "auth-rejected",
          reason: "origin-not-allowed",
        });
      }
      callback(null, allowed);
    },
  });
  // Socket.io's own typings are broader than the slice `attachSignaling` uses.
  signaling = attachSignaling(io as unknown as ServerLike, {
    registry,
    rooms,
    authenticator,
    allowlist: repository.allowlist,
    socketLimiter: new RateLimiter(limits.socketLimit, limits.windowMs),
    userLimiter: new RateLimiter(limits.userLimit, limits.windowMs),
    audit,
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
  });
  app.addHook("onClose", async () => {
    await io.close();
  });

  return { app, io, rooms, repository, signaling };
}
