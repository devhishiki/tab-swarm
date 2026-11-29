import { describe, expect, it } from "vitest";
import {
  MAX_ICE_CANDIDATE_BYTES,
  MAX_SDP_BYTES,
  parseClientMessage,
  parseServerMessage,
} from "./index.js";

const roomId = "3b241101-e2bb-4255-8caf-4136c566a962";
const peerId = "peer_abc-123";

describe("client signaling messages", () => {
  const valid = [
    { type: "create-room" },
    { type: "join-room", roomId },
    { type: "approve-guest", roomId, guestPeerId: peerId },
    { type: "reject-guest", roomId, guestPeerId: peerId },
    { type: "leave-room", roomId },
    { type: "kick-guest", roomId, guestPeerId: peerId },
    { type: "offer", roomId, toPeerId: peerId, sdp: "v=0\r\n" },
    { type: "answer", roomId, toPeerId: peerId, sdp: "v=0\r\n" },
    {
      type: "ice-candidate",
      roomId,
      toPeerId: peerId,
      candidate: {
        candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      },
    },
  ];

  it.each(valid)("accepts $type", (message) => {
    expect(parseClientMessage(message).success).toBe(true);
  });

  it("rejects unknown message types", () => {
    expect(parseClientMessage({ type: "run-cdp" }).success).toBe(false);
  });

  it("rejects room ids that are not UUID v4", () => {
    for (const bad of [
      "room-1",
      "123",
      "3b241101-e2bb-1255-8caf-4136c566a962", // version 1
      "",
    ]) {
      expect(
        parseClientMessage({ type: "join-room", roomId: bad }).success,
      ).toBe(false);
    }
  });

  it("rejects a client-supplied fromPeerId (sender identity is server-stamped)", () => {
    const result = parseClientMessage({
      type: "offer",
      roomId,
      toPeerId: peerId,
      fromPeerId: "spoofed",
      sdp: "v=0",
    });
    expect(result.success).toBe(false);
  });

  it("rejects extra fields on every message", () => {
    expect(
      parseClientMessage({ type: "create-room", admin: true }).success,
    ).toBe(false);
  });

  it("rejects malformed peer ids", () => {
    for (const bad of ["", "a b", "../x", "x".repeat(129)]) {
      expect(
        parseClientMessage({ type: "approve-guest", roomId, guestPeerId: bad })
          .success,
      ).toBe(false);
    }
  });

  it("bounds SDP to 64 KB", () => {
    const at = parseClientMessage({
      type: "offer",
      roomId,
      toPeerId: peerId,
      sdp: "a".repeat(MAX_SDP_BYTES),
    });
    const over = parseClientMessage({
      type: "offer",
      roomId,
      toPeerId: peerId,
      sdp: "a".repeat(MAX_SDP_BYTES + 1),
    });
    expect(at.success).toBe(true);
    expect(over.success).toBe(false);
  });

  it("bounds SDP by bytes, not characters", () => {
    // 3 bytes per character: 30000 characters is 90000 bytes.
    const result = parseClientMessage({
      type: "answer",
      roomId,
      toPeerId: peerId,
      sdp: "あ".repeat(30000),
    });
    expect(result.success).toBe(false);
  });

  it("bounds ICE candidates to 4 KB", () => {
    const make = (candidate: string) =>
      parseClientMessage({
        type: "ice-candidate",
        roomId,
        toPeerId: peerId,
        candidate: { candidate },
      });
    expect(make("a".repeat(MAX_ICE_CANDIDATE_BYTES)).success).toBe(true);
    expect(make("a".repeat(MAX_ICE_CANDIDATE_BYTES + 1)).success).toBe(false);
  });

  it("rejects empty SDP", () => {
    expect(
      parseClientMessage({ type: "offer", roomId, toPeerId: peerId, sdp: "" })
        .success,
    ).toBe(false);
  });

  it("validation errors never echo the offending value", () => {
    const secret = "super-secret-sdp-value";
    const result = parseClientMessage({
      type: "offer",
      roomId,
      toPeerId: "bad id",
      sdp: secret,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error)).not.toContain("bad id");
      expect(JSON.stringify(result.error)).not.toContain(secret);
      expect(result.error.code).toBe("validation_failed");
      expect(result.error.issues[0]?.path).toEqual(["toPeerId"]);
    }
  });
});

describe("server signaling messages", () => {
  const valid = [
    { type: "room-created", roomId, hostPeerId: peerId },
    {
      type: "join-request",
      roomId,
      guestPeerId: peerId,
      guestEmail: "guest@example.com",
    },
    { type: "guest-joined", roomId, hostPeerId: "host", guestPeerId: peerId },
    { type: "leave-room", roomId, fromPeerId: peerId },
    { type: "room-closed", roomId, reason: "host-left" },
    { type: "room-error", code: "room-full", roomId, message: "Room is full" },
    { type: "room-error", code: "forbidden" },
    { type: "offer", roomId, fromPeerId: peerId, sdp: "v=0" },
    { type: "answer", roomId, fromPeerId: peerId, sdp: "v=0" },
    {
      type: "ice-candidate",
      roomId,
      fromPeerId: peerId,
      candidate: { candidate: "candidate:1" },
    },
  ];

  it.each(valid)("accepts $type", (message) => {
    expect(parseServerMessage(message).success).toBe(true);
  });

  it("requires the server-stamped fromPeerId on relayed messages", () => {
    expect(
      parseServerMessage({ type: "offer", roomId, sdp: "v=0" }).success,
    ).toBe(false);
  });

  it("rejects unknown room-error codes and oversized messages", () => {
    expect(
      parseServerMessage({ type: "room-error", code: "boom" }).success,
    ).toBe(false);
    expect(
      parseServerMessage({
        type: "room-error",
        code: "forbidden",
        message: "x".repeat(257),
      }).success,
    ).toBe(false);
  });

  it("rejects room-closed with an unknown reason", () => {
    expect(
      parseServerMessage({ type: "room-closed", roomId, reason: "because" })
        .success,
    ).toBe(false);
  });
});
