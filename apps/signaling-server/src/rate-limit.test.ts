import { describe, expect, it } from "vitest";
import { RateLimiter } from "./rate-limit.js";

describe("RateLimiter", () => {
  it("enforces fixed-window limits and resets after windowMs", () => {
    let now = 1000;
    const limiter = new RateLimiter(2, 500, () => now);

    expect(limiter.allow("sock-1")).toBe(true);
    expect(limiter.allow("sock-1")).toBe(true);
    expect(limiter.allow("sock-1")).toBe(false);
    expect(limiter.allow("sock-2")).toBe(true);

    now = 1500;
    expect(limiter.allow("sock-1")).toBe(true);
  });

  it("forgets keys on cleanup", () => {
    const limiter = new RateLimiter(1, 10_000, () => 0);
    expect(limiter.allow("sock-1")).toBe(true);
    expect(limiter.allow("sock-1")).toBe(false);
    limiter.forget("sock-1");
    expect(limiter.allow("sock-1")).toBe(true);
  });
});
