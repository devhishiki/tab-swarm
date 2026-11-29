import { z } from "zod";
import { RoomIdSchema } from "./ids.js";
import { MAX_EMAIL_LENGTH } from "./limits.js";
import { type ValidationResult, validate } from "./validation.js";

/*
 * Structured audit log entries. Entries are strict objects holding metadata only:
 * there is no field for keystrokes, DOM text, raw tokens, Authorization headers or
 * SDP/ICE contents, and extra fields (e.g. `token`, `sdp`) are rejected.
 */

export const ROOM_AUDIT_EVENT_TYPES = [
  "room-created",
  "join-requested",
  "guest-approved",
  "guest-rejected",
  "guest-joined",
  "room-left",
  "guest-kicked",
  "room-closed",
] as const;

export const ACCESS_AUDIT_EVENT_TYPES = [
  "auth-rejected",
  "allowlist-rejected",
  "access-revoked",
] as const;

export const ACCESS_AUDIT_REASONS = [
  "invalid-token",
  "expired-token",
  "origin-not-allowed",
  "not-allowlisted",
  "allowlist-removed",
  "not-admin",
] as const;

const timestamp = z.iso.datetime();
const actorEmail = z.email().max(MAX_EMAIL_LENGTH);

/** Room lifecycle event: the authenticated actor and the room are always known. */
export const RoomAuditEntrySchema = z.strictObject({
  timestamp,
  actorEmail,
  roomId: RoomIdSchema,
  eventType: z.enum(ROOM_AUDIT_EVENT_TYPES),
});

/**
 * Authentication/authorization rejection or revocation. The actor is unknown when
 * the token could not be verified and there may be no room, so those fields are
 * omitted rather than filled with placeholders.
 */
export const AccessAuditEntrySchema = z.strictObject({
  timestamp,
  actorEmail: actorEmail.optional(),
  roomId: RoomIdSchema.optional(),
  eventType: z.enum(ACCESS_AUDIT_EVENT_TYPES),
  reason: z.enum(ACCESS_AUDIT_REASONS).optional(),
});

export const AuditEntrySchema = z.union([
  RoomAuditEntrySchema,
  AccessAuditEntrySchema,
]);

export type RoomAuditEntry = z.infer<typeof RoomAuditEntrySchema>;
export type AccessAuditEntry = z.infer<typeof AccessAuditEntrySchema>;
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export function parseAuditEntry(input: unknown): ValidationResult<AuditEntry> {
  return validate(AuditEntrySchema, input);
}
