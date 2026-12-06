import { describe, expect, it, vi } from "vitest";
import { fetchIceServers, IceServerFetchError } from "./iceServers.js";

describe("fetchIceServers", () => {
  it("fetches STUN/TURN ICE servers with Bearer auth", async () => {
    const fakeFetch = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://signal.example.com/api/ice-servers");
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer my-jwt",
        );
        return new Response(
          JSON.stringify({
            iceServers: [
              { urls: ["stun:stun.example.com:3478"] },
              {
                urls: ["turn:turn.example.com:3478"],
                username: "1700000000:abc",
                credential: "hmac-cred",
              },
            ],
          }),
          { status: 200 },
        );
      },
    ) as unknown as typeof fetch;

    const servers = await fetchIceServers(
      "https://signal.example.com/",
      "my-jwt",
      fakeFetch,
    );
    expect(servers).toEqual([
      { urls: ["stun:stun.example.com:3478"] },
      {
        urls: ["turn:turn.example.com:3478"],
        username: "1700000000:abc",
        credential: "hmac-cred",
      },
    ]);
  });

  it("fails closed on missing token, HTTP error, or malformed response", async () => {
    await expect(
      fetchIceServers("https://signal.example.com", ""),
    ).rejects.toThrow(IceServerFetchError);

    const errFetch = vi.fn(
      async () => new Response("Forbidden", { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchIceServers("https://signal.example.com", "tok", errFetch),
    ).rejects.toThrow("HTTP 403");

    const badSchemaFetch = vi.fn(
      async () => new Response(JSON.stringify({ wrong: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchIceServers("https://signal.example.com", "tok", badSchemaFetch),
    ).rejects.toThrow("schema validation");
  });
});
