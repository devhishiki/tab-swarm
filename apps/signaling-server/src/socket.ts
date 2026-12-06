import { randomBytes } from "node:crypto";
import { parseClientMessage, type ServerMessage } from "@tab-swarm/shared";
import type { AuditLogger } from "./audit.js";
import {
  type AuthenticatedUser,
  type Authenticator,
  isAuthorized,
} from "./auth.js";
import type { RateLimiter } from "./rate-limit.js";
import type { AllowlistRepository } from "./repository.js";
import type { RoomService, Sender } from "./room-service.js";

/** The one Socket.io event name carrying every `ClientMessage` / `ServerMessage`. */
export const SIGNALING_EVENT = "message";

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
 *  - invalid messages are answered with a fixed error that never echoes the payload.
 */
export function attachSignaling(io: ServerLike, deps: SignalingDeps): void {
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
    const sender: Sender = {
      socketId: socket.id,
      peerId: (deps.newPeerId ?? newPeerId)(),
      email: user.email,
    };
    deps.registry.add(socket);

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
            return;
          }
        }
        deps.rooms.handle(sender, message);
      });
    });

    socket.on("disconnect", () => {
      enqueue(() => {
        deps.rooms.disconnect(socket.id);
        deps.registry.remove(socket.id);
        deps.socketLimiter.forget(socket.id);
      });
    });
  });
}
