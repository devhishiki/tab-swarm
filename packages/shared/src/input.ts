import { z } from "zod";
import { MAX_INPUT_MESSAGE_BYTES, MAX_WHEEL_DELTA } from "./limits.js";
import {
  utf8ByteLength,
  type ValidationResult,
  validate,
} from "./validation.js";

/*
 * Allowlist-based DOM input events carried over the `RTCDataChannel` (guest -> host).
 *
 * Everything is denied unless explicitly permitted:
 *  - keys: a single printable character, or one of NAMED_KEYS, with an optional
 *    `shift` flag. There is no way to express Meta/Ctrl/Alt (the objects are strict,
 *    so `ctrlKey`, `metaKey`, `altKey`, `modifiers`, ... are rejected, even when
 *    false), which blocks paste (Cmd/Ctrl+V), Shift+Insert (`Insert` is not
 *    allowlisted), DevTools, tab close and file open shortcuts.
 *  - no CDP `commands` arrays or raw `nativeVirtualKeyCode` fields (unknown keys fail).
 *  - mouse: normalized 0..1 coordinates and the primary (`left`) button only.
 *  - wheel: finite, bounded deltas.
 *
 * Space is sent as the named key `Space` (never as a literal " ").
 */

export const NAMED_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Backspace",
  "Delete",
  "Enter",
  "Tab",
  "Escape",
  "Space",
] as const;
export type NamedKey = (typeof NAMED_KEYS)[number];

/** Exactly one printable code point: a letter, number, punctuation or symbol (not whitespace/control/format). */
const PRINTABLE_CHARACTER = /^[\p{L}\p{N}\p{P}\p{S}]$/u;

const printableKey = z.string().regex(PRINTABLE_CHARACTER);
const namedKey = z.enum(NAMED_KEYS);

const normalized = z.number().min(0).max(1);

export const KeyInputSchema = z.strictObject({
  type: z.literal("key"),
  action: z.enum(["down", "up"]),
  key: z.union([namedKey, printableKey]),
  shift: z.boolean().optional(),
});

export const MouseMoveInputSchema = z.strictObject({
  type: z.literal("mouse-move"),
  x: normalized,
  y: normalized,
});

export const MouseButtonInputSchema = z.strictObject({
  type: z.literal("mouse-button"),
  action: z.enum(["down", "up"]),
  button: z.literal("left"),
  x: normalized,
  y: normalized,
});

export const WheelInputSchema = z.strictObject({
  type: z.literal("wheel"),
  x: normalized,
  y: normalized,
  deltaX: z.number().min(-MAX_WHEEL_DELTA).max(MAX_WHEEL_DELTA),
  deltaY: z.number().min(-MAX_WHEEL_DELTA).max(MAX_WHEEL_DELTA),
});

export const InputEventSchema = z.discriminatedUnion("type", [
  KeyInputSchema,
  MouseMoveInputSchema,
  MouseButtonInputSchema,
  WheelInputSchema,
]);
export type InputEvent = z.infer<typeof InputEventSchema>;

/** Validate an already-parsed input payload. */
export function parseInputEvent(input: unknown): ValidationResult<InputEvent> {
  return validate(InputEventSchema, input);
}

/**
 * Validate a raw `RTCDataChannel` text message: the byte cap is enforced before
 * `JSON.parse`, so oversized messages are never parsed.
 */
export function parseInputMessage(raw: string): ValidationResult<InputEvent> {
  if (
    raw.length > MAX_INPUT_MESSAGE_BYTES ||
    utf8ByteLength(raw) > MAX_INPUT_MESSAGE_BYTES
  ) {
    return {
      success: false,
      error: { code: "payload_too_large", issues: [] },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { success: false, error: { code: "invalid_json", issues: [] } };
  }
  return parseInputEvent(parsed);
}
