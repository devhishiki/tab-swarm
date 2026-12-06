import {
  type InputEvent,
  MAX_WHEEL_DELTA,
  NAMED_KEYS,
  parseInputEvent,
} from "@tab-swarm/shared";

const ALLOWED_NAMED_KEYS = new Set<string>(NAMED_KEYS);

function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampWheelDelta(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_WHEEL_DELTA, Math.max(-MAX_WHEEL_DELTA, value));
}

export interface PointerPositionInput {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number };
}

export function normalizePointerCoordinates(
  input: PointerPositionInput,
): { x: number; y: number } | null {
  if (input.rect.width <= 0 || input.rect.height <= 0) {
    return null;
  }
  return {
    x: clampNormalized((input.clientX - input.rect.left) / input.rect.width),
    y: clampNormalized((input.clientY - input.rect.top) / input.rect.height),
  };
}

export function mapMouseEventToDomInput(
  action: "move" | "down" | "up",
  event: { clientX: number; clientY: number; button: number },
  rect: { left: number; top: number; width: number; height: number },
): InputEvent | null {
  // Permit primary (left, button === 0) actions only; block middle/right clicks.
  if (action !== "move" && event.button !== 0) {
    return null;
  }
  const coords = normalizePointerCoordinates({
    clientX: event.clientX,
    clientY: event.clientY,
    rect,
  });
  if (!coords) {
    return null;
  }

  const candidate =
    action === "move"
      ? { type: "mouse-move", x: coords.x, y: coords.y }
      : {
          type: "mouse-button",
          action,
          button: "left",
          x: coords.x,
          y: coords.y,
        };

  const parsed = parseInputEvent(candidate);
  return parsed.success ? parsed.data : null;
}

export function mapWheelEventToDomInput(
  event: {
    clientX: number;
    clientY: number;
    deltaX: number;
    deltaY: number;
  },
  rect: { left: number; top: number; width: number; height: number },
): InputEvent | null {
  const coords = normalizePointerCoordinates({
    clientX: event.clientX,
    clientY: event.clientY,
    rect,
  });
  if (!coords) {
    return null;
  }

  const parsed = parseInputEvent({
    type: "wheel",
    x: coords.x,
    y: coords.y,
    deltaX: clampWheelDelta(event.deltaX),
    deltaY: clampWheelDelta(event.deltaY),
  });
  return parsed.success ? parsed.data : null;
}

export function mapKeyEventToDomInput(
  action: "down" | "up",
  event: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
  },
): InputEvent | null {
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }
  if (event.key === "Insert") {
    return null;
  }

  const normalizedKey = event.key === " " ? "Space" : event.key;
  const isPrintable = /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(normalizedKey);

  if (!isPrintable && !ALLOWED_NAMED_KEYS.has(normalizedKey)) {
    return null;
  }

  const parsed = parseInputEvent({
    type: "key",
    action,
    key: normalizedKey,
    ...(event.shiftKey ? { shift: true } : {}),
  });
  return parsed.success ? parsed.data : null;
}
