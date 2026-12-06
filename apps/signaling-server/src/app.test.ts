import { createHmac } from "node:crypto";
import { MAX_PEER_ID_LENGTH, MAX_SDP_BYTES } from "@tab-swarm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type App, createApp, MAX_SOCKET_BUFFER_BYTES } from "./app.js";
import type { Authenticator } from "./auth.js";
import { createJwtAuthenticator } from "./jwt.js";

const EXT_ORIGIN = `chrome-extension://${"a".repeat(32)}`;
const OTHER_EXT_ORIGIN = `chrome-extension://${"b".repeat(32)}`;
const ADMIN_ORIGIN = "https://admin.example.com";

const fakeAuth: Authenticator = async (token) => {
  if (token === "admin") return { email: "admin@example.com", admin: true };
  if (token === "user") return { email: "user@example.com", admin: false };
  return undefined;
};

describe("signaling-server HTTP & Socket.io app", () => {
  let active: App | undefined;

  afterEach(async () => {
    if (active !== undefined) {
      await active.app.close();
      active = undefined;
    }
  });

  async function boot(httpLimit = 60) {
    active = await createApp({
      config: {
        allowedOrigins: [EXT_ORIGIN, ADMIN_ORIGIN],
        maxGuests: 6,
        ice: {
          stunUrls: ["stun:stun.example.com:3478"],
          turn: {
            urls: ["turn:turn.example.com:3478"],
            secret: "ephemeral-secret",
            ttlSeconds: 300,
          },
        },
      },
      authenticator: fakeAuth,
      rateLimits: {
        windowMs: 60_000,
        socketLimit: 50,
        userLimit: 100,
        httpLimit,
      },
    });
    return active;
  }

  it("responds 200 ok on GET /healthz", async () => {
    const { app } = await boot();
    for (const req of [
      { url: "/healthz" },
      { url: "/healthz", headers: { origin: "https://example.com" } },
      { url: "/healthz?probe=1" },
      { url: "/healthz?probe=1", headers: { origin: "https://example.com" } },
    ]) {
      const res = await app.inject({ method: "GET", ...req });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: "ok" });
    }
  });

  it("enforces exact Origin allowlisting on HTTP and Socket.io", async () => {
    const { app, io } = await boot();

    const denied = await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: {
        origin: OTHER_EXT_ORIGIN,
        authorization: "Bearer admin",
      },
    });
    expect(denied.statusCode).toBe(403);

    const deniedWithQuery = await app.inject({
      method: "GET",
      url: "/api/rooms?probe=1",
      headers: {
        origin: OTHER_EXT_ORIGIN,
        authorization: "Bearer admin",
      },
    });
    expect(deniedWithQuery.statusCode).toBe(403);

    const deniedWrongMethod = await app.inject({
      method: "POST",
      url: "/healthz",
      headers: {
        origin: OTHER_EXT_ORIGIN,
      },
    });
    expect(deniedWrongMethod.statusCode).toBe(403);

    const allowed = await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: {
        origin: ADMIN_ORIGIN,
        authorization: "Bearer admin",
      },
    });
    expect(allowed.statusCode).toBe(200);

    // Socket.io configuration: 64 KB SDP + envelope headroom + exact origin allowRequest
    const engineOpts = io.engine.opts;
    expect(engineOpts.maxHttpBufferSize).toBe(MAX_SOCKET_BUFFER_BYTES);
    const maxOfferPacket = `42["message",${JSON.stringify({
      type: "offer",
      roomId: "3b241101-e2bb-4255-8caf-4136c566a962",
      toPeerId: "p".repeat(MAX_PEER_ID_LENGTH),
      sdp: "a".repeat(MAX_SDP_BYTES),
    })}]`;
    expect(Buffer.byteLength(maxOfferPacket, "utf8")).toBeLessThanOrEqual(
      engineOpts.maxHttpBufferSize ?? 0,
    );
    const checkOrigin = (origin?: string) =>
      new Promise<boolean>((resolve) => {
        engineOpts.allowRequest?.(
          { headers: origin === undefined ? {} : { origin } } as never,
          (_err: string | null | undefined, ok: boolean) => resolve(ok),
        );
      });
    expect(await checkOrigin(EXT_ORIGIN)).toBe(true);
    expect(await checkOrigin(ADMIN_ORIGIN)).toBe(true);
    expect(await checkOrigin(OTHER_EXT_ORIGIN)).toBe(false);
    expect(await checkOrigin(undefined)).toBe(false);
  });

  it("manages /api/allowlist (admin RBAC) and enforces fail-closed /api/ice-servers", async () => {
    const { app } = await boot();

    // Unauthenticated -> 401
    expect(
      (await app.inject({ method: "GET", url: "/api/ice-servers" })).statusCode,
    ).toBe(401);

    // Non-admin not yet in allowlist -> 403 (fail-closed)
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/ice-servers",
          headers: { authorization: "Bearer user" },
        })
      ).statusCode,
    ).toBe(403);

    // Non-admin cannot manage allowlist or rooms
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/allowlist",
          headers: { authorization: "Bearer user" },
          payload: { email: "user@example.com" },
        })
      ).statusCode,
    ).toBe(403);

    // Admin adds user to allowlist
    const add = await app.inject({
      method: "POST",
      url: "/api/allowlist",
      headers: { authorization: "Bearer admin" },
      payload: { email: "User@example.com" },
    });
    expect(add.statusCode).toBe(201);
    expect(add.json()).toEqual({ email: "user@example.com" });

    // User can now fetch ephemeral ICE/TURN credentials
    const ice = await app.inject({
      method: "GET",
      url: "/api/ice-servers",
      headers: { authorization: "Bearer user" },
    });
    expect(ice.statusCode).toBe(200);
    expect(ice.headers["cache-control"]).toBe("no-store");
    expect(ice.json().iceServers).toHaveLength(2);

    // Admin lists and removes user -> user is rejected again
    const list = await app.inject({
      method: "GET",
      url: "/api/allowlist",
      headers: { authorization: "Bearer admin" },
    });
    expect(list.json()).toEqual({ emails: ["user@example.com"] });

    const del = await app.inject({
      method: "DELETE",
      url: "/api/allowlist/user@example.com",
      headers: { authorization: "Bearer admin" },
    });
    expect(del.statusCode).toBe(204);

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/ice-servers",
          headers: { authorization: "Bearer user" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("lists and revokes rooms via /api/rooms", async () => {
    const { app, rooms } = await boot();
    rooms.handle(
      { socketId: "s1", peerId: "p1", email: "host@example.com" },
      { type: "create-room" },
    );

    const list = await app.inject({
      method: "GET",
      url: "/api/rooms",
      headers: { authorization: "Bearer admin" },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { rooms: Array<{ roomId: string }> };
    expect(body.rooms).toHaveLength(1);
    const roomId = body.rooms[0]?.roomId;

    const badId = await app.inject({
      method: "DELETE",
      url: "/api/rooms/not-a-uuid",
      headers: { authorization: "Bearer admin" },
    });
    expect(badId.statusCode).toBe(400);

    const revoke = await app.inject({
      method: "DELETE",
      url: `/api/rooms/${roomId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(revoke.statusCode).toBe(204);

    const revokeAgain = await app.inject({
      method: "DELETE",
      url: `/api/rooms/${roomId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(revokeAgain.statusCode).toBe(404);
  });

  it("rate-limits HTTP requests per user", async () => {
    const { app } = await boot(2);
    const headers = { authorization: "Bearer admin" };
    expect(
      (await app.inject({ method: "GET", url: "/api/rooms", headers }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/rooms", headers }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/rooms", headers }))
        .statusCode,
    ).toBe(429);
  });

  it("wires strict JWT RBAC, fail-closed allowlist, and revokeEmail on DELETE /api/allowlist/:email", async () => {
    const secret = "test-hs256-secret-that-is-over-32-bytes";
    const nowSeconds = 1_700_000_000;
    const sign = (payload: Record<string, unknown>) => {
      const h = Buffer.from(
        JSON.stringify({ alg: "HS256", typ: "JWT" }),
      ).toString("base64url");
      const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const s = createHmac("sha256", secret)
        .update(`${h}.${p}`)
        .digest("base64url");
      return `${h}.${p}.${s}`;
    };

    active = await createApp({
      config: {
        allowedOrigins: [EXT_ORIGIN, ADMIN_ORIGIN],
        maxGuests: 6,
        ice: { stunUrls: [] },
      },
      authenticator: createJwtAuthenticator({
        alg: "HS256",
        secret,
        issuer: "https://idp.example.com",
        audience: "tab-swarm",
        hostedDomain: "example.com",
        adminEmails: ["boss@example.com"],
        nowMs: () => nowSeconds * 1000,
      }),
    });

    const { app, signaling } = active;
    const revokeSpy = vi.spyOn(signaling, "revokeEmail");

    const bossJwt = sign({
      iss: "https://idp.example.com",
      aud: "tab-swarm",
      exp: nowSeconds + 600,
      email_verified: true,
      email: "boss@example.com",
      hd: "example.com",
    });
    const memberJwt = sign({
      iss: "https://idp.example.com",
      aud: "tab-swarm",
      exp: nowSeconds + 600,
      email_verified: true,
      email: "member@example.com",
      hd: "example.com",
    });

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/ice-servers",
          headers: { authorization: `Bearer ${memberJwt}` },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/allowlist",
          headers: { authorization: `Bearer ${bossJwt}` },
          payload: { email: "member@example.com" },
        })
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/ice-servers",
          headers: { authorization: `Bearer ${memberJwt}` },
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/allowlist/member@example.com",
          headers: { authorization: `Bearer ${bossJwt}` },
        })
      ).statusCode,
    ).toBe(204);
    expect(revokeSpy).toHaveBeenCalledWith("member@example.com");
  });
});
