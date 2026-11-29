import { describe, expect, it } from "vitest";
import {
  MAX_INPUT_MESSAGE_BYTES,
  NAMED_KEYS,
  parseInputEvent,
  parseInputMessage,
} from "./index.js";

const key = (k: string, extra: Record<string, unknown> = {}) => ({
  type: "key",
  action: "down",
  key: k,
  ...extra,
});

describe("allowlisted key input", () => {
  it.each(NAMED_KEYS)("accepts named key %s", (name) => {
    expect(parseInputEvent(key(name)).success).toBe(true);
    expect(parseInputEvent(key(name, { shift: true })).success).toBe(true);
  });

  it.each(["a", "Z", "0", "!", "~", "{", "é", "あ", "😀"])(
    "accepts printable %s",
    (c) => {
      expect(parseInputEvent(key(c)).success).toBe(true);
    },
  );

  it("accepts key up and Shift+Tab", () => {
    expect(
      parseInputEvent({ type: "key", action: "up", key: "Tab", shift: true })
        .success,
    ).toBe(true);
  });

  it.each([
    ["Meta", ["Meta"]],
    ["Control", ["Control"]],
    ["Alt", ["Alt"]],
    ["Insert (Shift+Insert paste)", ["Insert"]],
    ["F12 (DevTools)", ["F12"]],
    ["Shift key itself", ["Shift"]],
    ["literal space (must be Space)", [" "]],
    ["control character", ["\u0000"]],
    ["newline", ["\n"]],
    ["multi-character string", ["ab"]],
    ["empty", [""]],
    ["unlisted name", ["ContextMenu"]],
  ])("rejects %s", (_label, [k]) => {
    expect(parseInputEvent(key(k as string)).success).toBe(false);
  });

  it.each([
    ["ctrlKey", { ctrlKey: true }],
    ["ctrlKey false", { ctrlKey: false }],
    ["metaKey", { metaKey: true }],
    ["altKey", { altKey: true }],
    ["ctrl", { ctrl: true }],
    ["meta", { meta: true }],
    ["alt", { alt: true }],
    ["modifiers", { modifiers: ["Control"] }],
    ["commands", { commands: ["Input.insertText"] }],
    ["nativeVirtualKeyCode", { nativeVirtualKeyCode: 86 }],
    ["windowsVirtualKeyCode", { windowsVirtualKeyCode: 86 }],
  ])("rejects Ctrl+V / paste shapes carrying %s", (_label, extra) => {
    expect(parseInputEvent(key("v", extra)).success).toBe(false);
  });

  it("rejects non-boolean shift and bad actions", () => {
    expect(parseInputEvent(key("a", { shift: "yes" })).success).toBe(false);
    expect(
      parseInputEvent({ type: "key", action: "press", key: "a" }).success,
    ).toBe(false);
  });

  it("rejects CDP command payloads outright", () => {
    expect(
      parseInputEvent({ type: "Input.dispatchKeyEvent", commands: ["paste"] })
        .success,
    ).toBe(false);
    expect(parseInputEvent({ type: "paste", text: "x" }).success).toBe(false);
  });
});

describe("allowlisted mouse and wheel input", () => {
  it("accepts normalized primary-button actions", () => {
    expect(parseInputEvent({ type: "mouse-move", x: 0, y: 1 }).success).toBe(
      true,
    );
    for (const action of ["down", "up"]) {
      expect(
        parseInputEvent({
          type: "mouse-button",
          action,
          button: "left",
          x: 0.5,
          y: 0.25,
        }).success,
      ).toBe(true);
    }
  });

  it.each(["right", "middle", "back", "forward", "", 0, 1, 2])(
    "rejects button %s",
    (button) => {
      expect(
        parseInputEvent({
          type: "mouse-button",
          action: "down",
          button,
          x: 0.5,
          y: 0.5,
        }).success,
      ).toBe(false);
    },
  );

  it("requires a button on mouse-button events", () => {
    expect(
      parseInputEvent({ type: "mouse-button", action: "down", x: 0.5, y: 0.5 })
        .success,
    ).toBe(false);
  });

  it.each([
    -0.01,
    1.01,
    100,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "0.5",
    null,
  ])("rejects non-normalized coordinate %s", (x) => {
    expect(parseInputEvent({ type: "mouse-move", x, y: 0.5 }).success).toBe(
      false,
    );
    expect(parseInputEvent({ type: "mouse-move", x: 0.5, y: x }).success).toBe(
      false,
    );
  });

  it("accepts bounded wheel events and rejects unbounded ones", () => {
    expect(
      parseInputEvent({
        type: "wheel",
        x: 0.5,
        y: 0.5,
        deltaX: 0,
        deltaY: -120,
      }).success,
    ).toBe(true);
    expect(
      parseInputEvent({
        type: "wheel",
        x: 0.5,
        y: 0.5,
        deltaX: 0,
        deltaY: 1000,
      }).success,
    ).toBe(true);
    expect(
      parseInputEvent({
        type: "wheel",
        x: 0.5,
        y: 0.5,
        deltaX: 0,
        deltaY: 1001,
      }).success,
    ).toBe(false);
    expect(
      parseInputEvent({
        type: "wheel",
        x: 0.5,
        y: 0.5,
        deltaX: -1001,
        deltaY: 0,
      }).success,
    ).toBe(false);
    expect(
      parseInputEvent({
        type: "wheel",
        x: 0.5,
        y: 0.5,
        deltaX: 0,
        deltaY: Number.POSITIVE_INFINITY,
      }).success,
    ).toBe(false);
  });

  it("rejects extra fields on mouse events", () => {
    expect(
      parseInputEvent({ type: "mouse-move", x: 0.5, y: 0.5, commands: [] })
        .success,
    ).toBe(false);
  });
});

describe("parseInputMessage (raw DataChannel text)", () => {
  it("parses a valid message", () => {
    const result = parseInputMessage(JSON.stringify(key("a")));
    expect(result.success).toBe(true);
  });

  it("rejects invalid JSON", () => {
    const result = parseInputMessage("{not json");
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe("invalid_json");
  });

  it("rejects oversized messages before parsing them", () => {
    const oversized = JSON.stringify(
      key("a", { pad: "x".repeat(MAX_INPUT_MESSAGE_BYTES) }),
    );
    const result = parseInputMessage(oversized);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe("payload_too_large");
  });

  it("enforces the cap in bytes, not characters", () => {
    const multibyte = `"${"あ".repeat(MAX_INPUT_MESSAGE_BYTES / 3 + 10)}"`;
    expect(multibyte.length).toBeLessThan(MAX_INPUT_MESSAGE_BYTES);
    const result = parseInputMessage(multibyte);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe("payload_too_large");
  });

  it("validation errors do not echo input", () => {
    const result = parseInputMessage(
      JSON.stringify(key("a", { ctrlKey: true, secret: "hunter2" })),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error)).not.toContain("hunter2");
      expect(result.error.issues.length).toBeGreaterThan(0);
    }
  });
});
