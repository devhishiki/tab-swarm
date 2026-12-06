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

  it("parses ADMIN_EMAILS and pinned RS256/HS256 JWT config while failing closed on misconfiguration", () => {
    const rsCfg = loadConfig({
      ADMIN_EMAILS: "Admin@Example.com, sec@example.com",
      JWT_ALG: "RS256",
      OIDC_ISSUER: "https://idp.example.com",
      OIDC_AUDIENCE: "tab-swarm",
      OIDC_JWKS_URI: "https://idp.example.com/.well-known/jwks.json",
      OIDC_HOSTED_DOMAIN: "example.com",
    });
    expect(rsCfg.adminEmails).toEqual(["admin@example.com", "sec@example.com"]);
    expect(rsCfg.auth).toEqual({
      alg: "RS256",
      issuer: "https://idp.example.com",
      audience: "tab-swarm",
      jwksUri: "https://idp.example.com/.well-known/jwks.json",
      hostedDomain: "example.com",
    });

    const hsCfg = loadConfig({
      JWT_ALG: "HS256",
      OIDC_ISSUER: "https://idp.example.com",
      OIDC_AUDIENCE: "tab-swarm",
      JWT_HS256_SECRET: "0123456789abcdef0123456789abcdef",
    });
    expect(hsCfg.auth?.alg).toBe("HS256");

    expect(() =>
      loadConfig({ JWT_ALG: "HS256", OIDC_ISSUER: "https://idp.example.com" }),
    ).toThrow();
    expect(() =>
      loadConfig({
        JWT_ALG: "HS256",
        OIDC_ISSUER: "https://idp.example.com",
        OIDC_AUDIENCE: "tab-swarm",
        JWT_HS256_SECRET: "too-short",
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        JWT_ALG: "none",
        OIDC_ISSUER: "https://idp.example.com",
        OIDC_AUDIENCE: "tab-swarm",
      }),
    ).toThrow();
  });
});
