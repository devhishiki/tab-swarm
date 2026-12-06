import { randomUUID } from "node:crypto";
import type {
  ClientMessage,
  RoomClosedReason,
  RoomErrorCode,
  ServerMessage,
} from "@tab-swarm/shared";
import { type AuditLogger, noopAuditLogger } from "./audit.js";
import type { Room, RoomMember, RoomRepository } from "./repository.js";

/** The authenticated connection a message came from. `peerId` is assigned by the server. */
export type Sender = {
  socketId: string;
  peerId: string;
  email: string;
};

export type Send = (socketId: string, message: ServerMessage) => void;

export type RoomSummary = {
  roomId: string;
  hostEmail: string;
  guestCount: number;
  pendingCount: number;
  createdAt: string;
};

export const DEFAULT_MAX_GUESTS = 6;

/**
 * Host-star room lifecycle and relay rules. Pure logic over a `RoomRepository` and a
 * `send` function, so it needs no sockets. Authorization (who may create/join) is the
 * caller's job; this class enforces who may do what *inside* a room:
 *
 * - only the host approves, rejects or kicks guests;
 * - a guest is in the room only after the host approved it;
 * - offer/answer/ice-candidate flow only between the host and an approved guest of the
 *   same room, with `fromPeerId` stamped here from the connection, never from the client;
 * - non-members learn nothing about a room: every miss answers `room-not-found`.
 */
export class RoomService {
  /** socket id -> id of the room that socket is in (as host, guest or pending guest). */
  private readonly socketRooms = new Map<string, string>();

  constructor(
    private readonly rooms: RoomRepository,
    private readonly send: Send,
    private readonly maxGuests: number = DEFAULT_MAX_GUESTS,
    private readonly newRoomId: () => string = randomUUID,
    private readonly audit: AuditLogger = noopAuditLogger,
  ) {}

  handle(sender: Sender, message: ClientMessage): void {
    switch (message.type) {
      case "create-room":
        this.createRoom(sender);
        return;
      case "join-room":
        this.joinRoom(sender, message.roomId);
        return;
      case "approve-guest":
        this.approveGuest(sender, message.roomId, message.guestPeerId);
        return;
      case "reject-guest":
        this.rejectGuest(sender, message.roomId, message.guestPeerId);
        return;
      case "leave-room":
        this.leaveRoom(sender, message.roomId);
        return;
      case "kick-guest":
        this.kickGuest(sender, message.roomId, message.guestPeerId);
        return;
      case "offer":
        this.relay(sender, message.roomId, message.toPeerId, (fromPeerId) => ({
          type: "offer",
          roomId: message.roomId,
          fromPeerId,
          sdp: message.sdp,
        }));
        return;
      case "answer":
        this.relay(sender, message.roomId, message.toPeerId, (fromPeerId) => ({
          type: "answer",
          roomId: message.roomId,
          fromPeerId,
          sdp: message.sdp,
        }));
        return;
      case "ice-candidate":
        this.relay(sender, message.roomId, message.toPeerId, (fromPeerId) => ({
          type: "ice-candidate",
          roomId: message.roomId,
          fromPeerId,
          candidate: message.candidate,
        }));
        return;
      default: {
        const unreachable: never = message;
        void unreachable;
        return;
      }
    }
  }

  /** Remove a disconnected socket from its room: a host takes the whole room down. */
  disconnect(socketId: string): void {
    const roomId = this.socketRooms.get(socketId);
    if (roomId === undefined) return;
    const room = this.rooms.get(roomId);
    if (room === undefined) {
      this.socketRooms.delete(socketId);
      return;
    }
    if (room.host.socketId === socketId) {
      this.close(room, "host-left", socketId);
      return;
    }
    this.removeGuest(room, socketId);
  }

  /**
   * Evict a socket due to allowlist revocation or token expiration, notifying the
   * evicted participant (and closing the whole room if they were host).
   */
  evictSocket(
    socketId: string,
    reason: Extract<RoomClosedReason, "revoked" | "expired">,
  ): void {
    const roomId = this.socketRooms.get(socketId);
    if (roomId === undefined) return;
    const room = this.rooms.get(roomId);
    if (room === undefined) {
      this.socketRooms.delete(socketId);
      return;
    }
    if (room.host.socketId === socketId) {
      this.close(room, reason);
      return;
    }
    this.send(socketId, {
      type: "room-closed",
      roomId: room.roomId,
      reason,
    });
    this.removeGuest(room, socketId);
  }

  /** Close a room on behalf of an administrator. Returns false if there is no such room. */
  closeRoom(
    roomId: string,
    reason: RoomClosedReason,
    actorEmail?: string,
  ): boolean {
    const room = this.rooms.get(roomId);
    if (room === undefined) return false;
    this.close(room, reason, undefined, actorEmail);
    return true;
  }

  summaries(): RoomSummary[] {
    return this.rooms.list().map((room) => ({
      roomId: room.roomId,
      hostEmail: room.host.email,
      guestCount: room.guests.size,
      pendingCount: room.pending.size,
      createdAt: room.createdAt,
    }));
  }

  // -------------------------------------------------------------------------

  private createRoom(sender: Sender): void {
    if (this.socketRooms.has(sender.socketId)) {
      this.fail(sender, "invalid-message", undefined, "Already in a room");
      return;
    }
    const roomId = this.newRoomId();
    this.rooms.create({
      roomId,
      host: this.memberOf(sender),
      guests: new Map(),
      pending: new Map(),
      createdAt: new Date().toISOString(),
    });
    this.socketRooms.set(sender.socketId, roomId);
    this.send(sender.socketId, {
      type: "room-created",
      roomId,
      hostPeerId: sender.peerId,
    });
    this.audit.room({
      actorEmail: sender.email,
      roomId,
      eventType: "room-created",
    });
  }

  private joinRoom(sender: Sender, roomId: string): void {
    if (this.socketRooms.has(sender.socketId)) {
      this.fail(sender, "invalid-message", undefined, "Already in a room");
      return;
    }
    const room = this.rooms.get(roomId);
    if (room === undefined) {
      this.fail(sender, "room-not-found", roomId);
      return;
    }
    if (room.guests.size + room.pending.size >= this.maxGuests) {
      this.fail(sender, "room-full", roomId);
      return;
    }
    room.pending.set(sender.peerId, this.memberOf(sender));
    this.socketRooms.set(sender.socketId, roomId);
    this.send(room.host.socketId, {
      type: "join-request",
      roomId,
      guestPeerId: sender.peerId,
      guestEmail: sender.email,
    });
    this.audit.room({
      actorEmail: sender.email,
      roomId,
      eventType: "join-requested",
    });
  }

  private approveGuest(
    sender: Sender,
    roomId: string,
    guestPeerId: string,
  ): void {
    const room = this.hostRoom(sender, roomId);
    if (room === undefined) return;
    const guest = room.pending.get(guestPeerId);
    if (guest === undefined) {
      this.fail(sender, "peer-not-found", roomId);
      return;
    }
    room.pending.delete(guestPeerId);
    room.guests.set(guestPeerId, guest);
    const joined: ServerMessage = {
      type: "guest-joined",
      roomId,
      hostPeerId: room.host.peerId,
      guestPeerId,
    };
    this.send(room.host.socketId, joined);
    this.send(guest.socketId, joined);
    this.audit.room({
      actorEmail: sender.email,
      roomId,
      eventType: "guest-approved",
    });
    this.audit.room({
      actorEmail: guest.email,
      roomId,
      eventType: "guest-joined",
    });
  }

  private rejectGuest(
    sender: Sender,
    roomId: string,
    guestPeerId: string,
  ): void {
    const room = this.hostRoom(sender, roomId);
    if (room === undefined) return;
    const guest = room.pending.get(guestPeerId);
    if (guest === undefined) {
      this.fail(sender, "peer-not-found", roomId);
      return;
    }
    room.pending.delete(guestPeerId);
    this.socketRooms.delete(guest.socketId);
    this.send(guest.socketId, {
      type: "room-error",
      code: "join-rejected",
      roomId,
    });
    this.audit.room({
      actorEmail: sender.email,
      roomId,
      eventType: "guest-rejected",
    });
  }

  private kickGuest(sender: Sender, roomId: string, guestPeerId: string): void {
    const room = this.hostRoom(sender, roomId);
    if (room === undefined) return;
    const guest = room.guests.get(guestPeerId);
    if (guest === undefined) {
      this.fail(sender, "peer-not-found", roomId);
      return;
    }
    room.guests.delete(guestPeerId);
    this.socketRooms.delete(guest.socketId);
    this.send(guest.socketId, {
      type: "room-closed",
      roomId,
      reason: "kicked",
    });
    this.audit.room({
      actorEmail: sender.email,
      roomId,
      eventType: "guest-kicked",
    });
  }

  private leaveRoom(sender: Sender, roomId: string): void {
    const room = this.memberRoom(sender, roomId);
    if (room === undefined) return;
    if (room.host.socketId === sender.socketId) {
      this.close(room, "host-left", sender.socketId);
      return;
    }
    this.removeGuest(room, sender.socketId);
  }

  private relay(
    sender: Sender,
    roomId: string,
    toPeerId: string,
    build: (fromPeerId: string) => ServerMessage,
  ): void {
    const room = this.memberRoom(sender, roomId);
    if (room === undefined) return;
    const senderIsHost = room.host.socketId === sender.socketId;
    if (!senderIsHost && !room.guests.has(sender.peerId)) {
      this.fail(sender, "forbidden", roomId);
      return;
    }
    if (toPeerId === sender.peerId) {
      this.fail(sender, "invalid-message", roomId);
      return;
    }
    const recipient =
      toPeerId === room.host.peerId ? room.host : room.guests.get(toPeerId);
    if (recipient === undefined) {
      this.fail(sender, "peer-not-found", roomId);
      return;
    }
    // Host-star topology: guests never talk to each other.
    if (!senderIsHost && recipient !== room.host) {
      this.fail(sender, "forbidden", roomId);
      return;
    }
    // `fromPeerId` always comes from the authenticated connection.
    this.send(recipient.socketId, build(sender.peerId));
  }

  // -------------------------------------------------------------------------

  private removeGuest(room: Room, socketId: string): void {
    this.socketRooms.delete(socketId);
    for (const [peerId, guest] of room.guests) {
      if (guest.socketId !== socketId) continue;
      room.guests.delete(peerId);
      this.send(room.host.socketId, {
        type: "leave-room",
        roomId: room.roomId,
        fromPeerId: peerId,
      });
      this.audit.room({
        actorEmail: guest.email,
        roomId: room.roomId,
        eventType: "room-left",
      });
      return;
    }
    for (const [peerId, guest] of room.pending) {
      if (guest.socketId !== socketId) continue;
      room.pending.delete(peerId);
      this.audit.room({
        actorEmail: guest.email,
        roomId: room.roomId,
        eventType: "room-left",
      });
      return;
    }
  }

  private close(
    room: Room,
    reason: RoomClosedReason,
    exceptSocketId?: string,
    actorEmail?: string,
  ): void {
    const everyone = [
      room.host,
      ...room.guests.values(),
      ...room.pending.values(),
    ];
    for (const member of everyone) {
      this.socketRooms.delete(member.socketId);
      if (member.socketId === exceptSocketId) continue;
      this.send(member.socketId, {
        type: "room-closed",
        roomId: room.roomId,
        reason,
      });
    }
    this.rooms.delete(room.roomId);
    this.audit.room({
      actorEmail: actorEmail ?? room.host.email,
      roomId: room.roomId,
      eventType: "room-closed",
    });
  }

  /** The room, if `sender` is its host; otherwise answers the sender with an error. */
  private hostRoom(sender: Sender, roomId: string): Room | undefined {
    const room = this.memberRoom(sender, roomId);
    if (room === undefined) return undefined;
    if (room.host.socketId !== sender.socketId) {
      this.fail(sender, "not-host", roomId);
      return undefined;
    }
    return room;
  }

  /** The room, if `sender` belongs to it; otherwise `room-not-found` (never leaks existence). */
  private memberRoom(sender: Sender, roomId: string): Room | undefined {
    if (this.socketRooms.get(sender.socketId) === roomId) {
      const room = this.rooms.get(roomId);
      if (room !== undefined) return room;
    }
    this.fail(sender, "room-not-found", roomId);
    return undefined;
  }

  private memberOf(sender: Sender): RoomMember {
    return {
      peerId: sender.peerId,
      socketId: sender.socketId,
      email: sender.email,
    };
  }

  private fail(
    sender: Sender,
    code: RoomErrorCode,
    roomId?: string,
    message?: string,
  ): void {
    this.send(sender.socketId, {
      type: "room-error",
      code,
      ...(roomId === undefined ? {} : { roomId }),
      ...(message === undefined ? {} : { message }),
    });
  }
}
