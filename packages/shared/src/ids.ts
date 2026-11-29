import { z } from "zod";
import { MAX_PEER_ID_LENGTH } from "./limits.js";
import { utf8ByteLength } from "./validation.js";

/** A string whose UTF-8 encoding is at most `maxBytes` long (and at least one byte). */
export function boundedString(maxBytes: number) {
  return z
    .string()
    .min(1)
    .max(maxBytes)
    .refine((value) => utf8ByteLength(value) <= maxBytes, {
      message: "string exceeds byte limit",
    });
}

/** Unguessable room identifier: UUID v4 (122 random bits). */
export const RoomIdSchema = z.uuid({ version: "v4" });
export type RoomId = z.infer<typeof RoomIdSchema>;

/** Server-issued peer identifier (opaque, URL-safe). */
export const PeerIdSchema = z
  .string()
  .min(1)
  .max(MAX_PEER_ID_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/);
export type PeerId = z.infer<typeof PeerIdSchema>;
