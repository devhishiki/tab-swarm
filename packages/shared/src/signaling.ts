import { z } from "zod";
import { boundedString, PeerIdSchema, RoomIdSchema } from "./ids.js";
import {
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ICE_CANDIDATE_BYTES,
  MAX_SDP_BYTES,
} from "./limits.js";
import { type ValidationResult, validate } from "./validation.js";

/*
 * Signaling protocol. Every message is a strict object (unknown fields are rejected)
 * discriminated by `type`.
 *
 * Sender identity is never taken from the client: client->server relay messages
 * carry `toPeerId` only, and the server stamps `fromPeerId` on the message it
 * forwards. A client that sends `fromPeerId` is rejected.
 */

const sdp = boundedString(MAX_SDP_BYTES);

/** ICE candidate payload (mirrors `RTCIceCandidateInit`), candidate string <= 4 KB. */
export const IceCandidateSchema = z.strictObject({
  candidate: boundedString(MAX_ICE_CANDIDATE_BYTES),
  sdpMid: z.string().max(256).nullable().optional(),
  sdpMLineIndex: z.number().int().min(0).max(65535).nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
});
export type IceCandidate = z.infer<typeof IceCandidateSchema>;

// ---------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------

export const CreateRoomSchema = z.strictObject({
  type: z.literal("create-room"),
});

export const JoinRoomSchema = z.strictObject({
  type: z.literal("join-room"),
  roomId: RoomIdSchema,
});

export const ApproveGuestSchema = z.strictObject({
  type: z.literal("approve-guest"),
  roomId: RoomIdSchema,
  guestPeerId: PeerIdSchema,
});

export const RejectGuestSchema = z.strictObject({
  type: z.literal("reject-guest"),
  roomId: RoomIdSchema,
  guestPeerId: PeerIdSchema,
});

export const LeaveRoomSchema = z.strictObject({
  type: z.literal("leave-room"),
  roomId: RoomIdSchema,
});

export const KickGuestSchema = z.strictObject({
  type: z.literal("kick-guest"),
  roomId: RoomIdSchema,
  guestPeerId: PeerIdSchema,
});

export const OfferSchema = z.strictObject({
  type: z.literal("offer"),
  roomId: RoomIdSchema,
  toPeerId: PeerIdSchema,
  sdp,
});

export const AnswerSchema = z.strictObject({
  type: z.literal("answer"),
  roomId: RoomIdSchema,
  toPeerId: PeerIdSchema,
  sdp,
});

export const IceCandidateMessageSchema = z.strictObject({
  type: z.literal("ice-candidate"),
  roomId: RoomIdSchema,
  toPeerId: PeerIdSchema,
  candidate: IceCandidateSchema,
});

export const ClientMessageSchema = z.discriminatedUnion("type", [
  CreateRoomSchema,
  JoinRoomSchema,
  ApproveGuestSchema,
  RejectGuestSchema,
  LeaveRoomSchema,
  KickGuestSchema,
  OfferSchema,
  AnswerSchema,
  IceCandidateMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ---------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------

export const RoomCreatedSchema = z.strictObject({
  type: z.literal("room-created"),
  roomId: RoomIdSchema,
  hostPeerId: PeerIdSchema,
});

/** Sent to the host when a guest asks to join; the host answers approve/reject. */
export const JoinRequestSchema = z.strictObject({
  type: z.literal("join-request"),
  roomId: RoomIdSchema,
  guestPeerId: PeerIdSchema,
  guestEmail: z.email().max(320),
});

/** Sent to the host and the approved guest once the guest is in the room. */
export const GuestJoinedSchema = z.strictObject({
  type: z.literal("guest-joined"),
  roomId: RoomIdSchema,
  hostPeerId: PeerIdSchema,
  guestPeerId: PeerIdSchema,
});

/** Sent to the host when a guest (approved or pending) leaves; `fromPeerId` is server-stamped. */
export const PeerLeftSchema = z.strictObject({
  type: z.literal("leave-room"),
  roomId: RoomIdSchema,
  fromPeerId: PeerIdSchema,
});

export const ROOM_CLOSED_REASONS = [
  "host-left",
  "kicked",
  "revoked",
  "expired",
] as const;
export const RoomClosedSchema = z.strictObject({
  type: z.literal("room-closed"),
  roomId: RoomIdSchema,
  reason: z.enum(ROOM_CLOSED_REASONS),
});

export const ROOM_ERROR_CODES = [
  "unauthenticated",
  "forbidden",
  "invalid-message",
  "rate-limited",
  "room-not-found",
  "room-full",
  "join-rejected",
  "peer-not-found",
  "not-host",
] as const;
export const RoomErrorSchema = z.strictObject({
  type: z.literal("room-error"),
  code: z.enum(ROOM_ERROR_CODES),
  roomId: RoomIdSchema.optional(),
  message: z.string().max(MAX_ERROR_MESSAGE_LENGTH).optional(),
});

export const RelayedOfferSchema = z.strictObject({
  type: z.literal("offer"),
  roomId: RoomIdSchema,
  fromPeerId: PeerIdSchema,
  sdp,
});

export const RelayedAnswerSchema = z.strictObject({
  type: z.literal("answer"),
  roomId: RoomIdSchema,
  fromPeerId: PeerIdSchema,
  sdp,
});

export const RelayedIceCandidateSchema = z.strictObject({
  type: z.literal("ice-candidate"),
  roomId: RoomIdSchema,
  fromPeerId: PeerIdSchema,
  candidate: IceCandidateSchema,
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  RoomCreatedSchema,
  JoinRequestSchema,
  GuestJoinedSchema,
  PeerLeftSchema,
  RoomClosedSchema,
  RoomErrorSchema,
  RelayedOfferSchema,
  RelayedAnswerSchema,
  RelayedIceCandidateSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export type RoomClosedReason = (typeof ROOM_CLOSED_REASONS)[number];
export type RoomErrorCode = (typeof ROOM_ERROR_CODES)[number];

export function parseClientMessage(
  input: unknown,
): ValidationResult<ClientMessage> {
  return validate(ClientMessageSchema, input);
}

export function parseServerMessage(
  input: unknown,
): ValidationResult<ServerMessage> {
  return validate(ServerMessageSchema, input);
}
