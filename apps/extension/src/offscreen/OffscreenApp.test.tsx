// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from "../shared/messages.js";
import type { HostMeshManagerDeps } from "../webrtc/hostMeshManager.js";
import { OffscreenApp } from "./OffscreenApp.js";

describe("OffscreenApp runtime messaging lifecycle", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("starts host mesh, emits offscreen-status updates, and engages panic lock", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];
    const sentMessages: ExtensionRuntimeMessage[] = [];

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn(),
        },
        sendMessage: vi.fn(async (msg: ExtensionRuntimeMessage) => {
          sentMessages.push(msg);
          return undefined;
        }),
      },
    };

    const roomId = "550e8400-e29b-41d4-a716-446655440000";
    let onStateChangeCb: HostMeshManagerDeps["onStateChange"];
    const engagePanicLock = vi.fn(() => {
      onStateChangeCb?.({
        status: "locked",
        roomId: null,
        hostPeerId: null,
        connectionStatus: "disconnected",
        encryptionStatus: { media: "inactive", dataChannel: "inactive" },
        connectedPeers: 0,
        pendingJoinRequests: [],
        error: null,
        panicLocked: true,
      });
    });

    const muteOutgoingTracks = vi.fn();
    let onDataChannelCb: HostMeshManagerDeps["onDataChannelMessage"];

    const fakeMeshFactory = vi.fn((deps: HostMeshManagerDeps = {}) => {
      onStateChangeCb = deps.onStateChange;
      onDataChannelCb = deps.onDataChannelMessage;
      return {
        getSnapshot: () => ({
          status: "capturing" as const,
          roomId,
          hostPeerId: "host-1",
          connectionStatus: "connected" as const,
          encryptionStatus: {
            media: "srtp" as const,
            dataChannel: "dtls" as const,
          },
          connectedPeers: 1,
          pendingJoinRequests: [],
          error: null,
          panicLocked: false,
        }),
        start: vi.fn(async () => {
          deps.onStateChange?.({
            status: "capturing",
            roomId,
            hostPeerId: "host-1",
            connectionStatus: "connected",
            encryptionStatus: { media: "srtp", dataChannel: "dtls" },
            connectedPeers: 1,
            pendingJoinRequests: [],
            error: null,
            panicLocked: false,
          });
        }),
        stop: vi.fn(),
        approveGuest: vi.fn(),
        rejectGuest: vi.fn(),
        kickGuest: vi.fn(),
        attachMediaStream: vi.fn(),
        muteOutgoingTracks,
        engagePanicLock,
        resetPanicLock: vi.fn(),
      };
    });

    render(<OffscreenApp hostMeshFactory={fakeMeshFactory} />);
    expect(screen.getByTestId("offscreen-status").textContent).toBe(
      "Status: idle",
    );

    const startResp = await new Promise<ExtensionRuntimeResponse>((resolve) => {
      listeners[0]?.(
        {
          type: "host-start",
          signalingUrl: "https://signal.example.com",
          token: "host-token",
        },
        {} as chrome.runtime.MessageSender,
        resolve,
      );
    });

    expect(startResp.ok).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId("offscreen-status").textContent).toBe(
        "Status: capturing",
      );
    });
    expect(screen.getByTestId("offscreen-room").textContent).toBe(
      `Room: ${roomId}`,
    );
    expect(sentMessages).toContainEqual(
      expect.objectContaining({
        type: "offscreen-status",
        status: "capturing",
        roomId,
        connectedPeers: 1,
      }),
    );

    onDataChannelCb?.("guest-1", '{"type":"mouse-move","x":0.5,"y":0.5}');
    expect(sentMessages).toContainEqual({
      type: "host-input-event",
      guestPeerId: "guest-1",
      raw: '{"type":"mouse-move","x":0.5,"y":0.5}',
    });

    let originLockSnapshot = false;
    onStateChangeCb = ((orig) => (snap) => {
      orig?.(snap);
    })(onStateChangeCb);
    const prevMute = muteOutgoingTracks.getMockImplementation();
    muteOutgoingTracks.mockImplementation(() => {
      prevMute?.();
      originLockSnapshot = true;
      onStateChangeCb?.({
        status: "capturing",
        roomId,
        hostPeerId: "host-1",
        connectionStatus: "connected",
        encryptionStatus: { media: "inactive", dataChannel: "dtls" },
        connectedPeers: 1,
        pendingJoinRequests: [],
        error: null,
        panicLocked: false,
      });
    });

    await new Promise<ExtensionRuntimeResponse>((resolve) => {
      listeners[0]?.(
        { type: "origin-lock", reason: "Cross-origin navigation." },
        {} as chrome.runtime.MessageSender,
        resolve,
      );
    });
    expect(muteOutgoingTracks).toHaveBeenCalledTimes(1);
    expect(originLockSnapshot).toBe(true);
    expect(sentMessages).toContainEqual(
      expect.objectContaining({
        type: "offscreen-status",
        originLocked: true,
        error: "Cross-origin navigation.",
      }),
    );

    await new Promise<ExtensionRuntimeResponse>((resolve) => {
      listeners[0]?.(
        { type: "panic-lock", source: "command" },
        {} as chrome.runtime.MessageSender,
        resolve,
      );
    });
    expect(engagePanicLock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId("offscreen-status").textContent).toBe(
        "Status: locked",
      );
    });
  });

  it("returns ok: false with error state when host-start fails in hostMeshManager", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn(),
        },
        sendMessage: vi.fn(async () => undefined),
      },
    };

    const fakeMeshFactory = vi.fn((deps: HostMeshManagerDeps = {}) => {
      const errorSnapshot = {
        status: "error" as const,
        roomId: null,
        hostPeerId: null,
        connectionStatus: "error" as const,
        encryptionStatus: {
          media: "inactive" as const,
          dataChannel: "inactive" as const,
        },
        connectedPeers: 0,
        pendingJoinRequests: [],
        error: "Failed to fetch ICE servers: connect ECONNREFUSED",
        panicLocked: false,
      };
      return {
        getSnapshot: () => errorSnapshot,
        start: vi.fn(async () => {
          deps.onStateChange?.(errorSnapshot);
        }),
        stop: vi.fn(),
        approveGuest: vi.fn(),
        rejectGuest: vi.fn(),
        kickGuest: vi.fn(),
        attachMediaStream: vi.fn(),
        muteOutgoingTracks: vi.fn(),
        engagePanicLock: vi.fn(),
        resetPanicLock: vi.fn(),
      };
    });

    render(<OffscreenApp hostMeshFactory={fakeMeshFactory} />);

    const startResp = await new Promise<ExtensionRuntimeResponse>((resolve) => {
      listeners[0]?.(
        {
          type: "host-start",
          signalingUrl: "http://localhost:8080",
          token: "host-token",
        },
        {} as chrome.runtime.MessageSender,
        resolve,
      );
    });

    expect(startResp.ok).toBe(false);
    if (!startResp.ok) {
      expect(startResp.error).toContain("ECONNREFUSED");
      expect(startResp.state?.offscreenStatus).toBe("error");
      expect(startResp.state?.connectionStatus).toBe("error");
    }
  });
});
