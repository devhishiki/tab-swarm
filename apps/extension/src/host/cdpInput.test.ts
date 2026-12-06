import { MAX_INPUT_MESSAGE_BYTES } from "@tab-swarm/shared";
import { describe, expect, it, vi } from "vitest";
import { createCdpInputDispatcher } from "./cdpInput.js";
import { createPeerInputRateLimiter } from "./rateLimiter.js";

describe("CDP allowlisted input dispatcher", () => {
  function setup(maxEvents = 10) {
    let now = 1_000;
    const sendCommand = vi.fn(async () => undefined);
    const rateLimiter = createPeerInputRateLimiter({
      maxEvents,
      windowMs: 1_000,
      nowMs: () => now,
    });
    const dispatcher = createCdpInputDispatcher({
      tabId: 42,
      sendCommand,
      rateLimiter,
      getViewport: () => ({ width: 1000, height: 500 }),
    });
    return {
      dispatcher,
      sendCommand,
      advanceMs: (ms: number) => {
        now += ms;
      },
    };
  }

  it("dispatches allowlisted mouse, wheel, and keyboard events to the pinned tabId", async () => {
    const { dispatcher, sendCommand } = setup();

    expect(
      await dispatcher.dispatchRawInput(
        "peer-1",
        JSON.stringify({ type: "mouse-move", x: 0.5, y: 0.25 }),
      ),
    ).toEqual({ accepted: true });
    expect(sendCommand).toHaveBeenLastCalledWith(
      { tabId: 42 },
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 500, y: 125 },
    );

    expect(
      await dispatcher.dispatchRawInput(
        "peer-1",
        JSON.stringify({
          type: "mouse-button",
          action: "down",
          button: "left",
          x: 0.2,
          y: 0.8,
        }),
      ),
    ).toEqual({ accepted: true });
    expect(sendCommand).toHaveBeenLastCalledWith(
      { tabId: 42 },
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: 200, y: 400, button: "left", clickCount: 1 },
    );

    expect(
      await dispatcher.dispatchRawInput(
        "peer-1",
        JSON.stringify({
          type: "wheel",
          x: 0.5,
          y: 0.5,
          deltaX: 0,
          deltaY: 120,
        }),
      ),
    ).toEqual({ accepted: true });
    expect(sendCommand).toHaveBeenLastCalledWith(
      { tabId: 42 },
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x: 500, y: 250, deltaX: 0, deltaY: 120 },
    );

    expect(
      await dispatcher.dispatchRawInput(
        "peer-1",
        JSON.stringify({
          type: "key",
          action: "down",
          key: "A",
          shift: true,
        }),
      ),
    ).toEqual({ accepted: true });
    expect(sendCommand).toHaveBeenLastCalledWith(
      { tabId: 42 },
      "Input.dispatchKeyEvent",
      { type: "keyDown", key: "A", modifiers: 8, text: "A" },
    );
  });

  it("enforces 4 KB pre-JSON-parse byte cap without calling JSON.parse", async () => {
    const { dispatcher, sendCommand } = setup();
    const parseSpy = vi.spyOn(JSON, "parse");

    const oversized = JSON.stringify({
      type: "key",
      action: "down",
      key: "a",
      pad: "x".repeat(MAX_INPUT_MESSAGE_BYTES),
    });
    expect(Buffer.byteLength(oversized, "utf8")).toBeGreaterThan(
      MAX_INPUT_MESSAGE_BYTES,
    );

    const res = await dispatcher.dispatchRawInput("peer-1", oversized);
    expect(res).toEqual({ accepted: false, reason: "payload-too-large" });
    expect(parseSpy).not.toHaveBeenCalled();
    expect(sendCommand).not.toHaveBeenCalled();
    parseSpy.mockRestore();
  });

  it("blocks Meta/Ctrl/Alt shortcuts, Paste, Shift+Insert, CDP commands, and right/middle clicks", async () => {
    const { dispatcher, sendCommand } = setup();

    const disallowedPayloads = [
      { type: "key", action: "down", key: "v", metaKey: true },
      { type: "key", action: "down", key: "v", ctrlKey: true },
      { type: "key", action: "down", key: "Tab", altKey: true },
      { type: "key", action: "down", key: "Insert", shift: true },
      { type: "key", action: "down", key: "a", nativeVirtualKeyCode: 65 },
      { commands: [{ method: "Runtime.evaluate", params: {} }] },
      {
        type: "mouse-button",
        action: "down",
        button: "right",
        x: 0.5,
        y: 0.5,
      },
      {
        type: "mouse-button",
        action: "down",
        button: "middle",
        x: 0.5,
        y: 0.5,
      },
      { type: "mouse-move", x: 1.5, y: 0.5 },
    ];

    for (const payload of disallowedPayloads) {
      const res = await dispatcher.dispatchRawInput(
        "peer-1",
        JSON.stringify(payload),
      );
      expect(res).toEqual({ accepted: false, reason: "disallowed-input" });
    }
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it("enforces per-peer input rate limits independently per peer", async () => {
    const { dispatcher, sendCommand, advanceMs } = setup(2);
    const valid = JSON.stringify({ type: "mouse-move", x: 0.1, y: 0.1 });

    expect((await dispatcher.dispatchRawInput("peer-1", valid)).accepted).toBe(
      true,
    );
    expect((await dispatcher.dispatchRawInput("peer-1", valid)).accepted).toBe(
      true,
    );
    expect(await dispatcher.dispatchRawInput("peer-1", valid)).toEqual({
      accepted: false,
      reason: "rate-limited",
    });

    // Another peer is unaffected
    expect((await dispatcher.dispatchRawInput("peer-2", valid)).accepted).toBe(
      true,
    );
    expect(sendCommand).toHaveBeenCalledTimes(3);

    // Window resets after 1000ms
    advanceMs(1_000);
    expect((await dispatcher.dispatchRawInput("peer-1", valid)).accepted).toBe(
      true,
    );
  });
});
