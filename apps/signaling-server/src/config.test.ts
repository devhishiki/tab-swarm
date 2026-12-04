import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const EXT_ID = "a".repeat(32);

describe("loadConfig", () => {
  it("loads defaults with empty allowedOrigins (fail closed)", () => {
    const cfg = loadConfig({});
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.port).toBe(8080);
    expect(cfg.allowedOrigins).toEqual([]);
    expect(cfg.maxGuests).toBe(6);
    expect(cfg.ice).toEqual({ stunUrls: [] });
  });

  it("parses exact origins, STUN and TURN settings", () => {
    const cfg = loadConfig({
      PORT: "9090",
      MAX_GUESTS: "4",
      ALLOWED_ORIGINS: `chrome-extension://${EXT_ID}, https://admin.example.com`,
      STUN_URLS: "stun:stun.example.com:3478",
      TURN_URLS: "turn:turn.example.com:3478",
      TURN_SECRET: "turn-secret",
      TURN_TTL_SECONDS: "600",
    });
    expect(cfg.port).toBe(9090);
    expect(cfg.maxGuests).toBe(4);
    expect(cfg.allowedOrigins).toEqual([
      `chrome-extension://${EXT_ID}`,
      "https://admin.example.com",
    ]);
    expect(cfg.ice).toEqual({
      stunUrls: ["stun:stun.example.com:3478"],
      turn: {
        urls: ["turn:turn.example.com:3478"],
        secret: "turn-secret",
        ttlSeconds: 600,
      },
    });
  });

  it("rejects half-configured TURN, invalid ports, and wildcard origins", () => {
    expect(() => loadConfig({ TURN_URLS: "turn:turn.example.com" })).toThrow();
    expect(() => loadConfig({ TURN_SECRET: "secret" })).toThrow();
    expect(() => loadConfig({ PORT: "70000" })).toThrow();
    expect(() => loadConfig({ MAX_GUESTS: "0" })).toThrow();
    expect(() =>
      loadConfig({ ALLOWED_ORIGINS: "chrome-extension://*" }),
    ).toThrow();
  });
});
