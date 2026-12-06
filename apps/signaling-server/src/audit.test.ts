import { PassThrough } from "node:stream";
import { type AuditEntry, parseAuditEntry } from "@tab-swarm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type App, createApp } from "./app.js";
import {
  createAuditLogger,
  serializeSafeError,
  withSafeLoggerOptions,
} from "./audit.js";
import type { Authenticator } from "./auth.js";
import { RateLimiter } from "./rate-limit.js";
import { createInMemoryRepository } from "./repository.js";
import { RoomService, type Sender } from "./room-service.js";
import {
  attachSignaling,
  type ServerLike,
  SIGNALING_EVENT,
  type SocketLike,
  SocketRegistry,
} from "./socket.js";

const EXT_ORIGIN = `chrome-extension://${"a".repeat(32)}`;
const OTHER_EXT_ORIGIN = `chrome-extension://${"b".repeat(32)}`;
const ADMIN_ORIGIN = "https://admin.example.com";

const SECRET_BEARER_TOKEN = "super-secret-oidc-bearer-token-999";
const SECRET_COOKIE = "tab_swarm_sid=super-secret-cookie-value-888";
const SECRET_SDP =
  "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 AA:BB:SECRET";
const SECRET_ICE =
  "candidate:842163049 1 udp 1677729535 192.0.2.1 54321 typ srflx";
const SECRET_KEYSTROKE = "my-secret-password-keystroke";

class FakeSocket implements SocketLike {
  readonly data: Record<string, unknown> = {};
  private readonly listeners = new Map<
    string,
    Array<(...args: unknown[]) => void>
  >();

  constructor(
    readonly id: string,
    readonly handshake: { auth: Record<string, unknown> },
  ) {}

  on(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  emit(): this {
    return this;
  }

  disconnect(): this {
    for (const fn of this.listeners.get("disconnect") ?? []) fn();
    return this;
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) fn(...args);
  }
}

class FakeServer implements ServerLike {
  private readonly middlewares: Array<
    (socket: SocketLike, next: (error?: Error) => void) => void
  > = [];
  private connectionListener?: (socket: SocketLike) => void;

  use(
    middleware: (socket: SocketLike, next: (error?: Error) => void) => void,
  ): this {
    this.middlewares.push(middleware);
    return this;
  }

  on(event: "connection", listener: (socket: SocketLike) => void): this {
    if (event === "connection") this.connectionListener = listener;
    return this;
  }

  async connect(socket: FakeSocket): Promise<Error | undefined> {
    for (const mw of this.middlewares) {
      const err = await new Promise<Error | undefined>((resolve) => {
        mw(socket, resolve);
      });
      if (err !== undefined) return err;
    }
    this.connectionListener?.(socket);
    return undefined;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 15));

function parseJsonLines(output: string): Array<Record<string, unknown>> {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("audit logging & Fastify/Pino log redaction", () => {
  let active: App | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (active !== undefined) {
      await active.app.close();
      active = undefined;
    }
  });

  it("emits valid JSON audit logs for all room lifecycle events without SDP/ICE leaks", () => {
    let output = "";
    const audit = createAuditLogger({
      write(chunk: string | Uint8Array) {
        output += typeof chunk === "string" ? chunk : chunk.toString();
        return true;
      },
    });
    const repo = createInMemoryRepository();
    const rooms = new RoomService(
      repo.rooms,
      () => {},
      6,
      () => "3b241101-e2bb-4255-8caf-4136c566a962",
      audit,
    );

    const host: Sender = {
      socketId: "s-host",
      peerId: "p-host",
      email: "host@example.com",
    };
    const guest1: Sender = {
      socketId: "s-g1",
      peerId: "p-g1",
      email: "guest1@example.com",
    };
    const guest2: Sender = {
      socketId: "s-g2",
      peerId: "p-g2",
      email: "guest2@example.com",
    };
    const guest3: Sender = {
      socketId: "s-g3",
      peerId: "p-g3",
      email: "guest3@example.com",
    };

    rooms.handle(host, { type: "create-room" });
    const roomId = "3b241101-e2bb-4255-8caf-4136c566a962";

    rooms.handle(guest1, { type: "join-room", roomId });
    rooms.handle(host, {
      type: "reject-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });

    rooms.handle(guest2, { type: "join-room", roomId });
    rooms.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest2.peerId,
    });
    rooms.handle(host, {
      type: "offer",
      roomId,
      toPeerId: guest2.peerId,
      sdp: SECRET_SDP,
    });
    rooms.handle(guest2, {
      type: "ice-candidate",
      roomId,
      toPeerId: host.peerId,
      candidate: { candidate: SECRET_ICE },
    });
    rooms.handle(guest2, { type: "leave-room", roomId });

    rooms.handle(guest3, { type: "join-room", roomId });
    rooms.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest3.peerId,
    });
    rooms.handle(host, {
      type: "kick-guest",
      roomId,
      guestPeerId: guest3.peerId,
    });
    rooms.disconnect(host.socketId);

    const entries = parseJsonLines(output);
    for (const entry of entries) {
      expect(parseAuditEntry(entry).success).toBe(true);
    }

    expect(
      entries.map((e) => ({
        eventType: e.eventType,
        actorEmail: e.actorEmail,
        roomId: e.roomId,
      })),
    ).toEqual([
      { eventType: "room-created", actorEmail: "host@example.com", roomId },
      { eventType: "join-requested", actorEmail: "guest1@example.com", roomId },
      { eventType: "guest-rejected", actorEmail: "host@example.com", roomId },
      { eventType: "join-requested", actorEmail: "guest2@example.com", roomId },
      { eventType: "guest-approved", actorEmail: "host@example.com", roomId },
      { eventType: "guest-joined", actorEmail: "guest2@example.com", roomId },
      { eventType: "room-left", actorEmail: "guest2@example.com", roomId },
      { eventType: "join-requested", actorEmail: "guest3@example.com", roomId },
      { eventType: "guest-approved", actorEmail: "host@example.com", roomId },
      { eventType: "guest-joined", actorEmail: "guest3@example.com", roomId },
      { eventType: "guest-kicked", actorEmail: "host@example.com", roomId },
      { eventType: "room-closed", actorEmail: "host@example.com", roomId },
    ]);

    expect(output).not.toContain(SECRET_SDP);
    expect(output).not.toContain(SECRET_ICE);
  });

  it("emits audit logs on Socket.io auth and allowlist rejections", async () => {
    const entries: AuditEntry[] = [];
    const audit = createAuditLogger({
      write(chunk: string | Uint8Array) {
        for (const parsed of parseJsonLines(chunk.toString())) {
          const res = parseAuditEntry(parsed);
          if (res.success) entries.push(res.data);
        }
        return true;
      },
    });
    const repo = createInMemoryRepository();
    const registry = new SocketRegistry();
    const rooms = new RoomService(
      repo.rooms,
      registry.send,
      6,
      undefined,
      audit,
    );
    const server = new FakeServer();
    const authenticator: Authenticator = async (token) => {
      if (token === SECRET_BEARER_TOKEN) {
        return { email: "user@example.com", admin: false };
      }
      return undefined;
    };

    attachSignaling(server, {
      registry,
      rooms,
      authenticator,
      allowlist: repo.allowlist,
      socketLimiter: new RateLimiter(10, 60_000),
      userLimiter: new RateLimiter(10, 60_000),
      audit,
    });

    await server.connect(new FakeSocket("s0", { auth: {} }));
    await server.connect(new FakeSocket("s1", { auth: { token: "bad-tok" } }));
    await server.connect(
      new FakeSocket("s2", { auth: { token: SECRET_BEARER_TOKEN } }),
    );

    await repo.allowlist.add("user@example.com");
    const okSock = new FakeSocket("s3", {
      auth: { token: SECRET_BEARER_TOKEN },
    });
    await server.connect(okSock);
    await repo.allowlist.remove("user@example.com");
    okSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();

    expect(
      entries.map((e) => ({
        eventType: e.eventType,
        actorEmail: e.actorEmail,
        reason: "reason" in e ? e.reason : undefined,
      })),
    ).toEqual([
      {
        eventType: "auth-rejected",
        actorEmail: undefined,
        reason: "invalid-token",
      },
      {
        eventType: "auth-rejected",
        actorEmail: undefined,
        reason: "invalid-token",
      },
      {
        eventType: "allowlist-rejected",
        actorEmail: "user@example.com",
        reason: "not-allowlisted",
      },
      {
        eventType: "allowlist-rejected",
        actorEmail: "user@example.com",
        reason: "allowlist-removed",
      },
    ]);
    expect(JSON.stringify(entries)).not.toContain(SECRET_BEARER_TOKEN);
  });

  it("emits Pino JSON audit logs and redacts headers, tokens, validation payloads, keystrokes, and SDP/ICE from Fastify logs", async () => {
    const stream = new PassThrough();
    let captured = "";
    stream.on("data", (chunk: Buffer) => {
      captured += chunk.toString("utf8");
    });

    const fakeAuth: Authenticator = async (token) => {
      if (token === SECRET_BEARER_TOKEN) {
        return { email: "admin@example.com", admin: true };
      }
      if (token === "user-token") {
        return { email: "user@example.com", admin: false };
      }
      return undefined;
    };

    active = await createApp({
      config: {
        allowedOrigins: [EXT_ORIGIN, ADMIN_ORIGIN],
        maxGuests: 6,
        ice: { stunUrls: ["stun:stun.example.com:3478"] },
      },
      authenticator: fakeAuth,
      logger: { level: "info", stream },
    });
    const { app, rooms, io } = active;

    // Route that throws an error carrying validation payload and sensitive strings
    app.post("/test-error", async () => {
      const err = new Error(
        `Unexpected error Bearer ${SECRET_BEARER_TOKEN} ${SECRET_ICE}`,
      ) as Error & {
        statusCode?: number;
        validation?: unknown;
        issues?: unknown;
        input?: unknown;
      };
      err.statusCode = 500;
      err.validation = [
        {
          instancePath: "/key",
          message: "invalid",
          data: { keystroke: SECRET_KEYSTROKE, sdp: SECRET_SDP },
        },
      ];
      err.issues = [{ input: SECRET_KEYSTROKE }];
      err.input = { sdp: SECRET_SDP };
      throw err;
    });

    // Unauthorized origin -> auth-rejected (origin-not-allowed)
    await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: {
        origin: OTHER_EXT_ORIGIN,
        authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
        cookie: SECRET_COOKIE,
      },
    });

    // Missing/invalid token -> auth-rejected (invalid-token)
    await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: "Bearer invalid-raw-token-xyz",
        cookie: SECRET_COOKIE,
      },
    });

    // Non-admin on admin route -> allowlist-rejected (not-admin)
    await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: "Bearer user-token",
        cookie: SECRET_COOKIE,
      },
    });

    // Non-allowlisted user on authorized route -> allowlist-rejected (not-allowlisted)
    await app.inject({
      method: "GET",
      url: "/api/ice-servers",
      headers: {
        origin: EXT_ORIGIN,
        authorization: "Bearer user-token",
        cookie: SECRET_COOKIE,
      },
    });

    // Admin adds & removes user -> access-revoked
    await app.inject({
      method: "POST",
      url: "/api/allowlist",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
      },
      payload: { email: "user@example.com" },
    });
    await app.inject({
      method: "DELETE",
      url: "/api/allowlist/user@example.com",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
      },
    });

    // Create & admin-revoke room -> room-created + room-closed
    rooms.handle(
      { socketId: "s-host", peerId: "p-host", email: "host@example.com" },
      { type: "create-room" },
    );
    const roomId = rooms.summaries()[0]?.roomId;
    expect(roomId).toBeDefined();
    await app.inject({
      method: "DELETE",
      url: `/api/rooms/${roomId}`,
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
      },
    });

    // Socket.io origin rejection -> auth-rejected
    await new Promise<void>((resolve) => {
      io.engine.opts.allowRequest?.(
        { headers: { origin: OTHER_EXT_ORIGIN } } as never,
        () => resolve(),
      );
    });

    // Trigger 500 error with sensitive validation/token/SDP/ICE payloads
    await app.inject({
      method: "POST",
      url: "/test-error",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
        cookie: SECRET_COOKIE,
      },
      payload: { keystroke: SECRET_KEYSTROKE, sdp: SECRET_SDP },
    });

    // Explicitly exercise Pino redaction on req.headers and validation payloads
    app.log.info(
      {
        req: {
          headers: {
            authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
            cookie: SECRET_COOKIE,
          },
        },
        headers: {
          authorization: `Bearer ${SECRET_BEARER_TOKEN}`,
          cookie: SECRET_COOKIE,
        },
        validation: [{ input: SECRET_KEYSTROKE }],
        sdp: SECRET_SDP,
        candidate: SECRET_ICE,
        keystroke: SECRET_KEYSTROKE,
      },
      "redaction-probe",
    );

    const lines = parseJsonLines(captured);
    const auditLines = lines.filter((l) => l.msg === "audit");
    expect(auditLines.length).toBeGreaterThanOrEqual(8);

    for (const line of auditLines) {
      expect(typeof line.timestamp).toBe("string");
      expect(typeof line.eventType).toBe("string");
    }

    const createdLog = auditLines.find((l) => l.eventType === "room-created");
    expect(createdLog).toMatchObject({
      actorEmail: "host@example.com",
      roomId,
      eventType: "room-created",
    });

    const closedLog = auditLines.find((l) => l.eventType === "room-closed");
    expect(closedLog).toMatchObject({
      actorEmail: "admin@example.com",
      roomId,
      eventType: "room-closed",
    });

    const revokedLog = auditLines.find((l) => l.eventType === "access-revoked");
    expect(revokedLog).toMatchObject({
      actorEmail: "user@example.com",
      eventType: "access-revoked",
      reason: "allowlist-removed",
    });

    const redactionProbe = lines.find((l) => l.msg === "redaction-probe");
    expect(redactionProbe?.headers).toEqual({
      authorization: "[Redacted]",
      cookie: "[Redacted]",
    });
    expect(redactionProbe?.validation).toBe("[Redacted]");
    expect(redactionProbe?.sdp).toBe("[Redacted]");
    expect(redactionProbe?.candidate).toBe("[Redacted]");
    expect(redactionProbe?.keystroke).toBe("[Redacted]");

    // Nothing sensitive ever appears anywhere in stdout/error logs
    expect(captured).not.toContain(SECRET_BEARER_TOKEN);
    expect(captured).not.toContain("invalid-raw-token-xyz");
    expect(captured).not.toContain("user-token");
    expect(captured).not.toContain(SECRET_COOKIE);
    expect(captured).not.toContain(SECRET_SDP);
    expect(captured).not.toContain(SECRET_ICE);
    expect(captured).not.toContain(SECRET_KEYSTROKE);
  });

  it("writes JSON audit lines to stdout by default when logger is disabled", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      written.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stdout.write);

    active = await createApp({
      config: {
        allowedOrigins: [EXT_ORIGIN],
        maxGuests: 6,
        ice: { stunUrls: ["stun:stun.example.com:3478"] },
      },
      authenticator: async () => undefined,
    });

    await active.app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: { origin: EXT_ORIGIN },
    });

    const entries = parseJsonLines(written.join(""));
    expect(entries).toHaveLength(1);
    expect(parseAuditEntry(entries[0]).success).toBe(true);
    expect(entries[0]).toMatchObject({
      eventType: "auth-rejected",
      reason: "invalid-token",
    });
  });

  it("withSafeLoggerOptions preserves redaction even when caller passes custom options", () => {
    const opts = withSafeLoggerOptions({
      level: "warn",
      redact: ["custom.secret"],
    });
    expect(opts).toMatchObject({
      level: "warn",
      redact: {
        censor: "[Redacted]",
      },
    });
    const serialized = serializeSafeError(
      Object.assign(new Error(`Bearer ${SECRET_BEARER_TOKEN}`), {
        statusCode: 400,
        validation: [{ data: SECRET_KEYSTROKE }],
      }),
    );
    expect(serialized.validation).toBe("[Redacted]");
    expect(serialized.message).not.toContain(SECRET_BEARER_TOKEN);
  });
});
