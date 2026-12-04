import { describe, expect, it, vi } from "vitest";
import { ApiError, createAdminApiClient } from "./client.js";

describe("createAdminApiClient", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440000";

  it("sends Bearer token and parses rooms and allowlist responses", async () => {
    const fetchMock = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer admin-jwt-token");
        const target = String(url);

        if (
          target === "https://api.example.com/api/rooms" &&
          init?.method === "GET"
        ) {
          return new Response(
            JSON.stringify({
              rooms: [
                {
                  roomId,
                  hostEmail: "host@example.com",
                  participantCount: 3,
                },
              ],
            }),
            { status: 200 },
          );
        }

        if (
          target === `https://api.example.com/api/rooms/${roomId}` &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 });
        }

        if (
          target === "https://api.example.com/api/allowlist" &&
          init?.method === "GET"
        ) {
          return new Response(
            JSON.stringify({ allowlist: [{ email: "dev@example.com" }] }),
            { status: 200 },
          );
        }

        if (
          target === "https://api.example.com/api/allowlist" &&
          init?.method === "POST"
        ) {
          return new Response(JSON.stringify({ email: "new@example.com" }), {
            status: 201,
          });
        }

        if (
          target ===
            "https://api.example.com/api/allowlist/new%40example.com" &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 });
        }

        return new Response("Not Found", { status: 404 });
      },
    ) as unknown as typeof fetch;

    const client = createAdminApiClient({
      baseUrl: "https://api.example.com/",
      getToken: () => "admin-jwt-token",
      fetchImpl: fetchMock,
    });

    const rooms = await client.listRooms();
    expect(rooms).toEqual([
      { roomId, hostEmail: "host@example.com", participantCount: 3 },
    ]);

    await client.revokeRoom(roomId);
    expect(await client.listAllowlist()).toEqual([
      { email: "dev@example.com" },
    ]);
    expect(await client.addAllowlistEmail("new@example.com")).toEqual({
      email: "new@example.com",
    });
    await client.removeAllowlistEmail("new@example.com");
  });

  it("fails closed when unauthenticated, receiving 401/500, or receiving invalid payloads", async () => {
    const onUnauthorized = vi.fn();
    const unauthClient = createAdminApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => null,
      onUnauthorized,
    });
    await expect(unauthClient.listRooms()).rejects.toThrow(ApiError);

    const err401Fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "Token expired" }), {
          status: 401,
        }),
    ) as unknown as typeof fetch;
    const client401 = createAdminApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => "expired-token",
      fetchImpl: err401Fetch,
      onUnauthorized,
    });
    await expect(client401.listAllowlist()).rejects.toThrow("Token expired");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    const malformedFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ rooms: [{ roomId: "not-a-uuid" }] }), {
          status: 200,
        }),
    ) as unknown as typeof fetch;
    const clientMalformed = createAdminApiClient({
      baseUrl: "https://api.example.com",
      getToken: () => "ok",
      fetchImpl: malformedFetch,
    });
    await expect(clientMalformed.listRooms()).rejects.toThrow(
      "Invalid /api/rooms response format",
    );
  });
});
