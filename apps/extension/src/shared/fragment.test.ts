import { describe, expect, it } from "vitest";
import { buildViewerFragmentUrl, parseRoomFragment } from "./fragment.js";

const VALID_UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

describe("URL fragment room parser", () => {
  it("parses valid UUID v4 from #room=<roomId>", () => {
    expect(parseRoomFragment(`#room=${VALID_UUID_V4}`)).toEqual({
      roomId: VALID_UUID_V4,
      error: null,
    });
    expect(parseRoomFragment(`#foo=1&room=${VALID_UUID_V4}`)).toEqual({
      roomId: VALID_UUID_V4,
      error: null,
    });
  });

  it("returns empty state when hash has no room parameter", () => {
    expect(parseRoomFragment("")).toEqual({ roomId: null, error: null });
    expect(parseRoomFragment("#other=value")).toEqual({
      roomId: null,
      error: null,
    });
  });

  it("rejects non-UUIDv4 room IDs in fragment", () => {
    expect(parseRoomFragment("#room=not-a-uuid").error).toMatch(
      /Invalid room ID/,
    );
    expect(
      parseRoomFragment("#room=550e8400-e29b-11d4-a716-446655440000").error,
    ).toMatch(/Invalid room ID/);
  });

  it("builds leak-safe fragment URLs without query parameters", () => {
    expect(
      buildViewerFragmentUrl(
        "chrome-extension://abcdef/viewer.html?ignored=1#old=2",
        VALID_UUID_V4,
      ),
    ).toBe(`chrome-extension://abcdef/viewer.html#room=${VALID_UUID_V4}`);
  });
});
