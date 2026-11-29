import { describe, expect, it } from "vitest";
import { parseAuditEntry } from "./index.js";

const roomId = "3b241101-e2bb-4255-8caf-4136c566a962";
const timestamp = "2026-11-29T17:08:13.000Z";

describe("audit log entries", () => {
  it("accepts room lifecycle entries with actor and room", () => {
    const result = parseAuditEntry({
      timestamp,
      actorEmail: "host@example.com",
      roomId,
      eventType: "room-created",
    });
    expect(result.success).toBe(true);
  });

  it("requires actorEmail and roomId for room events", () => {
    expect(
      parseAuditEntry({ timestamp, roomId, eventType: "guest-kicked" }).success,
    ).toBe(false);
    expect(
      parseAuditEntry({
        timestamp,
        actorEmail: "a@example.com",
        eventType: "guest-kicked",
      }).success,
    ).toBe(false);
  });

  it("accepts access rejections without an actor or a room (none are invented)", () => {
    expect(
      parseAuditEntry({
        timestamp,
        eventType: "auth-rejected",
        reason: "invalid-token",
      }).success,
    ).toBe(true);
    expect(
      parseAuditEntry({
        timestamp,
        actorEmail: "x@example.com",
        eventType: "allowlist-rejected",
        reason: "not-allowlisted",
      }).success,
    ).toBe(true);
  });

  it.each([
    "token",
    "accessToken",
    "authorization",
    "Authorization",
    "sdp",
    "candidate",
    "key",
    "keystroke",
    "text",
    "domContent",
  ])("rejects sensitive field %s", (field) => {
    const base = {
      timestamp,
      actorEmail: "a@example.com",
      roomId,
      eventType: "room-created",
    };
    expect(parseAuditEntry({ ...base, [field]: "secret" }).success).toBe(false);
    expect(
      parseAuditEntry({
        timestamp,
        eventType: "auth-rejected",
        [field]: "secret",
      }).success,
    ).toBe(false);
  });

  it("rejects malformed timestamps, ids and unknown event types", () => {
    const base = {
      timestamp,
      actorEmail: "a@example.com",
      roomId,
      eventType: "room-created",
    };
    expect(parseAuditEntry({ ...base, timestamp: "yesterday" }).success).toBe(
      false,
    );
    expect(parseAuditEntry({ ...base, roomId: "room-1" }).success).toBe(false);
    expect(parseAuditEntry({ ...base, eventType: "keystroke" }).success).toBe(
      false,
    );
    expect(
      parseAuditEntry({ ...base, actorEmail: "not-an-email" }).success,
    ).toBe(false);
  });

  it("survives a JSON round trip", () => {
    const entry = {
      timestamp,
      actorEmail: "a@example.com",
      roomId,
      eventType: "guest-joined",
    };
    expect(parseAuditEntry(JSON.parse(JSON.stringify(entry))).success).toBe(
      true,
    );
  });
});
