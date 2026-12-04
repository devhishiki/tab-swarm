import {
  MAX_EMAIL_LENGTH,
  PeerIdSchema,
  type RoomId,
  RoomIdSchema,
} from "@tab-swarm/shared";
import { z } from "zod";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export const RoomSummarySchema = z.object({
  roomId: RoomIdSchema,
  hostEmail: z.email().max(MAX_EMAIL_LENGTH).optional(),
  hostPeerId: PeerIdSchema.optional(),
  guestCount: z.number().int().min(0).optional(),
  participantCount: z.number().int().min(0).optional(),
  createdAt: z.string().min(1).optional(),
});
export type RoomSummary = z.infer<typeof RoomSummarySchema>;

const RoomsResponseSchema = z.union([
  z.array(RoomSummarySchema),
  z.object({ rooms: z.array(RoomSummarySchema) }),
]);

export const AllowlistEntrySchema = z.object({
  email: z.email().max(MAX_EMAIL_LENGTH),
  addedAt: z.string().min(1).optional(),
  addedBy: z.string().min(1).optional(),
});
export type AllowlistEntry = z.infer<typeof AllowlistEntrySchema>;

const RawAllowlistItemSchema = z.union([
  AllowlistEntrySchema,
  z.email().max(MAX_EMAIL_LENGTH),
]);

const AllowlistResponseSchema = z.union([
  z.array(RawAllowlistItemSchema),
  z.object({ allowlist: z.array(RawAllowlistItemSchema) }),
  z.object({ entries: z.array(RawAllowlistItemSchema) }),
  z.object({ emails: z.array(RawAllowlistItemSchema) }),
]);

const ServerErrorPayloadSchema = z.object({
  error: z.string().min(1).optional(),
  message: z.string().min(1).optional(),
});

export interface AdminApiClient {
  listRooms(): Promise<RoomSummary[]>;
  revokeRoom(roomId: RoomId): Promise<void>;
  listAllowlist(): Promise<AllowlistEntry[]>;
  addAllowlistEmail(email: string): Promise<AllowlistEntry>;
  removeAllowlistEmail(email: string): Promise<void>;
}

export interface AdminApiClientOptions {
  baseUrl: string;
  getToken: () => string | null;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
}

function normalizeAllowlistItem(
  item: z.infer<typeof RawAllowlistItemSchema>,
): AllowlistEntry {
  if (typeof item === "string") {
    return { email: item };
  }
  return item;
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as unknown;
    const parsed = ServerErrorPayloadSchema.safeParse(body);
    if (parsed.success) {
      return (
        parsed.data.message ??
        parsed.data.error ??
        `Request failed with HTTP ${response.status}`
      );
    }
  } catch {
    // Non-JSON error response; fall back to HTTP status message below.
  }
  return `Request failed with HTTP ${response.status}`;
}

export function createAdminApiClient(
  options: AdminApiClientOptions,
): AdminApiClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");

  async function requestJson(
    path: string,
    init: RequestInit = {},
  ): Promise<unknown> {
    const token = options.getToken();
    if (!token) {
      throw new ApiError("Authentication required", 401);
    }

    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (response.status === 401) {
      options.onUnauthorized?.();
    }

    if (!response.ok) {
      const message = await parseErrorMessage(response);
      throw new ApiError(message, response.status);
    }

    if (response.status === 204) {
      return undefined;
    }

    const text = await response.text();
    if (!text) {
      return undefined;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ApiError("Server returned malformed JSON", response.status);
    }
  }

  return {
    async listRooms(): Promise<RoomSummary[]> {
      const raw = await requestJson("/api/rooms", { method: "GET" });
      const parsed = RoomsResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("Invalid /api/rooms response format", 502);
      }
      return Array.isArray(parsed.data) ? parsed.data : parsed.data.rooms;
    },

    async revokeRoom(roomId: RoomId): Promise<void> {
      const validRoomId = RoomIdSchema.parse(roomId);
      await requestJson(`/api/rooms/${encodeURIComponent(validRoomId)}`, {
        method: "DELETE",
      });
    },

    async listAllowlist(): Promise<AllowlistEntry[]> {
      const raw = await requestJson("/api/allowlist", { method: "GET" });
      const parsed = AllowlistResponseSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("Invalid /api/allowlist response format", 502);
      }
      const items = Array.isArray(parsed.data)
        ? parsed.data
        : "allowlist" in parsed.data
          ? parsed.data.allowlist
          : "entries" in parsed.data
            ? parsed.data.entries
            : parsed.data.emails;
      return items.map(normalizeAllowlistItem);
    },

    async addAllowlistEmail(email: string): Promise<AllowlistEntry> {
      const validEmail = z.email().max(MAX_EMAIL_LENGTH).parse(email.trim());
      const raw = await requestJson("/api/allowlist", {
        method: "POST",
        body: JSON.stringify({ email: validEmail }),
      });
      if (raw === undefined) {
        return { email: validEmail };
      }
      const singleParsed = AllowlistEntrySchema.safeParse(raw);
      if (singleParsed.success) {
        return singleParsed.data;
      }
      const wrappedParsed = z
        .object({ entry: AllowlistEntrySchema })
        .safeParse(raw);
      if (wrappedParsed.success) {
        return wrappedParsed.data.entry;
      }
      throw new ApiError("Invalid POST /api/allowlist response format", 502);
    },

    async removeAllowlistEmail(email: string): Promise<void> {
      const validEmail = z.email().max(MAX_EMAIL_LENGTH).parse(email.trim());
      await requestJson(`/api/allowlist/${encodeURIComponent(validEmail)}`, {
        method: "DELETE",
      });
    },
  };
}
