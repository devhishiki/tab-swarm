import { MAX_SDP_BYTES, type ServerMessage } from "@tab-swarm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Authenticator } from "./auth.js";
import { RateLimiter } from "./rate-limit.js";
import { createInMemoryRepository } from "./repository.js";
import { RoomService } from "./room-service.js";
import {
  attachSignaling,
  type ServerLike,
  SIGNALING_EVENT,
  type SocketLike,
  SocketRegistry,
} from "./socket.js";

class FakeSocket implements SocketLike {
  readonly data: Record<string, unknown> = {};
  readonly emitted: Array<{ event: string; payload: unknown }> = [];
  disconnected = false;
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

  emit(event: string, payload: unknown): this {
    this.emitted.push({ event, payload });
    return this;
  }

  disconnect(): this {
    this.disconnected = true;
    for (const fn of this.listeners.get("disconnect") ?? []) fn();
    return this;
  }

  trigger(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) fn(...args);
  }

  messages(): ServerMessage[] {
    return this.emitted
      .filter((entry) => entry.event === SIGNALING_EVENT)
      .map((entry) => entry.payload as ServerMessage);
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

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("Socket.io signaling wiring", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const authenticator: Authenticator = async (token) => {
    if (token === "host-token")
      return { email: "host@example.com", admin: false };
    if (token === "guest-token")
      return { email: "guest@example.com", admin: false };
    if (token === "admin-token")
      return { email: "admin@example.com", admin: true };
    if (token === "short-lived-token")
      return {
        email: "guest@example.com",
        admin: false,
        expiresAt: 1_700_000_050_000,
      };
    return undefined;
  };

  function setup(
    limits = { socketLimit: 10, userLimit: 20 },
    nowMs: () => number = () => 1_700_000_000_000,
  ) {
    const repo = createInMemoryRepository();
    const registry = new SocketRegistry();
    const rooms = new RoomService(repo.rooms, registry.send);
    const server = new FakeServer();
    let seq = 0;
    const controller = attachSignaling(server, {
      registry,
      rooms,
      authenticator,
      allowlist: repo.allowlist,
      socketLimiter: new RateLimiter(limits.socketLimit, 60_000),
      userLimiter: new RateLimiter(limits.userLimit, 60_000),
      newPeerId: () => `peer-${++seq}`,
      nowMs,
    });
    return { repo, rooms, server, controller };
  }

  it("rejects unauthenticated and non-allowlisted sockets at handshake (fail-closed)", async () => {
    const { repo, server } = setup();

    expect(
      (await server.connect(new FakeSocket("s0", { auth: {} })))?.message,
    ).toBe("unauthenticated");
    expect(
      (await server.connect(new FakeSocket("s1", { auth: { token: "bad" } })))
        ?.message,
    ).toBe("unauthenticated");
    expect(
      (
        await server.connect(
          new FakeSocket("s2", { auth: { token: "host-token" } }),
        )
      )?.message,
    ).toBe("forbidden");

    await repo.allowlist.add("host@example.com");
    expect(
      await server.connect(
        new FakeSocket("s3", { auth: { token: "host-token" } }),
      ),
    ).toBeUndefined();
  });

  it("validates payloads, stamps peer ids, rate-limits, and re-checks allowlist", async () => {
    const { repo, server } = setup({ socketLimit: 3, userLimit: 10 });
    await repo.allowlist.add("host@example.com");
    await repo.allowlist.add("guest@example.com");

    const hostSock = new FakeSocket("sh", { auth: { token: "host-token" } });
    await server.connect(hostSock);

    // Invalid message (client-supplied fromPeerId) is rejected cleanly
    hostSock.trigger(SIGNALING_EVENT, {
      type: "offer",
      roomId: "3b241101-e2bb-4255-8caf-4136c566a962",
      toPeerId: "peer-2",
      fromPeerId: "spoof",
      sdp: "v=0",
    });
    await flush();
    expect(hostSock.messages().at(-1)).toEqual({
      type: "room-error",
      code: "invalid-message",
    });

    // Create room succeeds with server-assigned peer id
    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    const created = hostSock.messages().at(-1);
    expect(created?.type).toBe("room-created");

    // 3rd message succeeds, 4th hits socket rate limit
    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    expect(hostSock.messages().at(-1)).toEqual({
      type: "room-error",
      code: "rate-limited",
    });

    // Revoking allowlist blocks create-room on already-connected socket and disconnects it
    const guestSock = new FakeSocket("sg", { auth: { token: "guest-token" } });
    await server.connect(guestSock);
    await repo.allowlist.remove("guest@example.com");
    guestSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    expect(guestSock.messages().at(-1)).toEqual({
      type: "room-error",
      code: "forbidden",
    });
    expect(guestSock.disconnected).toBe(true);
  });

  it("immediately disconnects and evicts active room participants on allowlist removal", async () => {
    const { repo, rooms, server, controller } = setup();
    await repo.allowlist.add("host@example.com");
    await repo.allowlist.add("guest@example.com");

    const hostSock = new FakeSocket("sh", { auth: { token: "host-token" } });
    const guestSock = new FakeSocket("sg", { auth: { token: "guest-token" } });
    const adminSock = new FakeSocket("sa", { auth: { token: "admin-token" } });
    await server.connect(hostSock);
    await server.connect(guestSock);
    await server.connect(adminSock);

    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    const created = hostSock.messages().find((m) => m.type === "room-created");
    expect(created?.type).toBe("room-created");
    const roomId = created?.type === "room-created" ? created.roomId : "";

    guestSock.trigger(SIGNALING_EVENT, { type: "join-room", roomId });
    await flush();
    hostSock.trigger(SIGNALING_EVENT, {
      type: "approve-guest",
      roomId,
      guestPeerId: "peer-2",
    });
    await flush();
    expect(rooms.summaries()[0]?.guestCount).toBe(1);

    // Revoking guest from allowlist immediately evicts guest and notifies host
    await repo.allowlist.remove("guest@example.com");
    await controller.revokeEmail("guest@example.com");
    expect(guestSock.disconnected).toBe(true);
    expect(guestSock.messages().at(-1)).toEqual({
      type: "room-closed",
      roomId,
      reason: "revoked",
    });
    expect(hostSock.messages().at(-1)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: "peer-2",
    });
    expect(rooms.summaries()[0]?.guestCount).toBe(0);

    // Removing an admin email from allowlist does not disconnect admin sockets
    await controller.revokeEmail("admin@example.com");
    expect(adminSock.disconnected).toBe(false);

    // Revoking host closes the room and disconnects host
    await repo.allowlist.remove("host@example.com");
    await controller.revokeEmail("host@example.com");
    expect(hostSock.disconnected).toBe(true);
    expect(hostSock.messages().at(-1)).toEqual({
      type: "room-closed",
      roomId,
      reason: "revoked",
    });
    expect(rooms.summaries()).toHaveLength(0);
  });

  it("evicts and disconnects active sockets immediately upon token exp expiration", async () => {
    vi.useFakeTimers();
    let now = 1_700_000_000_000;
    const { repo, rooms, server } = setup(
      { socketLimit: 10, userLimit: 20 },
      () => now,
    );
    await repo.allowlist.add("host@example.com");
    await repo.allowlist.add("guest@example.com");

    const hostSock = new FakeSocket("sh", { auth: { token: "host-token" } });
    const guestSock = new FakeSocket("sg", {
      auth: { token: "short-lived-token" },
    });
    await server.connect(hostSock);
    await server.connect(guestSock);

    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await vi.advanceTimersByTimeAsync(0);
    const created = hostSock.messages().find((m) => m.type === "room-created");
    const roomId = created?.type === "room-created" ? created.roomId : "";

    guestSock.trigger(SIGNALING_EVENT, { type: "join-room", roomId });
    await vi.advanceTimersByTimeAsync(0);
    hostSock.trigger(SIGNALING_EVENT, {
      type: "approve-guest",
      roomId,
      guestPeerId: "peer-2",
    });
    await vi.advanceTimersByTimeAsync(0);

    // Advance past token exp (50s)
    now = 1_700_000_050_000;
    await vi.advanceTimersByTimeAsync(50_000);

    expect(guestSock.disconnected).toBe(true);
    expect(guestSock.messages().at(-1)).toEqual({
      type: "room-closed",
      roomId,
      reason: "expired",
    });
    expect(hostSock.messages().at(-1)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: "peer-2",
    });
    expect(rooms.summaries()[0]?.guestCount).toBe(0);

    // Already-expired token is rejected at handshake
    const expiredSock = new FakeSocket("se", {
      auth: { token: "short-lived-token" },
    });
    expect((await server.connect(expiredSock))?.message).toBe(
      "unauthenticated",
    );
  });

  it("relays a full 64 KB (MAX_SDP_BYTES) offer without disconnecting host and rejects 64 KB + 1 with room-error", async () => {
    const { repo, rooms, server } = setup();
    await repo.allowlist.add("host@example.com");
    await repo.allowlist.add("guest@example.com");

    const hostSock = new FakeSocket("sh", { auth: { token: "host-token" } });
    const guestSock = new FakeSocket("sg", { auth: { token: "guest-token" } });
    await server.connect(hostSock);
    await server.connect(guestSock);

    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    const created = hostSock.messages().find((m) => m.type === "room-created");
    const roomId = created?.type === "room-created" ? created.roomId : "";

    guestSock.trigger(SIGNALING_EVENT, { type: "join-room", roomId });
    await flush();
    hostSock.trigger(SIGNALING_EVENT, {
      type: "approve-guest",
      roomId,
      guestPeerId: "peer-2",
    });
    await flush();

    const maxSdp = "a".repeat(MAX_SDP_BYTES);
    hostSock.trigger(SIGNALING_EVENT, {
      type: "offer",
      roomId,
      toPeerId: "peer-2",
      sdp: maxSdp,
    });
    await flush();

    expect(hostSock.disconnected).toBe(false);
    expect(guestSock.messages().at(-1)).toEqual({
      type: "offer",
      roomId,
      fromPeerId: "peer-1",
      sdp: maxSdp,
    });

    hostSock.trigger(SIGNALING_EVENT, {
      type: "offer",
      roomId,
      toPeerId: "peer-2",
      sdp: "a".repeat(MAX_SDP_BYTES + 1),
    });
    await flush();
    expect(hostSock.disconnected).toBe(false);
    expect(hostSock.messages().at(-1)).toEqual({
      type: "room-error",
      code: "invalid-message",
    });
    expect(rooms.summaries()).toHaveLength(1);
  });

  it("notifies host when a pending guest socket disconnects before approval", async () => {
    const { repo, rooms, server } = setup();
    await repo.allowlist.add("host@example.com");
    await repo.allowlist.add("guest@example.com");

    const hostSock = new FakeSocket("sh", { auth: { token: "host-token" } });
    const guestSock = new FakeSocket("sg", { auth: { token: "guest-token" } });
    await server.connect(hostSock);
    await server.connect(guestSock);

    hostSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    const created = hostSock.messages().find((m) => m.type === "room-created");
    const roomId = created?.type === "room-created" ? created.roomId : "";

    guestSock.trigger(SIGNALING_EVENT, { type: "join-room", roomId });
    await flush();
    expect(hostSock.messages().at(-1)).toEqual({
      type: "join-request",
      roomId,
      guestPeerId: "peer-2",
      guestEmail: "guest@example.com",
    });
    expect(rooms.summaries()[0]?.pendingCount).toBe(1);

    guestSock.trigger("disconnect");
    await flush();
    expect(hostSock.messages().at(-1)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: "peer-2",
    });
    expect(rooms.summaries()[0]?.pendingCount).toBe(0);
  });
});
