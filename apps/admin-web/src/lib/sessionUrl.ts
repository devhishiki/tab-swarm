import { RoomIdSchema } from "@tab-swarm/shared";

const EXTENSION_ID_REGEX = /^[a-p]{32}$/;

export function isValidExtensionId(value: string): boolean {
  return EXTENSION_ID_REGEX.test(value.trim());
}

export type SessionUrlResult =
  | { ok: true; url: string; fragment: string }
  | { ok: false; error: string };

/**
 * Construct a leak-safe fragment-based session URL (`#room=<roomId>`).
 * Fragment identifiers are never sent in HTTP `Referer` headers or server access logs.
 */
export function buildFragmentSessionUrl(params: {
  roomId: string;
  extensionId?: string;
  viewerBaseUrl?: string;
}): SessionUrlResult {
  const trimmedRoomId = params.roomId.trim();
  const roomCheck = RoomIdSchema.safeParse(trimmedRoomId);
  if (!roomCheck.success) {
    return {
      ok: false,
      error: "Room ID must be a valid UUID v4.",
    };
  }

  let baseUrl: URL;
  const customBase = params.viewerBaseUrl?.trim();
  const extId = params.extensionId?.trim();

  if (customBase) {
    try {
      baseUrl = new URL(customBase);
    } catch {
      return {
        ok: false,
        error: "Viewer base URL is not a valid URL.",
      };
    }
    if (
      baseUrl.protocol !== "chrome-extension:" &&
      baseUrl.protocol !== "https:" &&
      !(
        baseUrl.protocol === "http:" &&
        (baseUrl.hostname === "localhost" || baseUrl.hostname === "127.0.0.1")
      )
    ) {
      return {
        ok: false,
        error:
          "Viewer base URL must use chrome-extension:, https:, or http://localhost.",
      };
    }
    if (baseUrl.search) {
      return {
        ok: false,
        error:
          "Viewer base URL must not contain query parameters that could leak room metadata.",
      };
    }
  } else if (extId) {
    if (!isValidExtensionId(extId)) {
      return {
        ok: false,
        error: "Chrome Extension ID must be 32 lowercase characters (a-p).",
      };
    }
    baseUrl = new URL(`chrome-extension://${extId}/viewer.html`);
  } else {
    return {
      ok: false,
      error:
        "Provide a Chrome Extension ID or a Viewer Base URL to generate a session URL.",
    };
  }

  const fragment = `room=${encodeURIComponent(roomCheck.data)}`;
  baseUrl.hash = fragment;

  return {
    ok: true,
    url: baseUrl.toString(),
    fragment: `#${fragment}`,
  };
}
