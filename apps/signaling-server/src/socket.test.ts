import type { ServerMessage } from "@tab-swarm/shared";
import { describe, expect, it } from "vitest";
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
  const authenticator: Authenticator = async (token) => {
    if (token === "host-token")
      return { email: "host@example.com", admin: false };
    if (token === "guest-token")
      return { email: "guest@example.com", admin: false };
    return undefined;
  };

  function setup(limits = { socketLimit: 10, userLimit: 20 }) {
    const repo = createInMemoryRepository();
    const registry = new SocketRegistry();
    const rooms = new RoomService(repo.rooms, registry.send);
    const server = new FakeServer();
    let seq = 0;
    attachSignaling(server, {
      registry,
      rooms,
      authenticator,
      allowlist: repo.allowlist,
      socketLimiter: new RateLimiter(limits.socketLimit, 60_000),
      userLimiter: new RateLimiter(limits.userLimit, 60_000),
      newPeerId: () => `peer-${++seq}`,
    });
    return { repo, rooms, server };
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

    // Revoking allowlist blocks create-room on already-connected socket
    const guestSock = new FakeSocket("sg", { auth: { token: "guest-token" } });
    await server.connect(guestSock);
    await repo.allowlist.remove("guest@example.com");
    guestSock.trigger(SIGNALING_EVENT, { type: "create-room" });
    await flush();
    expect(guestSock.messages().at(-1)).toEqual({
      type: "room-error",
      code: "forbidden",
    });
  });
});
