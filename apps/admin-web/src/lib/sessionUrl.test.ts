import { describe, expect, it } from "vitest";
import { buildFragmentSessionUrl, isValidExtensionId } from "./sessionUrl.js";

describe("buildFragmentSessionUrl", () => {
  const validRoomId = "550e8400-e29b-41d4-a716-446655440000";
  const validExtId = "abcdefghijklmnopabcdefghijklmnop";

  it("builds a chrome-extension fragment session URL without query parameters", () => {
    const result = buildFragmentSessionUrl({
      roomId: validRoomId,
      extensionId: validExtId,
    });

    expect(result).toEqual({
      ok: true,
      url: `chrome-extension://${validExtId}/viewer.html#room=${validRoomId}`,
      fragment: `#room=${validRoomId}`,
    });
    if (result.ok) {
      const parsed = new URL(result.url);
      expect(parsed.search).toBe("");
      expect(parsed.hash).toBe(`#room=${validRoomId}`);
    }
  });

  it("supports custom HTTPS viewer base URL with fragment only", () => {
    const result = buildFragmentSessionUrl({
      roomId: validRoomId,
      viewerBaseUrl: "https://viewer.internal.example/viewer.html",
    });

    expect(result).toEqual({
      ok: true,
      url: `https://viewer.internal.example/viewer.html#room=${validRoomId}`,
      fragment: `#room=${validRoomId}`,
    });
  });

  it("rejects non-UUIDv4 room IDs, invalid extension IDs, and query parameters", () => {
    expect(
      buildFragmentSessionUrl({
        roomId: "not-a-uuid",
        extensionId: validExtId,
      }).ok,
    ).toBe(false);

    expect(
      buildFragmentSessionUrl({
        roomId: validRoomId,
        extensionId: "invalid-ext-id",
      }).ok,
    ).toBe(false);

    expect(
      buildFragmentSessionUrl({
        roomId: validRoomId,
        viewerBaseUrl: "https://viewer.example.com/viewer.html?leak=1",
      }).ok,
    ).toBe(false);

    expect(
      buildFragmentSessionUrl({
        roomId: validRoomId,
        viewerBaseUrl: "http://insecure.example.com/viewer.html",
      }).ok,
    ).toBe(false);

    expect(isValidExtensionId(validExtId)).toBe(true);
    expect(isValidExtensionId("ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ")).toBe(false);
  });
});
