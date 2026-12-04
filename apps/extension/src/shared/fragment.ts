import { RoomIdSchema } from "@tab-swarm/shared";

export interface ParsedRoomFragment {
  roomId: string | null;
  error: string | null;
}

/**
 * Parse `#room=<roomId>` from a URL hash fragment.
 * Room IDs stay strictly in URL fragments (never query parameters) so they
 * do not leak via HTTP Referer headers or server access logs.
 */
export function parseRoomFragment(hash: string): ParsedRoomFragment {
  const trimmed = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!trimmed) {
    return { roomId: null, error: null };
  }

  const params = new URLSearchParams(trimmed);
  if (!params.has("room")) {
    return { roomId: null, error: null };
  }

  const rawRoomId = params.get("room")?.trim() ?? "";
  const parsed = RoomIdSchema.safeParse(rawRoomId);
  if (!parsed.success) {
    return {
      roomId: null,
      error: "Invalid room ID in URL fragment (expected UUID v4).",
    };
  }

  return { roomId: parsed.data, error: null };
}

export function buildViewerFragmentUrl(
  baseUrl: string,
  roomId: string,
): string {
  const validRoomId = RoomIdSchema.parse(roomId);
  const base = baseUrl.split("#")[0]?.split("?")[0] ?? baseUrl;
  return `${base}#room=${encodeURIComponent(validRoomId)}`;
}
