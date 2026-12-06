import { describe, expect, it, vi } from "vitest";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from "../shared/messages.js";
import {
  type BackgroundChromeApi,
  createBackgroundController,
  OFFSCREEN_DOCUMENT_PATH,
} from "./index.js";

function createFakeBackgroundChrome() {
  const commandListeners: Array<(cmd: string) => void> = [];
  const messageListeners: Array<
    (
      message: ExtensionRuntimeMessage,
      sender: chrome.runtime.MessageSender,
      sendResponse: (resp: ExtensionRuntimeResponse) => void,
    ) => boolean | undefined
  > = [];

  const setAccessLevel = vi.fn(async () => {});
  const sendMessage = vi.fn(async () => undefined);
  let hasDoc = false;
  const createDocument = vi.fn(async () => {
    hasDoc = true;
  });

  const dbgAttach = vi.fn(async () => {});
  const dbgDetach = vi.fn(async () => {});
  const dbgSendCommand = vi.fn(async () => ({}));
  const dbgEventListeners: Array<
    (source: { tabId?: number }, method: string, params?: unknown) => void
  > = [];
  const dbgDetachListeners: Array<
    (source: { tabId?: number }, reason: string) => void
  > = [];
  const tabUpdatedListeners: Array<
    (
      tabId: number,
      changeInfo: { url?: string },
      tab?: { url?: string; width?: number; height?: number },
    ) => void
  > = [];
  const getMediaStreamId = vi.fn(async () => "stream-id-123");

  const api: BackgroundChromeApi = {
    storage: {
      session: {
        setAccessLevel,
      },
    },
    commands: {
      onCommand: {
        addListener: (cb) => commandListeners.push(cb),
      },
    },
    runtime: {
      onMessage: {
        addListener: (cb) => messageListeners.push(cb),
      },
      sendMessage,
    },
    offscreen: {
      hasDocument: async () => hasDoc,
      createDocument,
    },
    debugger: {
      attach: dbgAttach,
      detach: dbgDetach,
      sendCommand: dbgSendCommand,
      onEvent: {
        addListener: (cb) => dbgEventListeners.push(cb),
        removeListener: () => {},
      },
      onDetach: {
        addListener: (cb) => dbgDetachListeners.push(cb),
        removeListener: () => {},
      },
    },
    tabs: {
      get: async (tabId) => ({
        id: tabId,
        url: "https://app.example.com/editor",
        width: 1000,
        height: 500,
      }),
      onUpdated: {
        addListener: (cb) => tabUpdatedListeners.push(cb),
        removeListener: () => {},
      },
    },
    tabCapture: {
      getMediaStreamId,
    },
  };

  function dispatchMessage(
    message: ExtensionRuntimeMessage,
  ): Promise<ExtensionRuntimeResponse> {
    return new Promise((resolve) => {
      for (const listener of messageListeners) {
        listener(message, {} as chrome.runtime.MessageSender, resolve);
      }
    });
  }

  return {
    api,
    commandListeners,
    dbgEventListeners,
    dbgAttach,
    dbgDetach,
    dbgSendCommand,
    getMediaStreamId,
    dispatchMessage,
    setAccessLevel,
    sendMessage,
    createDocument,
  };
}

describe("background service worker controller", () => {
  it("sets TRUSTED_CONTEXTS and engages Panic Lock on command", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    expect(fake.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: "TRUSTED_CONTEXTS",
    });

    for (const cb of fake.commandListeners) {
      cb("panic-lock");
    }

    expect(controller.getState().panicLocked).toBe(true);
    expect(controller.getState().lastPanicSource).toBe("command");
    expect(controller.getState().offscreenStatus).toBe("locked");
    expect(fake.sendMessage).toHaveBeenCalledWith({
      type: "panic-lock",
      source: "command",
    });
  });

  it("handles ensure-offscreen once and tracks panic-lock/reset messages", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    const r1 = await fake.dispatchMessage({ type: "ensure-offscreen" });
    expect(r1.ok).toBe(true);
    expect(fake.createDocument).toHaveBeenCalledTimes(1);
    expect(fake.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ url: OFFSCREEN_DOCUMENT_PATH }),
    );

    const r2 = await fake.dispatchMessage({ type: "ensure-offscreen" });
    expect(r2.ok).toBe(true);
    expect(fake.createDocument).toHaveBeenCalledTimes(1);

    const locked = await fake.dispatchMessage({
      type: "panic-lock",
      source: "popup",
    });
    expect(locked.ok && locked.state.panicLocked).toBe(true);

    const reset = await fake.dispatchMessage({ type: "reset-panic-lock" });
    expect(reset.ok && reset.state.panicLocked).toBe(false);
  });

  it("pins tabCapture/debugger and dispatches allowlisted host-input-event while blocking Paste", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    const pin = await fake.dispatchMessage({
      type: "host-pin-tab",
      tabId: 55,
      initialUrl: "https://app.example.com/editor",
    });
    expect(pin.ok).toBe(true);
    if (pin.ok) {
      expect(pin.streamId).toBe("stream-id-123");
      expect(pin.state.pinnedTabId).toBe(55);
    }
    expect(fake.getMediaStreamId).toHaveBeenCalledWith({ targetTabId: 55 });
    expect(fake.dbgAttach).toHaveBeenCalledWith({ tabId: 55 }, "1.3");

    const allowed = await fake.dispatchMessage({
      type: "host-input-event",
      guestPeerId: "guest-1",
      raw: JSON.stringify({ type: "mouse-move", x: 0.5, y: 0.5 }),
    });
    expect(allowed.ok).toBe(true);
    expect(fake.dbgSendCommand).toHaveBeenLastCalledWith(
      { tabId: 55 },
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 500, y: 250 },
    );

    const blockedPaste = await fake.dispatchMessage({
      type: "host-input-event",
      guestPeerId: "guest-1",
      raw: JSON.stringify({
        type: "key",
        action: "down",
        key: "v",
        metaKey: true,
      }),
    });
    expect(blockedPaste).toEqual({ ok: false, error: "disallowed-input" });
  });

  it("re-engages Panic Lock on global command after resetting Panic Lock while idle", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    for (const cb of fake.commandListeners) {
      cb("panic-lock");
    }
    expect(controller.getState().panicLocked).toBe(true);
    expect(controller.getState().offscreenStatus).toBe("locked");
    expect(fake.sendMessage).toHaveBeenCalledTimes(1);

    const reset = await fake.dispatchMessage({ type: "reset-panic-lock" });
    expect(reset.ok).toBe(true);
    expect(controller.getState().panicLocked).toBe(false);
    expect(controller.getState().offscreenStatus).toBe("idle");

    for (const cb of fake.commandListeners) {
      cb("panic-lock");
    }
    expect(controller.getState().panicLocked).toBe(true);
    expect(controller.getState().lastPanicSource).toBe("command");
    expect(controller.getState().offscreenStatus).toBe("locked");
    expect(fake.sendMessage).toHaveBeenCalledTimes(2);
    expect(fake.sendMessage).toHaveBeenLastCalledWith({
      type: "panic-lock",
      source: "command",
    });
  });

  it("preserves originLocked, sessionError, and muted media across offscreen-status until host-stop", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    await fake.dispatchMessage({
      type: "host-pin-tab",
      tabId: 42,
      initialUrl: "https://app.example.com/ide",
    });

    await fake.dispatchMessage({
      type: "offscreen-status",
      status: "capturing",
      roomId: "550e8400-e29b-41d4-a716-446655440000",
      hostPeerId: "host-1",
      connectionStatus: "connected",
      encryptionStatus: { media: "srtp", dataChannel: "dtls" },
      connectedPeers: 1,
      error: null,
    });

    for (const cb of fake.dbgEventListeners) {
      cb({ tabId: 42 }, "Page.frameNavigated", {
        frame: { url: "https://evil.example.net/phish" },
      });
    }

    expect(controller.getState().originLocked).toBe(true);
    expect(controller.getState().sessionError).toContain("Cross-origin");
    expect(controller.getState().encryptionStatus.media).toBe("inactive");

    // Subsequent offscreen-status from muteOutgoingTracks (with error: null) must not clear sessionError or unmute media.
    await fake.dispatchMessage({
      type: "offscreen-status",
      status: "capturing",
      roomId: "550e8400-e29b-41d4-a716-446655440000",
      hostPeerId: "host-1",
      connectionStatus: "connected",
      encryptionStatus: { media: "srtp", dataChannel: "dtls" },
      connectedPeers: 1,
      error: null,
    });

    const snap = controller.getState();
    expect(snap.originLocked).toBe(true);
    expect(snap.sessionError).toContain("Cross-origin");
    expect(snap.encryptionStatus.media).toBe("inactive");

    // Stopping host resets originLocked and sessionError.
    for (const listener of [fake.dispatchMessage]) {
      void listener({ type: "host-stop" });
    }
    expect(controller.getState().originLocked).toBe(false);
    expect(controller.getState().sessionError).toBeNull();
  });

  it("detaches debugger and clears pinned tab when offscreen-status reports error without roomId", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    const pin = await fake.dispatchMessage({
      type: "host-pin-tab",
      tabId: 42,
      initialUrl: "https://app.example.com/ide",
    });
    expect(pin.ok).toBe(true);
    expect(fake.dbgAttach).toHaveBeenCalledTimes(1);
    expect(controller.guardrails?.getState().debuggerAttached).toBe(true);

    await fake.dispatchMessage({
      type: "offscreen-status",
      status: "error",
      roomId: null,
      hostPeerId: null,
      connectionStatus: "error",
      encryptionStatus: { media: "inactive", dataChannel: "inactive" },
      connectedPeers: 0,
      error: "Failed to fetch ICE servers: connect ECONNREFUSED 127.0.0.1:8080",
    });

    expect(fake.dbgDetach).toHaveBeenCalledTimes(1);
    expect(fake.dbgDetach).toHaveBeenCalledWith({ tabId: 42 });
    expect(controller.guardrails?.getState()).toEqual({
      active: false,
      pinnedTabId: null,
      pinnedOrigin: null,
      debuggerAttached: false,
      inputLocked: true,
      originLocked: false,
      panicLocked: false,
    });
    expect(controller.getState()).toMatchObject({
      pinnedTabId: null,
      pinnedOrigin: null,
      offscreenStatus: "error",
      roomId: null,
      connectionStatus: "error",
      sessionError:
        "Failed to fetch ICE servers: connect ECONNREFUSED 127.0.0.1:8080",
    });
  });

  it("detaches debugger if tabCapture.getMediaStreamId fails during host-pin-tab", async () => {
    const fake = createFakeBackgroundChrome();
    fake.getMediaStreamId.mockRejectedValueOnce(new Error("tabCapture denied"));
    const controller = createBackgroundController(fake.api);
    controller.register();

    const pin = await fake.dispatchMessage({
      type: "host-pin-tab",
      tabId: 42,
      initialUrl: "https://app.example.com/ide",
    });

    expect(pin).toEqual({ ok: false, error: "tabCapture denied" });
    expect(fake.dbgAttach).toHaveBeenCalledTimes(1);
    expect(fake.dbgDetach).toHaveBeenCalledTimes(1);
    expect(fake.dbgDetach).toHaveBeenCalledWith({ tabId: 42 });
    expect(controller.guardrails?.getState().debuggerAttached).toBe(false);
    expect(controller.getState().pinnedTabId).toBeNull();
    expect(controller.getState().pinnedOrigin).toBeNull();
  });

  it("detaches debugger and clears pinned tab on host-unpin-tab", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    await fake.dispatchMessage({
      type: "host-pin-tab",
      tabId: 42,
      initialUrl: "https://app.example.com/ide",
    });
    expect(controller.guardrails?.getState().debuggerAttached).toBe(true);

    const res = await fake.dispatchMessage({ type: "host-unpin-tab" });
    expect(res.ok).toBe(true);
    expect(fake.dbgDetach).toHaveBeenCalledTimes(1);
    expect(controller.guardrails?.getState().debuggerAttached).toBe(false);
    expect(controller.getState().pinnedTabId).toBeNull();
    expect(controller.getState().pinnedOrigin).toBeNull();
  });
});
