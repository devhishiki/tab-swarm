import { describe, expect, it } from "vitest";
import {
  mapKeyEventToDomInput,
  mapMouseEventToDomInput,
  mapWheelEventToDomInput,
} from "./domInputMapper.js";

describe("viewer DOM input allowlist mapper", () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };

  it("normalizes primary left-button mouse and bounded wheel events", () => {
    expect(
      mapMouseEventToDomInput(
        "down",
        { clientX: 200, clientY: 100, button: 0 },
        rect,
      ),
    ).toEqual({
      type: "mouse-button",
      action: "down",
      button: "left",
      x: 0.5,
      y: 0.5,
    });

    // Blocks right-click (2) and middle-click (1)
    expect(
      mapMouseEventToDomInput(
        "down",
        { clientX: 200, clientY: 100, button: 2 },
        rect,
      ),
    ).toBeNull();
    expect(
      mapMouseEventToDomInput(
        "up",
        { clientX: 200, clientY: 100, button: 1 },
        rect,
      ),
    ).toBeNull();

    expect(
      mapWheelEventToDomInput(
        { clientX: 150, clientY: 75, deltaX: 0, deltaY: 2500 },
        rect,
      ),
    ).toEqual({ type: "wheel", x: 0.25, y: 0.25, deltaX: 0, deltaY: 1000 });
  });

  it("permits printable/safe keys with optional Shift and blocks modifier shortcuts", () => {
    expect(
      mapKeyEventToDomInput("down", {
        key: "ArrowDown",
        shiftKey: true,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      }),
    ).toEqual({ type: "key", action: "down", key: "ArrowDown", shift: true });

    expect(
      mapKeyEventToDomInput("down", {
        key: " ",
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      }),
    ).toEqual({ type: "key", action: "down", key: "Space" });

    expect(
      mapKeyEventToDomInput("down", {
        key: "v",
        shiftKey: false,
        ctrlKey: true,
        altKey: false,
        metaKey: false,
      }),
    ).toBeNull();

    expect(
      mapKeyEventToDomInput("down", {
        key: "v",
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: true,
      }),
    ).toBeNull();

    expect(
      mapKeyEventToDomInput("down", {
        key: "Insert",
        shiftKey: true,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      }),
    ).toBeNull();
  });
});
