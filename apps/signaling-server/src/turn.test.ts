import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildIceServers, createTurnCredentials } from "./turn.js";

describe("ephemeral TURN credentials", () => {
  it("generates Coturn HMAC-SHA1 credentials with expiry and random id", () => {
    const creds = createTurnCredentials(
      "shared-secret",
      600,
      1_700_000_000_000,
      "id-1",
    );
    expect(creds.username).toBe("1700000600:id-1");
    const expected = createHmac("sha1", "shared-secret")
      .update("1700000600:id-1")
      .digest("base64");
    expect(creds.credential).toBe(expected);
  });

  it("returns only configured ICE servers (empty when nothing is configured)", () => {
    expect(buildIceServers({ stunUrls: [] })).toEqual([]);
    expect(
      buildIceServers(
        {
          stunUrls: ["stun:stun.example.com:3478"],
          turn: {
            urls: ["turn:turn.example.com:3478?transport=udp"],
            secret: "top-secret",
            ttlSeconds: 300,
          },
        },
        1_700_000_000_000,
      ),
    ).toEqual([
      { urls: ["stun:stun.example.com:3478"] },
      {
        urls: ["turn:turn.example.com:3478?transport=udp"],
        username: expect.stringMatching(/^1700000300:/),
        credential: expect.any(String),
      },
    ]);
  });
});
