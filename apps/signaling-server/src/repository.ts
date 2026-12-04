/*
 * Injectable storage ports. Rooms hold only session metadata (who is connected where):
 * never screen frames, source code, input payloads or SDP/ICE contents.
 */

export type RoomMember = {
  peerId: string;
  socketId: string;
  email: string;
};

export type Room = {
  roomId: string;
  host: RoomMember;
  /** Approved guests by peer id. */
  guests: Map<string, RoomMember>;
  /** Guests waiting for host approval by peer id. */
  pending: Map<string, RoomMember>;
  createdAt: string;
};

export interface RoomRepository {
  create(room: Room): void;
  get(roomId: string): Room | undefined;
  delete(roomId: string): void;
  list(): Room[];
}

export interface AllowlistRepository {
  has(email: string): Promise<boolean>;
  list(): Promise<string[]>;
  add(email: string): Promise<void>;
  /** Returns whether the entry existed. */
  remove(email: string): Promise<boolean>;
}

export type Repository = {
  rooms: RoomRepository;
  allowlist: AllowlistRepository;
};

export class InMemoryRoomRepository implements RoomRepository {
  private readonly rooms = new Map<string, Room>();

  create(room: Room): void {
    this.rooms.set(room.roomId, room);
  }

  get(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  delete(roomId: string): void {
    this.rooms.delete(roomId);
  }

  list(): Room[] {
    return [...this.rooms.values()];
  }
}

/** Starts empty: nobody but administrators is authorized until entries are added. */
export class InMemoryAllowlistRepository implements AllowlistRepository {
  private readonly emails = new Set<string>();

  async has(email: string): Promise<boolean> {
    return this.emails.has(email);
  }

  async list(): Promise<string[]> {
    return [...this.emails].sort();
  }

  async add(email: string): Promise<void> {
    this.emails.add(email);
  }

  async remove(email: string): Promise<boolean> {
    return this.emails.delete(email);
  }
}

export function createInMemoryRepository(): Repository {
  return {
    rooms: new InMemoryRoomRepository(),
    allowlist: new InMemoryAllowlistRepository(),
  };
}
