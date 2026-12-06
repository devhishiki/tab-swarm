import { describe, expect, it } from "vitest";
import { isSamePinnedOrigin, parseTrustedOrigin } from "./originLock.js";

describe("Origin Lock helpers", () => {
  it("parses only non-opaque http(s) origins", () => {
    expect(parseTrustedOrigin("https://app.example.com/path?x=1")).toBe(
      "https://app.example.com",
    );
    expect(parseTrustedOrigin("http://localhost:3000/dashboard")).toBe(
      "http://localhost:3000",
    );
    expect(parseTrustedOrigin(undefined)).toBeNull();
    expect(parseTrustedOrigin("")).toBeNull();
    expect(parseTrustedOrigin("about:blank")).toBeNull();
    expect(parseTrustedOrigin("data:text/html,hi")).toBeNull();
    expect(parseTrustedOrigin("chrome://settings")).toBeNull();
    expect(
      parseTrustedOrigin("chrome-extension://abcdef/popup.html"),
    ).toBeNull();
  });

  it("matches only the exact pinned origin", () => {
    const pinned = "https://app.example.com";
    expect(isSamePinnedOrigin(pinned, "https://app.example.com/other")).toBe(
      true,
    );
    expect(isSamePinnedOrigin(pinned, "https://evil.example.com/")).toBe(false);
    expect(isSamePinnedOrigin(pinned, "http://app.example.com/")).toBe(false);
    expect(isSamePinnedOrigin(pinned, "https://app.example.com:8443/")).toBe(
      false,
    );
    expect(isSamePinnedOrigin(pinned, undefined)).toBe(false);
  });
});
