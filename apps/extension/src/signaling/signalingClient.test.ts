import { describe, expect, it, vi } from "vitest";
import {
  createSignalingClient,
  SIGNALING_EVENT,
  type SignalingSocketLike,
} from "./signalingClient.js";

function createFakeSocket(): SignalingSocketLike & {
  trigger: (event: string, ...args: unknown[]) => void;
  emitted: Array<{ event: string; payload: unknown }>;
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emitted: Array<{ event: string; payload: unknown }> = [];

  return {
    connected: true,
    emitted,
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return this;
    },
    off(event, listener) {
      listeners.get(event)?.delete(listener);
      return this;
    },
    emit(event, payload) {
      emitted.push({ event, payload });
      return this;
    },
    disconnect: vi.fn(),
    trigger(event, ...args) {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args);
      }
    },
  };
}

describe("createSignalingClient", () => {
  it("validates outbound ClientMessages and inbound ServerMessages", () => {
    const fakeSocket = createFakeSocket();
    const onMessage = vi.fn();
    const onInvalidServerMessage = vi.fn();
    let capturedToken = "";

    const client = createSignalingClient({
      signalingUrl: "https://signal.example.com",
      token: "oidc-jwt-secret",
      socketFactory: (_url, token) => {
        capturedToken = token;
        return fakeSocket;
      },
      handlers: {
        onMessage,
        onInvalidServerMessage,
      },
    });

    expect(capturedToken).toBe("oidc-jwt-secret");

    client.createRoom();
    expect(fakeSocket.emitted).toEqual([
      { event: SIGNALING_EVENT, payload: { type: "create-room" } },
    ]);

    expect(() => client.joinRoom("not-a-uuid")).toThrow(
      "Invalid signaling message",
    );

    fakeSocket.trigger(SIGNALING_EVENT, {
      type: "room-created",
      roomId: "550e8400-e29b-41d4-a716-446655440000",
      hostPeerId: "host-peer-1",
    });
    expect(onMessage).toHaveBeenCalledWith({
      type: "room-created",
      roomId: "550e8400-e29b-41d4-a716-446655440000",
      hostPeerId: "host-peer-1",
    });

    fakeSocket.trigger(SIGNALING_EVENT, { type: "unknown-malicious" });
    expect(onInvalidServerMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledTimes(1);

    client.disconnect();
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });
});
