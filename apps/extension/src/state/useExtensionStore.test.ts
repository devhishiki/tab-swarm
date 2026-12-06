import { describe, expect, it } from "vitest";
import { createExtensionStore } from "./useExtensionStore.js";

describe("useExtensionStore", () => {
  it("tracks auth session, join requests, and panic lock resets", () => {
    const store = createExtensionStore();

    store.getState().setAuthSession({
      token: "tok",
      idToken: "tok",
      email: "host@example.com",
      expiresAt: 9_999_999_999_999,
    });
    expect(store.getState().authStatus).toBe("signed-in");
    expect(store.getState().userEmail).toBe("host@example.com");

    store.getState().setRoomSession({
      role: "host",
      roomId: "550e8400-e29b-41d4-a716-446655440000",
      connectionStatus: "connected",
      connectedPeers: 1,
    });
    store.getState().setEncryptionStatus({
      media: "srtp",
      dataChannel: "dtls",
    });
    store.getState().addJoinRequest({
      guestPeerId: "peer-1",
      guestEmail: "guest@example.com",
    });

    expect(store.getState().pendingJoinRequests).toHaveLength(1);

    store.getState().engagePanicLock("command");
    expect(store.getState().panicLocked).toBe(true);
    expect(store.getState().connectionStatus).toBe("disconnected");
    expect(store.getState().encryptionStatus).toEqual({
      media: "inactive",
      dataChannel: "inactive",
    });
    expect(store.getState().pendingJoinRequests).toHaveLength(0);

    store.getState().resetPanicLock();
    expect(store.getState().panicLocked).toBe(false);

    store.getState().engageOriginLock("Cross-origin navigation.");
    expect(store.getState().originLocked).toBe(true);
    expect(store.getState().sessionError).toBe("Cross-origin navigation.");
    expect(store.getState().encryptionStatus.media).toBe("inactive");

    store.getState().clearOriginLock();
    expect(store.getState().originLocked).toBe(false);
  });
});
