import { describe, expect, it, vi } from "vitest";
import {
  createHostGuardrails,
  type DebuggerAdapter,
  type TabsAdapter,
} from "./hostGuardrails.js";

function createFakeHostAdapters(initialTabUrl = "https://app.example.com/ide") {
  const dbgEventListeners = new Set<
    (source: { tabId?: number }, method: string, params?: unknown) => void
  >();
  const dbgDetachListeners = new Set<
    (source: { tabId?: number }, reason: string) => void
  >();
  const tabUpdatedListeners = new Set<
    (
      tabId: number,
      changeInfo: { url?: string },
      tab?: { url?: string; width?: number; height?: number },
    ) => void
  >();

  const attach = vi.fn(async () => {});
  const detach = vi.fn(async () => {});
  const sendCommand = vi.fn(async () => ({}));
  const tabsGet = vi.fn(async (tabId: number) => ({
    id: tabId,
    url: initialTabUrl,
    width: 1200,
    height: 800,
  }));

  const debuggerAdapter: DebuggerAdapter = {
    attach,
    detach,
    sendCommand,
    onEvent: {
      addListener: (cb) => dbgEventListeners.add(cb),
      removeListener: (cb) => dbgEventListeners.delete(cb),
    },
    onDetach: {
      addListener: (cb) => dbgDetachListeners.add(cb),
      removeListener: (cb) => dbgDetachListeners.delete(cb),
    },
  };

  const tabsAdapter: TabsAdapter = {
    get: tabsGet,
    onUpdated: {
      addListener: (cb) => tabUpdatedListeners.add(cb),
      removeListener: (cb) => tabUpdatedListeners.delete(cb),
    },
  };

  const videoTrack = { enabled: true };
  const onMuteOutgoingVideo = vi.fn(() => {
    videoTrack.enabled = false;
  });
  const onOriginLock = vi.fn();
  const onPanicLock = vi.fn();

  return {
    debuggerAdapter,
    tabsAdapter,
    videoTrack,
    attach,
    detach,
    sendCommand,
    tabsGet,
    onMuteOutgoingVideo,
    onOriginLock,
    onPanicLock,
    emitDebuggerEvent(tabId: number, method: string, params?: unknown): void {
      for (const cb of [...dbgEventListeners]) {
        cb({ tabId }, method, params);
      }
    },
    emitDebuggerDetach(tabId: number, reason = "canceled_by_user"): void {
      for (const cb of [...dbgDetachListeners]) {
        cb({ tabId }, reason);
      }
    },
    emitTabUpdated(
      tabId: number,
      changeInfo: { url?: string },
      tab?: { url?: string; width?: number; height?: number },
    ): void {
      for (const cb of [...tabUpdatedListeners]) {
        cb(tabId, changeInfo, tab);
      }
    },
  };
}

describe("Host guardrails: pinned tab, Fail-Closed Origin Lock, and Panic Lock (A-7)", () => {
  it("pins debugger strictly to initial tabId and fails closed on inaccessible URLs", async () => {
    const restricted = createFakeHostAdapters("chrome://settings");
    const restrictedGuardrails = createHostGuardrails({
      debugger: restricted.debuggerAdapter,
      tabs: restricted.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: restricted.onMuteOutgoingVideo,
        onOriginLock: restricted.onOriginLock,
        onPanicLock: restricted.onPanicLock,
      },
    });

    await expect(
      restrictedGuardrails.startSession({ tabId: 10 }),
    ).rejects.toThrow(/accessible http\(s\) origin/);
    expect(restricted.attach).not.toHaveBeenCalled();

    const fake = createFakeHostAdapters("https://app.example.com/work");
    const guardrails = createHostGuardrails({
      debugger: fake.debuggerAdapter,
      tabs: fake.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: fake.onMuteOutgoingVideo,
        onOriginLock: fake.onOriginLock,
        onPanicLock: fake.onPanicLock,
      },
    });

    const state = await guardrails.startSession({ tabId: 77 });
    expect(state.pinnedTabId).toBe(77);
    expect(state.pinnedOrigin).toBe("https://app.example.com");
    expect(fake.attach).toHaveBeenCalledWith({ tabId: 77 }, "1.3");
    expect(fake.sendCommand).toHaveBeenCalledWith({ tabId: 77 }, "Page.enable");

    const ok = await guardrails.dispatchInput(
      "peer-1",
      JSON.stringify({ type: "mouse-move", x: 0.5, y: 0.5 }),
    );
    expect(ok).toEqual({ accepted: true });
    expect(fake.sendCommand).toHaveBeenLastCalledWith(
      { tabId: 77 },
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: 600, y: 400 },
    );
  });

  it("engages Fail-Closed Origin Lock on cross-origin Page.frameNavigated (ignoring subframes and same-origin)", async () => {
    const fake = createFakeHostAdapters("https://app.example.com/start");
    const guardrails = createHostGuardrails({
      debugger: fake.debuggerAdapter,
      tabs: fake.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: fake.onMuteOutgoingVideo,
        onOriginLock: fake.onOriginLock,
        onPanicLock: fake.onPanicLock,
      },
    });

    await guardrails.startSession({ tabId: 12 });

    // Same-origin top-level navigation and cross-origin subframe do not lock
    fake.emitDebuggerEvent(12, "Page.frameNavigated", {
      frame: { url: "https://app.example.com/next" },
    });
    fake.emitDebuggerEvent(12, "Page.frameNavigated", {
      frame: { parentId: "root-frame", url: "https://cdn.other.com/embed" },
    });
    expect(guardrails.getState().originLocked).toBe(false);
    expect(fake.videoTrack.enabled).toBe(true);

    // Cross-origin top-level navigation triggers Origin Lock
    fake.emitDebuggerEvent(12, "Page.frameNavigated", {
      frame: { url: "https://evil.example.net/login" },
    });

    expect(guardrails.getState().originLocked).toBe(true);
    expect(guardrails.getState().inputLocked).toBe(true);
    expect(fake.onMuteOutgoingVideo).toHaveBeenCalledTimes(1);
    expect(fake.videoTrack.enabled).toBe(false);
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 12 });
    expect(fake.onOriginLock).toHaveBeenCalledTimes(1);

    // Subsequent input is dropped
    expect(
      await guardrails.dispatchInput(
        "peer-1",
        JSON.stringify({ type: "key", action: "down", key: "a" }),
      ),
    ).toEqual({ accepted: false, reason: "disallowed-input" });
  });

  it("engages Fail-Closed Origin Lock on tabs.onUpdated cross-origin or inaccessible URL", async () => {
    const fake = createFakeHostAdapters("https://app.example.com/");
    const guardrails = createHostGuardrails({
      debugger: fake.debuggerAdapter,
      tabs: fake.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: fake.onMuteOutgoingVideo,
        onOriginLock: fake.onOriginLock,
        onPanicLock: fake.onPanicLock,
      },
    });

    await guardrails.startSession({ tabId: 25 });

    // Unrelated tab does not affect pinned tab
    fake.emitTabUpdated(999, { url: "https://other.example.com/" });
    expect(guardrails.getState().originLocked).toBe(false);

    // Pinned tab navigates to inaccessible URL
    fake.emitTabUpdated(25, {}, { url: undefined });
    expect(guardrails.getState().originLocked).toBe(true);
    expect(fake.videoTrack.enabled).toBe(false);
    expect(fake.detach).toHaveBeenCalledWith({ tabId: 25 });
  });

  it("immediately engages Panic Lock on chrome.debugger.onDetach without auto-reattaching", async () => {
    const fake = createFakeHostAdapters("https://app.example.com/");
    const guardrails = createHostGuardrails({
      debugger: fake.debuggerAdapter,
      tabs: fake.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: fake.onMuteOutgoingVideo,
        onOriginLock: fake.onOriginLock,
        onPanicLock: fake.onPanicLock,
      },
    });

    await guardrails.startSession({ tabId: 33 });
    expect(fake.attach).toHaveBeenCalledTimes(1);

    fake.emitDebuggerDetach(33, "canceled_by_user");

    expect(guardrails.getState().panicLocked).toBe(true);
    expect(guardrails.getState().inputLocked).toBe(true);
    expect(guardrails.getState().debuggerAttached).toBe(false);
    expect(fake.videoTrack.enabled).toBe(false);
    expect(fake.onPanicLock).toHaveBeenCalledWith("debugger-detach");
    // Must never auto-reattach
    expect(fake.attach).toHaveBeenCalledTimes(1);

    expect(
      await guardrails.dispatchInput(
        "peer-1",
        JSON.stringify({ type: "mouse-move", x: 0.5, y: 0.5 }),
      ),
    ).toEqual({ accepted: false, reason: "disallowed-input" });
  });

  it("allows Panic Lock to re-engage while idle after resetPanicLock", () => {
    const fake = createFakeHostAdapters("https://app.example.com/");
    const guardrails = createHostGuardrails({
      debugger: fake.debuggerAdapter,
      tabs: fake.tabsAdapter,
      callbacks: {
        onMuteOutgoingVideo: fake.onMuteOutgoingVideo,
        onOriginLock: fake.onOriginLock,
        onPanicLock: fake.onPanicLock,
      },
    });

    guardrails.engagePanicLock("command");
    expect(guardrails.getState().panicLocked).toBe(true);
    expect(fake.onPanicLock).toHaveBeenCalledTimes(1);

    // Repeated engage while still locked is ignored.
    guardrails.engagePanicLock("command");
    expect(fake.onPanicLock).toHaveBeenCalledTimes(1);

    guardrails.resetPanicLock();
    expect(guardrails.getState().panicLocked).toBe(false);
    expect(guardrails.getState().inputLocked).toBe(true);

    guardrails.engagePanicLock("command");
    expect(guardrails.getState().panicLocked).toBe(true);
    expect(fake.onPanicLock).toHaveBeenCalledTimes(2);
    expect(fake.onPanicLock).toHaveBeenLastCalledWith("command");
  });
});
