import { randomBytes } from "node:crypto";
import {
  parseClientMessage,
  type RoomClosedReason,
  type ServerMessage,
} from "@tab-swarm/shared";
import type { AuditLogger } from "./audit.js";
import {
  type AuthenticatedUser,
  type Authenticator,
  isAuthorized,
  normalizeEmail,
} from "./auth.js";
import type { RateLimiter } from "./rate-limit.js";
import type { AllowlistRepository } from "./repository.js";
import type { RoomService, Sender } from "./room-service.js";

/** The one Socket.io event name carrying every `ClientMessage` / `ServerMessage`. */
export const SIGNALING_EVENT = "message";

const MAX_TIMEOUT_MS = 2_147_483_647;

/** The slice of a Socket.io socket used here (lets tests inject a fake). */
export type SocketLike = {
  id: string;
  handshake: { auth: Record<string, unknown> };
  data: Record<string, unknown>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, payload: unknown): unknown;
  disconnect(close?: boolean): unknown;
};

/** The slice of a Socket.io server used here. */
export type ServerLike = {
  use(
    middleware: (socket: SocketLike, next: (error?: Error) => void) => void,
  ): unknown;
  on(event: "connection", listener: (socket: SocketLike) => void): unknown;
};

/** Delivers server messages to connected sockets by id. */
export class SocketRegistry {
  private readonly sockets = new Map<string, SocketLike>();

  add(socket: SocketLike): void {
    this.sockets.set(socket.id, socket);
  }

  remove(socketId: string): void {
    this.sockets.delete(socketId);
  }

  readonly send = (socketId: string, message: ServerMessage): void => {
    this.sockets.get(socketId)?.emit(SIGNALING_EVENT, message);
  };
}

export type SignalingDeps = {
  registry: SocketRegistry;
  rooms: RoomService;
  authenticator: Authenticator;
  allowlist: AllowlistRepository;
  socketLimiter: RateLimiter;
  userLimiter: RateLimiter;
  newPeerId?: () => string;
  audit?: AuditLogger;
  nowMs?: () => number;
};

export type SignalingController = {
  /** Immediately evict and disconnect active non-authorized sockets for `email`. */
  revokeEmail: (email: string) => Promise<void>;
  /** Evict and disconnect any active sockets whose token `exp` has passed. */
  disconnectExpired: () => void;
};

type ActiveSocketEntry = {
  socket: SocketLike;
  user: AuthenticatedUser;
  expiryTimer?: ReturnType<typeof setTimeout>;
};

function isUser(value: unknown): value is AuthenticatedUser {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<AuthenticatedUser>;
  return (
    typeof candidate.email === "string" && typeof candidate.admin === "boolean"
  );
}

/** URL-safe, unguessable peer id (128 random bits), assigned by the server. */
export function newPeerId(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * Wire the signaling protocol onto a Socket.io server:
 *  - the handshake token must resolve to an authenticated, authorized user (fail-closed);
 *  - each socket gets a server-assigned peer id and its messages are handled in order;
 *  - every message is rate limited per socket and per user, then validated against the
 *    shared schemas before it reaches the room logic;
 *  - active connections are immediately evicted and disconnected upon allowlist removal
 *    or token `exp` expiration;
 *  - invalid messages are answered with a fixed error that never echoes the payload.
 */
export function attachSignaling(
  io: ServerLike,
  deps: SignalingDeps,
): SignalingController {
  const nowMs = deps.nowMs ?? Date.now;
  const activeSockets = new Map<string, ActiveSocketEntry>();
  const socketsByEmail = new Map<string, Set<string>>();

  function unregisterSocket(socketId: string): ActiveSocketEntry | undefined {
    const entry = activeSockets.get(socketId);
    if (entry === undefined) return undefined;
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer);
    }
    activeSockets.delete(socketId);
    const key = normalizeEmail(entry.user.email);
    const bucket = socketsByEmail.get(key);
    if (bucket !== undefined) {
      bucket.delete(socketId);
      if (bucket.size === 0) socketsByEmail.delete(key);
    }
    return entry;
  }

  function evictAndDisconnect(
    socketId: string,
    reason: Extract<RoomClosedReason, "revoked" | "expired">,
  ): void {
    const entry = unregisterSocket(socketId);
    if (entry === undefined) return;
    deps.rooms.evictSocket(socketId, reason);
    deps.registry.remove(socketId);
    deps.socketLimiter.forget(socketId);
    entry.socket.disconnect(true);
  }

  function scheduleExpiry(socketId: string, expiresAt: number): void {
    const entry = activeSockets.get(socketId);
    if (entry === undefined) return;
    if (entry.expiryTimer !== undefined) {
      clearTimeout(entry.expiryTimer);
      entry.expiryTimer = undefined;
    }
    const remaining = expiresAt - nowMs();
    if (remaining <= 0) {
      evictAndDisconnect(socketId, "expired");
      return;
    }
    const delay = Math.min(remaining, MAX_TIMEOUT_MS);
    const timer = setTimeout(() => {
      const current = activeSockets.get(socketId);
      if (current === undefined) return;
      if (nowMs() >= expiresAt) {
        evictAndDisconnect(socketId, "expired");
      } else {
        scheduleExpiry(socketId, expiresAt);
      }
    }, delay);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    entry.expiryTimer = timer;
  }

  io.use((socket, next) => {
    void (async () => {
      const token = socket.handshake.auth.token;
      if (typeof token !== "string") {
        deps.audit?.access({
          eventType: "auth-rejected",
          reason: "invalid-token",
        });
        return next(new Error("unauthenticated"));
      }
      const user = await deps.authenticator(token).catch(() => undefined);
      if (user === undefined) {
        deps.audit?.access({
          eventType: "auth-rejected",
          reason: "invalid-token",
        });
        return next(new Error("unauthenticated"));
      }
      if (user.expiresAt !== undefined && nowMs() >= user.expiresAt) {
        deps.audit?.access({
          actorEmail: user.email,
          eventType: "auth-rejected",
          reason: "invalid-token",
        });
        return next(new Error("unauthenticated"));
      }
      const allowed = await isAuthorized(user, deps.allowlist).catch(
        () => false,
      );
      if (!allowed) {
        deps.audit?.access({
          actorEmail: user.email,
          eventType: "allowlist-rejected",
          reason: "not-allowlisted",
        });
        return next(new Error("forbidden"));
      }
      socket.data.user = user;
      next();
    })();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    if (!isUser(user)) {
      socket.disconnect(true);
      return;
    }
    if (user.expiresAt !== undefined && nowMs() >= user.expiresAt) {
      socket.disconnect(true);
      return;
    }

    const sender: Sender = {
      socketId: socket.id,
      peerId: (deps.newPeerId ?? newPeerId)(),
      email: user.email,
    };
    deps.registry.add(socket);

    const emailKey = normalizeEmail(user.email);
    const bucket = socketsByEmail.get(emailKey) ?? new Set<string>();
    bucket.add(socket.id);
    socketsByEmail.set(emailKey, bucket);
    activeSockets.set(socket.id, { socket, user });

    if (user.expiresAt !== undefined) {
      scheduleExpiry(socket.id, user.expiresAt);
      if (!activeSockets.has(socket.id)) return;
    }

    // One message at a time per socket, so an `await` in one handler can never
    // reorder it behind the next message.
    let queue: Promise<void> = Promise.resolve();
    const enqueue = (task: () => Promise<void> | void): void => {
      queue = queue.then(task).catch(() => {
        deps.registry.send(sender.socketId, {
          type: "room-error",
          code: "invalid-message",
        });
      });
    };

    socket.on(SIGNALING_EVENT, (raw: unknown) => {
      enqueue(async () => {
        if (!activeSockets.has(socket.id)) return;
        if (user.expiresAt !== undefined && nowMs() >= user.expiresAt) {
          evictAndDisconnect(socket.id, "expired");
          return;
        }
        if (
          !deps.socketLimiter.allow(socket.id) ||
          !deps.userLimiter.allow(user.email)
        ) {
          deps.registry.send(sender.socketId, {
            type: "room-error",
            code: "rate-limited",
          });
          return;
        }
        const parsed = parseClientMessage(raw);
        if (!parsed.success) {
          deps.registry.send(sender.socketId, {
            type: "room-error",
            code: "invalid-message",
          });
          return;
        }
        const message = parsed.data;
        if (message.type === "create-room" || message.type === "join-room") {
          // Access may have been revoked since the handshake.
          const allowed = await isAuthorized(user, deps.allowlist).catch(
            () => false,
          );
          if (!allowed) {
            deps.audit?.access({
              actorEmail: user.email,
              ...(message.type === "join-room"
                ? { roomId: message.roomId }
                : {}),
              eventType: "allowlist-rejected",
              reason: "allowlist-removed",
            });
            deps.registry.send(sender.socketId, {
              type: "room-error",
              code: "forbidden",
            });
            evictAndDisconnect(socket.id, "revoked");
            return;
          }
        }
        deps.rooms.handle(sender, message);
      });
    });

    socket.on("disconnect", () => {
      unregisterSocket(socket.id);
      enqueue(() => {
        deps.rooms.disconnect(socket.id);
        deps.registry.remove(socket.id);
        deps.socketLimiter.forget(socket.id);
      });
    });
  });

  return {
    async revokeEmail(email: string): Promise<void> {
      const bucket = socketsByEmail.get(normalizeEmail(email));
      if (bucket === undefined) return;
      for (const socketId of [...bucket]) {
        const entry = activeSockets.get(socketId);
        if (entry === undefined) continue;
        const allowed = await isAuthorized(entry.user, deps.allowlist).catch(
          () => false,
        );
        if (!allowed) {
          evictAndDisconnect(socketId, "revoked");
        }
      }
    },

    disconnectExpired(): void {
      const now = nowMs();
      for (const [socketId, entry] of [...activeSockets]) {
        if (entry.user.expiresAt !== undefined && now >= entry.user.expiresAt) {
          evictAndDisconnect(socketId, "expired");
        }
      }
    },
  };
}
