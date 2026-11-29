import { describe, expect, it } from "vitest";
import { getHealthStatus } from "./index.js";

describe("@tab-swarm/signaling-server", () => {
  it("returns ok health status", () => {
    expect(getHealthStatus()).toEqual({ status: "ok", version: "0.1.0" });
  });
});
