import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "./index.js";

describe("@tab-swarm/shared", () => {
  it("exports protocol version", () => {
    expect(PROTOCOL_VERSION).toBe("0.1.0");
  });
});
