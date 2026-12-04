import { describe, expect, it } from "vitest";
import { isOriginAllowed, parseAllowedOrigins } from "./origins.js";

const EXT_ID = "a".repeat(32);

describe("exact Origin allowlisting", () => {
  it("accepts exact http(s) and 32-char chrome-extension origins", () => {
    const origins = parseAllowedOrigins([
      `chrome-extension://${EXT_ID}`,
      "https://admin.example.com",
      "http://localhost:5173",
    ]);
    expect(origins).toEqual([
      `chrome-extension://${EXT_ID}`,
      "https://admin.example.com",
      "http://localhost:5173",
    ]);
  });

  it("rejects wildcard, prefix, path, and malformed extension origins", () => {
    for (const bad of [
      "chrome-extension://*",
      "chrome-extension://",
      "chrome-extension://abc",
      `chrome-extension://${EXT_ID}/popup.html`,
      `chrome-extension://${"z".repeat(32)}`,
      "https://*.example.com",
      "https://admin.example.com/path",
      "*",
    ]) {
      expect(() => parseAllowedOrigins([bad])).toThrow();
    }
  });

  it("matches origins strictly byte-for-byte", () => {
    const allowed = [
      `chrome-extension://${EXT_ID}`,
      "https://admin.example.com",
    ];
    expect(isOriginAllowed(`chrome-extension://${EXT_ID}`, allowed)).toBe(true);
    expect(
      isOriginAllowed(`chrome-extension://${"b".repeat(32)}`, allowed),
    ).toBe(false);
    expect(
      isOriginAllowed("https://admin.example.com.evil.test", allowed),
    ).toBe(false);
    expect(isOriginAllowed(undefined, allowed)).toBe(false);
    expect(isOriginAllowed(`chrome-extension://${EXT_ID}`, [])).toBe(false);
  });
});
