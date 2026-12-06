import type { PanicLockSource } from "../shared/messages.js";
import {
  type CdpSendCommand,
  createCdpInputDispatcher,
  type DispatchInputResult,
  type ViewportSize,
} from "./cdpInput.js";
import { isSamePinnedOrigin, parseTrustedOrigin } from "./originLock.js";
import {
  createPeerInputRateLimiter,
  type PeerRateLimiter,
} from "./rateLimiter.js";

export const DEFAULT_INPUT_MAX_EVENTS_PER_WINDOW = 120;
export const DEFAULT_INPUT_WINDOW_MS = 1_000;

export interface DebuggerAdapter {
  attach(target: { tabId: number }, requiredVersion: string): Promise<void>;
  detach(target: { tabId: number }): Promise<void>;
  sendCommand(
    target: { tabId: number },
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  onEvent: {
    addListener(
      cb: (
        source: { tabId?: number },
        method: string,
        params?: unknown,
      ) => void,
    ): void;
    removeListener(
      cb: (
        source: { tabId?: number },
        method: string,
        params?: unknown,
      ) => void,
    ): void;
  };
  onDetach: {
    addListener(cb: (source: { tabId?: number }, reason: string) => void): void;
    removeListener(
      cb: (source: { tabId?: number }, reason: string) => void,
    ): void;
  };
}

export interface TabsAdapter {
  get(tabId: number): Promise<{
    id?: number;
    url?: string;
    width?: number;
    height?: number;
  }>;
  onUpdated: {
    addListener(
      cb: (
        tabId: number,
        changeInfo: { url?: string },
        tab?: { url?: string; width?: number; height?: number },
      ) => void,
    ): void;
    removeListener(
      cb: (
        tabId: number,
        changeInfo: { url?: string },
        tab?: { url?: string; width?: number; height?: number },
      ) => void,
    ): void;
  };
}

export interface HostGuardrailCallbacks {
  onMuteOutgoingVideo: () => void;
  onOriginLock: (reason: string) => void;
  onPanicLock: (source: PanicLockSource) => void;
}

export interface HostGuardrailsDeps {
  debugger: DebuggerAdapter;
  tabs: TabsAdapter;
  callbacks: HostGuardrailCallbacks;
  rateLimiter?: PeerRateLimiter;
  nowMs?: () => number;
}

export interface HostSessionStartParams {
  tabId: number;
  initialUrl?: string;
  viewport?: ViewportSize;
}

export interface HostGuardrailState {
  active: boolean;
  pinnedTabId: number | null;
  pinnedOrigin: string | null;
  debuggerAttached: boolean;
  inputLocked: boolean;
  originLocked: boolean;
  panicLocked: boolean;
}

function extractFrameNavigatedInfo(params: unknown): {
  isTopLevel: boolean;
  url: string | undefined;
} {
  if (typeof params !== "object" || params === null || !("frame" in params)) {
    return { isTopLevel: true, url: undefined };
  }
  const frame = (params as { frame?: unknown }).frame;
  if (typeof frame !== "object" || frame === null) {
    return { isTopLevel: true, url: undefined };
  }
  const f = frame as { parentId?: unknown; url?: unknown };
  return {
    isTopLevel: f.parentId === undefined || f.parentId === null,
    url: typeof f.url === "string" ? f.url : undefined,
  };
}

export function createChromeDebuggerAdapter(): DebuggerAdapter {
  const dbg = globalThis.chrome?.debugger;
  if (!dbg) {
    throw new Error("chrome.debugger API is unavailable.");
  }
  return {
    attach: (target, version) => dbg.attach(target, version),
    detach: (target) => dbg.detach(target),
    sendCommand: (target, method, params) =>
      dbg.sendCommand(target, method, params),
    onEvent: dbg.onEvent,
    onDetach: dbg.onDetach,
  };
}

export function createChromeTabsAdapter(): TabsAdapter {
  const tabs = globalThis.chrome?.tabs;
  if (!tabs) {
    throw new Error("chrome.tabs API is unavailable.");
  }
  return {
    get: (tabId) => tabs.get(tabId),
    onUpdated: tabs.onUpdated,
  };
}

/**
 * Enforces pinned tab capture + debugger attachment, allowlisted CDP input
 * dispatch, Fail-Closed Origin Lock, and flood-resistant Panic Lock.
 */
export function createHostGuardrails(deps: HostGuardrailsDeps) {
  const rateLimiter =
    deps.rateLimiter ??
    createPeerInputRateLimiter({
      maxEvents: DEFAULT_INPUT_MAX_EVENTS_PER_WINDOW,
      windowMs: DEFAULT_INPUT_WINDOW_MS,
      ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
    });

  let active = false;
  let pinnedTabId: number | null = null;
  let pinnedOrigin: string | null = null;
  let debuggerAttached = false;
  let inputLocked = false;
  let originLocked = false;
  let panicLocked = false;
  let detachingSelf = false;
  let viewport: ViewportSize = { width: 1280, height: 720 };
  let dispatcher: ReturnType<typeof createCdpInputDispatcher> | null = null;

  function detachDebuggerSafely(tabId: number): void {
    if (!debuggerAttached) {
      return;
    }
    debuggerAttached = false;
    detachingSelf = true;
    void deps.debugger
      .detach({ tabId })
      .catch(() => undefined)
      .finally(() => {
        detachingSelf = false;
      });
  }

  function removeListeners(): void {
    deps.debugger.onEvent.removeListener(handleDebuggerEvent);
    deps.debugger.onDetach.removeListener(handleDebuggerDetach);
    deps.tabs.onUpdated.removeListener(handleTabUpdated);
  }

  function engageOriginLock(reason: string): void {
    if (!active || originLocked) {
      return;
    }
    originLocked = true;
    inputLocked = true;
    active = false;
    const tabId = pinnedTabId;
    removeListeners();
    deps.callbacks.onMuteOutgoingVideo();
    if (tabId !== null) {
      detachDebuggerSafely(tabId);
    }
    deps.callbacks.onOriginLock(reason);
  }

  function engagePanicLock(source: PanicLockSource): void {
    if (panicLocked && !active && !debuggerAttached) {
      return;
    }
    panicLocked = true;
    inputLocked = true;
    active = false;
    const tabId = pinnedTabId;
    removeListeners();
    deps.callbacks.onMuteOutgoingVideo();
    if (tabId !== null) {
      detachDebuggerSafely(tabId);
    }
    deps.callbacks.onPanicLock(source);
  }

  function resetPanicLock(): void {
    panicLocked = false;
    originLocked = false;
  }

  const handleDebuggerEvent = (
    source: { tabId?: number },
    method: string,
    params?: unknown,
  ): void => {
    if (!active || pinnedTabId === null || pinnedOrigin === null) {
      return;
    }
    if (source.tabId !== pinnedTabId) {
      return;
    }
    if (method === "Page.frameNavigated") {
      const { isTopLevel, url } = extractFrameNavigatedInfo(params);
      if (isTopLevel && !isSamePinnedOrigin(pinnedOrigin, url)) {
        engageOriginLock("Cross-origin or inaccessible top-level navigation.");
      }
    }
  };

  const handleTabUpdated = (
    tabId: number,
    changeInfo: { url?: string },
    tab?: { url?: string; width?: number; height?: number },
  ): void => {
    if (!active || pinnedTabId === null || pinnedOrigin === null) {
      return;
    }
    if (tabId !== pinnedTabId) {
      return;
    }
    if (
      typeof tab?.width === "number" &&
      tab.width > 0 &&
      typeof tab?.height === "number" &&
      tab.height > 0
    ) {
      viewport = { width: tab.width, height: tab.height };
    }
    if (changeInfo.url !== undefined) {
      if (!isSamePinnedOrigin(pinnedOrigin, changeInfo.url)) {
        engageOriginLock("Shared tab navigated to another origin.");
      }
    } else if (tab && tab.url === undefined) {
      engageOriginLock("Shared tab URL became inaccessible.");
    } else if (
      tab?.url !== undefined &&
      !isSamePinnedOrigin(pinnedOrigin, tab.url)
    ) {
      engageOriginLock("Shared tab origin changed.");
    }
  };

  const handleDebuggerDetach = (source: { tabId?: number }): void => {
    if (pinnedTabId === null || source.tabId !== pinnedTabId) {
      return;
    }
    debuggerAttached = false;
    if (detachingSelf) {
      return;
    }
    // User cancelled debugger banner or external detach: immediate Panic Lock, never auto-reattach.
    engagePanicLock("debugger-detach");
  };

  async function startSession(
    params: HostSessionStartParams,
  ): Promise<HostGuardrailState> {
    await stopSession();

    const tabInfo =
      params.initialUrl === undefined || params.viewport === undefined
        ? await deps.tabs.get(params.tabId)
        : undefined;

    const resolvedUrl = params.initialUrl ?? tabInfo?.url;
    const origin = parseTrustedOrigin(resolvedUrl);
    if (!origin) {
      throw new Error(
        "Cannot start sharing: tab URL must be an accessible http(s) origin.",
      );
    }

    if (params.viewport) {
      viewport = params.viewport;
    } else if (
      tabInfo &&
      typeof tabInfo.width === "number" &&
      tabInfo.width > 0 &&
      typeof tabInfo.height === "number" &&
      tabInfo.height > 0
    ) {
      viewport = { width: tabInfo.width, height: tabInfo.height };
    }

    pinnedTabId = params.tabId;
    pinnedOrigin = origin;
    inputLocked = false;
    originLocked = false;
    panicLocked = false;
    rateLimiter.clear();

    try {
      await deps.debugger.attach({ tabId: params.tabId }, "1.3");
    } catch (err) {
      pinnedTabId = null;
      pinnedOrigin = null;
      throw err;
    }
    debuggerAttached = true;

    try {
      await deps.debugger.sendCommand({ tabId: params.tabId }, "Page.enable");
    } catch (err) {
      detachDebuggerSafely(params.tabId);
      pinnedTabId = null;
      pinnedOrigin = null;
      throw err;
    }

    dispatcher = createCdpInputDispatcher({
      tabId: params.tabId,
      sendCommand: deps.debugger.sendCommand as CdpSendCommand,
      rateLimiter,
      getViewport: () => viewport,
    });

    active = true;
    deps.debugger.onEvent.addListener(handleDebuggerEvent);
    deps.debugger.onDetach.addListener(handleDebuggerDetach);
    deps.tabs.onUpdated.addListener(handleTabUpdated);

    return getState();
  }

  async function stopSession(): Promise<void> {
    const tabId = pinnedTabId;
    active = false;
    inputLocked = true;
    dispatcher = null;
    removeListeners();
    if (tabId !== null) {
      detachDebuggerSafely(tabId);
    }
    pinnedTabId = null;
    pinnedOrigin = null;
    rateLimiter.clear();
  }

  async function dispatchInput(
    guestPeerId: string,
    raw: unknown,
  ): Promise<DispatchInputResult> {
    if (!active || inputLocked || originLocked || panicLocked || !dispatcher) {
      return { accepted: false, reason: "disallowed-input" };
    }
    return dispatcher.dispatchRawInput(guestPeerId, raw);
  }

  function getState(): HostGuardrailState {
    return {
      active,
      pinnedTabId,
      pinnedOrigin,
      debuggerAttached,
      inputLocked,
      originLocked,
      panicLocked,
    };
  }

  return {
    startSession,
    stopSession,
    dispatchInput,
    engageOriginLock,
    engagePanicLock,
    resetPanicLock,
    getState,
  };
}
