import {
  type InputEvent,
  MAX_INPUT_MESSAGE_BYTES,
  parseInputMessage,
  utf8ByteLength,
} from "@tab-swarm/shared";
import type { PeerRateLimiter } from "./rateLimiter.js";

export interface ViewportSize {
  width: number;
  height: number;
}

export interface CdpCommand {
  method: "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent";
  params: Record<string, unknown>;
}

export type CdpSendCommand = (
  target: { tabId: number },
  method: CdpCommand["method"],
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface DispatchInputResult {
  accepted: boolean;
  reason?:
    | "invalid-type"
    | "payload-too-large"
    | "rate-limited"
    | "disallowed-input"
    | "dispatch-failed";
}

const CDP_SHIFT_MODIFIER = 8;
const DEFAULT_VIEWPORT: ViewportSize = { width: 1280, height: 720 };

function toViewportPoint(
  x: number,
  y: number,
  viewport: ViewportSize,
): { x: number; y: number } {
  const safeWidth =
    Number.isFinite(viewport.width) && viewport.width > 0
      ? viewport.width
      : DEFAULT_VIEWPORT.width;
  const safeHeight =
    Number.isFinite(viewport.height) && viewport.height > 0
      ? viewport.height
      : DEFAULT_VIEWPORT.height;
  return {
    x: Math.round(x * safeWidth),
    y: Math.round(y * safeHeight),
  };
}

/**
 * Translate a strictly allowlisted `@tab-swarm/shared` `InputEvent` into a single
 * CDP `Input.dispatchMouseEvent` or `Input.dispatchKeyEvent` command.
 * Never includes Meta/Ctrl/Alt modifiers, `commands` arrays, or `nativeVirtualKeyCode`.
 */
export function inputEventToCdpCommand(
  event: InputEvent,
  viewport: ViewportSize,
): CdpCommand {
  switch (event.type) {
    case "mouse-move": {
      const point = toViewportPoint(event.x, event.y, viewport);
      return {
        method: "Input.dispatchMouseEvent",
        params: {
          type: "mouseMoved",
          x: point.x,
          y: point.y,
        },
      };
    }
    case "mouse-button": {
      const point = toViewportPoint(event.x, event.y, viewport);
      return {
        method: "Input.dispatchMouseEvent",
        params: {
          type: event.action === "down" ? "mousePressed" : "mouseReleased",
          x: point.x,
          y: point.y,
          button: "left",
          clickCount: 1,
        },
      };
    }
    case "wheel": {
      const point = toViewportPoint(event.x, event.y, viewport);
      return {
        method: "Input.dispatchMouseEvent",
        params: {
          type: "mouseWheel",
          x: point.x,
          y: point.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        },
      };
    }
    case "key": {
      const key = event.key === "Space" ? " " : event.key;
      const isTextKey =
        event.action === "down" &&
        (key === " " || key === "Enter" || [...key].length === 1);
      const textValue = key === "Enter" ? "\r" : key;

      return {
        method: "Input.dispatchKeyEvent",
        params: {
          type: event.action === "down" ? "keyDown" : "keyUp",
          key,
          ...(event.shift ? { modifiers: CDP_SHIFT_MODIFIER } : {}),
          ...(isTextKey ? { text: textValue } : {}),
        },
      };
    }
  }
}

export interface CdpInputDispatcherDeps {
  tabId: number;
  sendCommand: CdpSendCommand;
  rateLimiter: PeerRateLimiter;
  getViewport: () => ViewportSize;
}

export function createCdpInputDispatcher(deps: CdpInputDispatcherDeps) {
  return {
    async dispatchRawInput(
      guestPeerId: string,
      raw: unknown,
    ): Promise<DispatchInputResult> {
      if (typeof raw !== "string") {
        return { accepted: false, reason: "invalid-type" };
      }

      if (
        raw.length > MAX_INPUT_MESSAGE_BYTES ||
        utf8ByteLength(raw) > MAX_INPUT_MESSAGE_BYTES
      ) {
        return { accepted: false, reason: "payload-too-large" };
      }

      if (!deps.rateLimiter.allow(guestPeerId)) {
        return { accepted: false, reason: "rate-limited" };
      }

      const parsed = parseInputMessage(raw);
      if (!parsed.success) {
        return { accepted: false, reason: "disallowed-input" };
      }

      const command = inputEventToCdpCommand(parsed.data, deps.getViewport());
      try {
        await deps.sendCommand(
          { tabId: deps.tabId },
          command.method,
          command.params,
        );
        return { accepted: true };
      } catch {
        return { accepted: false, reason: "dispatch-failed" };
      }
    },
  };
}
