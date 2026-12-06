import { RoomIdSchema, type ServerMessage } from "@tab-swarm/shared";
import { describe, expect, it } from "vitest";
import { InMemoryRoomRepository } from "./repository.js";
import { RoomService, type Sender } from "./room-service.js";

function makeHarness(maxGuests = 6) {
  const sent: Array<{ socketId: string; message: ServerMessage }> = [];
  const rooms = new InMemoryRoomRepository();
  const service = new RoomService(
    rooms,
    (socketId, message) => sent.push({ socketId, message }),
    maxGuests,
  );
  const forSocket = (socketId: string) =>
    sent.filter((entry) => entry.socketId === socketId).map((e) => e.message);
  const lastFor = (socketId: string) => forSocket(socketId).at(-1);
  return { sent, rooms, service, forSocket, lastFor };
}

const host: Sender = {
  socketId: "s-host",
  peerId: "p-host",
  email: "host@example.com",
};
const guest1: Sender = {
  socketId: "s-g1",
  peerId: "p-g1",
  email: "g1@example.com",
};
const guest2: Sender = {
  socketId: "s-g2",
  peerId: "p-g2",
  email: "g2@example.com",
};
const otherHost: Sender = {
  socketId: "s-other",
  peerId: "p-other",
  email: "other@example.com",
};

describe("RoomService", () => {
  it("creates rooms with UUID v4 ids and requires host approval to join", () => {
    const h = makeHarness();
    h.service.handle(host, { type: "create-room" });
    const created = h.lastFor(host.socketId);
    expect(created?.type).toBe("room-created");
    if (created?.type !== "room-created")
      throw new Error("expected room-created");
    expect(RoomIdSchema.safeParse(created.roomId).success).toBe(true);
    expect(created.hostPeerId).toBe(host.peerId);

    const roomId = created.roomId;
    h.service.handle(guest1, { type: "join-room", roomId });
    expect(h.lastFor(host.socketId)).toEqual({
      type: "join-request",
      roomId,
      guestPeerId: guest1.peerId,
      guestEmail: guest1.email,
    });
    // Guest has not joined yet
    expect(h.forSocket(guest1.socketId)).toEqual([]);

    h.service.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });
    expect(h.lastFor(host.socketId)).toEqual({
      type: "guest-joined",
      roomId,
      hostPeerId: host.peerId,
      guestPeerId: guest1.peerId,
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "guest-joined",
      roomId,
      hostPeerId: host.peerId,
      guestPeerId: guest1.peerId,
    });
  });

  it("enforces host-star relay and blocks guest-to-guest, pending, and cross-room relay", () => {
    const h = makeHarness();
    h.service.handle(host, { type: "create-room" });
    const roomA = (h.lastFor(host.socketId) as { roomId: string }).roomId;

    h.service.handle(otherHost, { type: "create-room" });
    const roomB = (h.lastFor(otherHost.socketId) as { roomId: string }).roomId;

    h.service.handle(guest1, { type: "join-room", roomId: roomA });
    // Pending guest cannot relay yet
    h.service.handle(guest1, {
      type: "offer",
      roomId: roomA,
      toPeerId: host.peerId,
      sdp: "v=0",
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-error",
      code: "forbidden",
      roomId: roomA,
    });

    h.service.handle(host, {
      type: "approve-guest",
      roomId: roomA,
      guestPeerId: guest1.peerId,
    });
    h.service.handle(guest2, { type: "join-room", roomId: roomA });
    h.service.handle(host, {
      type: "approve-guest",
      roomId: roomA,
      guestPeerId: guest2.peerId,
    });

    // Host -> guest1 offer stamps host.peerId
    h.service.handle(host, {
      type: "offer",
      roomId: roomA,
      toPeerId: guest1.peerId,
      sdp: "offer-sdp",
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "offer",
      roomId: roomA,
      fromPeerId: host.peerId,
      sdp: "offer-sdp",
    });

    // guest1 -> host answer & ice-candidate stamp guest1.peerId
    h.service.handle(guest1, {
      type: "answer",
      roomId: roomA,
      toPeerId: host.peerId,
      sdp: "answer-sdp",
    });
    expect(h.lastFor(host.socketId)).toEqual({
      type: "answer",
      roomId: roomA,
      fromPeerId: guest1.peerId,
      sdp: "answer-sdp",
    });

    h.service.handle(guest1, {
      type: "ice-candidate",
      roomId: roomA,
      toPeerId: host.peerId,
      candidate: { candidate: "candidate:1" },
    });
    expect(h.lastFor(host.socketId)).toEqual({
      type: "ice-candidate",
      roomId: roomA,
      fromPeerId: guest1.peerId,
      candidate: { candidate: "candidate:1" },
    });

    // guest1 -> guest2 is blocked
    h.service.handle(guest1, {
      type: "offer",
      roomId: roomA,
      toPeerId: guest2.peerId,
      sdp: "v=0",
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-error",
      code: "forbidden",
      roomId: roomA,
    });

    // Cross-room relay is blocked with room-not-found
    h.service.handle(guest1, {
      type: "offer",
      roomId: roomB,
      toPeerId: otherHost.peerId,
      sdp: "v=0",
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-error",
      code: "room-not-found",
      roomId: roomB,
    });
  });

  it("enforces participant cap, rejection, kicking, and host disconnect cleanup", () => {
    const h = makeHarness(1);
    h.service.handle(host, { type: "create-room" });
    const roomId = (h.lastFor(host.socketId) as { roomId: string }).roomId;

    h.service.handle(guest1, { type: "join-room", roomId });
    // Cap reached while guest1 is pending
    h.service.handle(guest2, { type: "join-room", roomId });
    expect(h.lastFor(guest2.socketId)).toEqual({
      type: "room-error",
      code: "room-full",
      roomId,
    });

    // Non-host cannot approve or reject
    h.service.handle(guest1, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-error",
      code: "not-host",
      roomId,
    });

    // Host rejects guest1 -> frees slot for guest2
    h.service.handle(host, {
      type: "reject-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-error",
      code: "join-rejected",
      roomId,
    });

    h.service.handle(guest2, { type: "join-room", roomId });
    h.service.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest2.peerId,
    });
    expect(h.service.summaries()).toHaveLength(1);
    expect(h.service.summaries()[0]?.guestCount).toBe(1);

    // Kick guest2
    h.service.handle(host, {
      type: "kick-guest",
      roomId,
      guestPeerId: guest2.peerId,
    });
    expect(h.lastFor(guest2.socketId)).toEqual({
      type: "room-closed",
      roomId,
      reason: "kicked",
    });

    // Re-join guest1 and test host disconnect cleanup
    h.service.handle(guest1, { type: "join-room", roomId });
    h.service.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });
    h.service.disconnect(host.socketId);
    expect(h.lastFor(guest1.socketId)).toEqual({
      type: "room-closed",
      roomId,
      reason: "host-left",
    });
    expect(h.service.summaries()).toHaveLength(0);
  });

  it("notifies host when an approved guest leaves", () => {
    const h = makeHarness();
    h.service.handle(host, { type: "create-room" });
    const roomId = (h.lastFor(host.socketId) as { roomId: string }).roomId;

    h.service.handle(guest1, { type: "join-room", roomId });
    h.service.handle(host, {
      type: "approve-guest",
      roomId,
      guestPeerId: guest1.peerId,
    });
    h.service.handle(guest1, { type: "leave-room", roomId });

    expect(h.lastFor(host.socketId)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: guest1.peerId,
    });
  });

  it("notifies host when a pending guest disconnects or leaves before approval", () => {
    const h = makeHarness();
    h.service.handle(host, { type: "create-room" });
    const roomId = (h.lastFor(host.socketId) as { roomId: string }).roomId;

    // Pending guest disconnects before approval
    h.service.handle(guest1, { type: "join-room", roomId });
    expect(h.service.summaries()[0]?.pendingCount).toBe(1);

    h.service.disconnect(guest1.socketId);
    expect(h.lastFor(host.socketId)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: guest1.peerId,
    });
    expect(h.service.summaries()[0]?.pendingCount).toBe(0);

    // Pending guest explicitly leaves before approval
    h.service.handle(guest2, { type: "join-room", roomId });
    expect(h.service.summaries()[0]?.pendingCount).toBe(1);

    h.service.handle(guest2, { type: "leave-room", roomId });
    expect(h.lastFor(host.socketId)).toEqual({
      type: "leave-room",
      roomId,
      fromPeerId: guest2.peerId,
    });
    expect(h.service.summaries()[0]?.pendingCount).toBe(0);
  });
});
