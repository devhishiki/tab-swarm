// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_SESSION_STORAGE_KEY } from "../auth/chromeSessionStore.js";
import {
  type BackgroundChromeApi,
  createBackgroundController,
} from "../background/index.js";
import type { ExtensionConfig } from "../config.js";
import { OffscreenApp } from "../offscreen/OffscreenApp.js";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from "../shared/messages.js";
import {
  INITIAL_EXTENSION_STATE,
  useExtensionStore,
} from "../state/useExtensionStore.js";
import type { HostMeshManagerDeps } from "../webrtc/hostMeshManager.js";
import { PopupApp } from "./PopupApp.js";

const TEST_CONFIG: ExtensionConfig = {
  signalingUrl: "http://localhost:8080",
  oidc: {
    authorizationEndpoint: "https://idp.example.com/authorize",
    tokenEndpoint: "https://idp.example.com/token",
    clientId: "test-client-id",
    scope: "openid email profile",
  },
};

function setupSignedInStorage() {
  const storageData: Record<string, unknown> = {
    [AUTH_SESSION_STORAGE_KEY]: {
      token: "test-host-token",
      idToken: "test-host-id-token",
      email: "host@example.com",
      expiresAt: Date.now() + 60 * 60 * 1000,
    },
  };
  return {
    get: vi.fn(async (keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (key in storageData) {
          out[key] = storageData[key];
        }
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(storageData, items);
    }),
    remove: vi.fn(async (keys: string[]) => {
      for (const key of keys) {
        delete storageData[key];
      }
    }),
    setAccessLevel: vi.fn(async () => {}),
  };
}

describe("PopupApp host-start error handling", () => {
  beforeEach(() => {
    useExtensionStore.setState({
      ...INITIAL_EXTENSION_STATE,
      encryptionStatus: { ...INITIAL_EXTENSION_STATE.encryptionStatus },
      pendingJoinRequests: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("displays an error alert when starting Offscreen Host fails on ICE/signaling fetch", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];

    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn((cb: (typeof listeners)[number]) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            return await new Promise((resolve) => {
              let handledAsync = false;
              let settled = false;
              const sendResponse = (resp: ExtensionRuntimeResponse) => {
                if (!settled) {
                  settled = true;
                  resolve(resp);
                }
              };
              for (const listener of [...listeners]) {
                const res = listener(
                  msg,
                  {} as chrome.runtime.MessageSender,
                  sendResponse,
                );
                if (res === true) {
                  handledAsync = true;
                }
              }
              if (!handledAsync && !settled) {
                settled = true;
                resolve(undefined);
              }
            });
          },
        ),
      },
    };

    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:8080"),
    );

    render(
      <>
        <OffscreenApp />
        <PopupApp config={TEST_CONFIG} />
      </>,
    );

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(startButton);

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(alerts.length).toBeGreaterThan(0);
      expect(
        alerts.some((el) => el.textContent?.includes("ECONNREFUSED")),
      ).toBe(true);
    });

    expect(useExtensionStore.getState().sessionError).toContain("ECONNREFUSED");
    expect(useExtensionStore.getState().connectionStatus).toBe("error");
  });

  it("preserves sessionError when host-start returns ok: true with an error snapshot", async () => {
    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      runtime: {
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            if (msg.type === "host-start") {
              return {
                ok: true,
                state: {
                  panicLocked: false,
                  lastPanicSource: null,
                  offscreenStatus: "error",
                  roomId: null,
                  hostPeerId: null,
                  connectionStatus: "error",
                  encryptionStatus: {
                    media: "inactive",
                    dataChannel: "inactive",
                  },
                  connectedPeers: 0,
                  pendingJoinRequests: [],
                  sessionError: "ICE server request rejected (HTTP 503).",
                },
              };
            }
            return undefined;
          },
        ),
      },
    };

    render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(startButton);

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("HTTP 503");
    });
    expect(useExtensionStore.getState().sessionError).toBe(
      "ICE server request rejected (HTTP 503).",
    );
  });

  it("shows an explicit error when host-start receives no runtime response", async () => {
    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      runtime: {
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        sendMessage: vi.fn(async () => undefined),
      },
    };

    render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(startButton);

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("did not respond");
    });
  });

  it("preserves Origin Lock alert and muted state when PopupApp reopens after cross-origin navigation", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];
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

    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      offscreen: {
        hasDocument: async () => true,
        createDocument: async () => {},
      },
      tabs: {
        query: async () => [{ id: 42, url: "https://app.example.com/ide" }],
        get: async (tabId: number) => ({
          id: tabId,
          url: "https://app.example.com/ide",
          width: 1280,
          height: 720,
        }),
        onUpdated: {
          addListener: (cb: (typeof tabUpdatedListeners)[number]) =>
            tabUpdatedListeners.push(cb),
          removeListener: vi.fn(),
        },
      },
      debugger: {
        attach: vi.fn(async () => {}),
        detach: vi.fn(async () => {}),
        sendCommand: vi.fn(async () => ({})),
        onEvent: {
          addListener: (cb: (typeof dbgEventListeners)[number]) =>
            dbgEventListeners.push(cb),
          removeListener: vi.fn(),
        },
        onDetach: {
          addListener: (cb: (typeof dbgDetachListeners)[number]) =>
            dbgDetachListeners.push(cb),
          removeListener: vi.fn(),
        },
      },
      tabCapture: {
        getMediaStreamId: vi.fn(async () => "stream-42"),
      },
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn((cb: (typeof listeners)[number]) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            return await new Promise((resolve) => {
              let handledAsync = false;
              let settled = false;
              const sendResponse = (resp: ExtensionRuntimeResponse) => {
                if (!settled) {
                  settled = true;
                  resolve(resp);
                }
              };
              for (const listener of [...listeners]) {
                const res = listener(
                  msg,
                  {} as chrome.runtime.MessageSender,
                  sendResponse,
                );
                if (res === true) {
                  handledAsync = true;
                }
              }
              if (!handledAsync && !settled) {
                settled = true;
                resolve(undefined);
              }
            });
          },
        ),
      },
    };

    const controller = createBackgroundController(
      (globalThis as { chrome: BackgroundChromeApi }).chrome,
    );
    controller.register();

    const roomId = "550e8400-e29b-41d4-a716-446655440000";
    let mediaMuted = false;
    const fakeMeshFactory = vi.fn((deps: HostMeshManagerDeps = {}) => {
      const makeSnapshot = () => ({
        status: "capturing" as const,
        roomId,
        hostPeerId: "host-1",
        connectionStatus: "connected" as const,
        encryptionStatus: {
          media: (mediaMuted ? "inactive" : "srtp") as "inactive" | "srtp",
          dataChannel: "dtls" as const,
        },
        connectedPeers: 1,
        pendingJoinRequests: [],
        error: null,
        panicLocked: false,
      });
      return {
        getSnapshot: makeSnapshot,
        start: vi.fn(async () => {
          deps.onStateChange?.(makeSnapshot());
        }),
        stop: vi.fn(),
        approveGuest: vi.fn(),
        rejectGuest: vi.fn(),
        kickGuest: vi.fn(),
        attachMediaStream: vi.fn(),
        muteOutgoingTracks: vi.fn(() => {
          mediaMuted = true;
          deps.onStateChange?.(makeSnapshot());
        }),
        engagePanicLock: vi.fn(),
        resetPanicLock: vi.fn(),
      };
    });

    const offscreen = render(
      <OffscreenApp hostMeshFactory={fakeMeshFactory} />,
    );
    const popup1 = render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(startButton);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Stop Host Session" }),
      ).toBeTruthy();
    });

    // Close popup (unmount) while OffscreenApp and background stay alive.
    popup1.unmount();

    // Trigger cross-origin top-level navigation on the pinned tab.
    for (const cb of [...dbgEventListeners]) {
      cb({ tabId: 42 }, "Page.frameNavigated", {
        frame: { url: "https://evil.example.net/phish" },
      });
    }

    await waitFor(() => {
      const bgState = controller.getState();
      expect(bgState.originLocked).toBe(true);
      expect(bgState.sessionError).toContain("Cross-origin");
      expect(bgState.encryptionStatus.media).toBe("inactive");
    });

    // Reopen popup (fresh mount + store reset to simulate fresh popup window).
    useExtensionStore.setState({
      ...INITIAL_EXTENSION_STATE,
      encryptionStatus: { ...INITIAL_EXTENSION_STATE.encryptionStatus },
      pendingJoinRequests: [],
    });
    render(<PopupApp config={TEST_CONFIG} />);

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("Origin Lock engaged");
      expect(alert.textContent).toContain("Remote input is dropped");
      expect(alert.textContent).toContain("outgoing video is muted");
    });
    expect(screen.getByText("Media: INACTIVE")).toBeTruthy();
    expect(screen.getByText("Input: LOCKED")).toBeTruthy();
    expect(screen.getByText("origin-locked")).toBeTruthy();

    offscreen.unmount();
  });

  it("keeps Origin Lock alert visible while PopupApp is open and clears it on Stop Host Session", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];
    const dbgEventListeners: Array<
      (source: { tabId?: number }, method: string, params?: unknown) => void
    > = [];

    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      offscreen: {
        hasDocument: async () => true,
        createDocument: async () => {},
      },
      tabs: {
        query: async () => [{ id: 42, url: "https://app.example.com/ide" }],
        get: async (tabId: number) => ({
          id: tabId,
          url: "https://app.example.com/ide",
          width: 1280,
          height: 720,
        }),
        onUpdated: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      debugger: {
        attach: vi.fn(async () => {}),
        detach: vi.fn(async () => {}),
        sendCommand: vi.fn(async () => ({})),
        onEvent: {
          addListener: (cb: (typeof dbgEventListeners)[number]) =>
            dbgEventListeners.push(cb),
          removeListener: vi.fn(),
        },
        onDetach: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      tabCapture: {
        getMediaStreamId: vi.fn(async () => "stream-42"),
      },
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn((cb: (typeof listeners)[number]) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            return await new Promise((resolve) => {
              let handledAsync = false;
              let settled = false;
              const sendResponse = (resp: ExtensionRuntimeResponse) => {
                if (!settled) {
                  settled = true;
                  resolve(resp);
                }
              };
              for (const listener of [...listeners]) {
                const res = listener(
                  msg,
                  {} as chrome.runtime.MessageSender,
                  sendResponse,
                );
                if (res === true) {
                  handledAsync = true;
                }
              }
              if (!handledAsync && !settled) {
                settled = true;
                resolve(undefined);
              }
            });
          },
        ),
      },
    };

    const controller = createBackgroundController(
      (globalThis as { chrome: BackgroundChromeApi }).chrome,
    );
    controller.register();

    const roomId = "550e8400-e29b-41d4-a716-446655440000";
    let mediaMuted = false;
    let active = true;
    const fakeMeshFactory = vi.fn((deps: HostMeshManagerDeps = {}) => {
      const makeSnapshot = () => ({
        status: (active ? "capturing" : "idle") as "capturing" | "idle",
        roomId: active ? roomId : null,
        hostPeerId: active ? "host-1" : null,
        connectionStatus: (active ? "connected" : "disconnected") as
          | "connected"
          | "disconnected",
        encryptionStatus: {
          media: (active && !mediaMuted ? "srtp" : "inactive") as
            | "inactive"
            | "srtp",
          dataChannel: (active ? "dtls" : "inactive") as "dtls" | "inactive",
        },
        connectedPeers: active ? 1 : 0,
        pendingJoinRequests: [],
        error: null,
        panicLocked: false,
      });
      return {
        getSnapshot: makeSnapshot,
        start: vi.fn(async () => {
          active = true;
          deps.onStateChange?.(makeSnapshot());
        }),
        stop: vi.fn(() => {
          active = false;
          deps.onStateChange?.(makeSnapshot());
        }),
        approveGuest: vi.fn(),
        rejectGuest: vi.fn(),
        kickGuest: vi.fn(),
        attachMediaStream: vi.fn(),
        muteOutgoingTracks: vi.fn(() => {
          mediaMuted = true;
          deps.onStateChange?.(makeSnapshot());
        }),
        engagePanicLock: vi.fn(),
        resetPanicLock: vi.fn(),
      };
    });

    const offscreen = render(
      <OffscreenApp hostMeshFactory={fakeMeshFactory} />,
    );
    render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(startButton);

    const stopButton = await screen.findByRole("button", {
      name: "Stop Host Session",
    });

    for (const cb of [...dbgEventListeners]) {
      cb({ tabId: 42 }, "Page.frameNavigated", {
        frame: { url: "https://evil.example.net/phish" },
      });
    }

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("Origin Lock engaged");
      expect(alert.textContent).toContain("outgoing video is muted");
    });

    fireEvent.click(stopButton);

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(controller.getState().originLocked).toBe(false);
      expect(controller.getState().sessionError).toBeNull();
    });

    offscreen.unmount();
  });

  it("detaches chrome.debugger when Start Offscreen Host fails on unreachable signaling server", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];
    const dbgAttach = vi.fn(async () => {});
    const dbgDetach = vi.fn(async () => {});

    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      offscreen: {
        hasDocument: async () => true,
        createDocument: async () => {},
      },
      tabs: {
        query: async () => [{ id: 42, url: "https://app.example.com/ide" }],
        get: async (tabId: number) => ({
          id: tabId,
          url: "https://app.example.com/ide",
          width: 1280,
          height: 720,
        }),
        onUpdated: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      debugger: {
        attach: dbgAttach,
        detach: dbgDetach,
        sendCommand: vi.fn(async () => ({})),
        onEvent: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        onDetach: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      tabCapture: {
        getMediaStreamId: vi.fn(async () => "stream-42"),
      },
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn((cb: (typeof listeners)[number]) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            return await new Promise((resolve) => {
              let handledAsync = false;
              let settled = false;
              const sendResponse = (resp: ExtensionRuntimeResponse) => {
                if (!settled) {
                  settled = true;
                  resolve(resp);
                }
              };
              for (const listener of [...listeners]) {
                const res = listener(
                  msg,
                  {} as chrome.runtime.MessageSender,
                  sendResponse,
                );
                if (res === true) {
                  handledAsync = true;
                }
              }
              if (!handledAsync && !settled) {
                settled = true;
                resolve(undefined);
              }
            });
          },
        ),
      },
    };

    const controller = createBackgroundController(
      (globalThis as { chrome: BackgroundChromeApi }).chrome,
    );
    controller.register();

    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:8080"),
    );

    const offscreen = render(<OffscreenApp />);
    render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(startButton);

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(
        alerts.some((el) => el.textContent?.includes("ECONNREFUSED")),
      ).toBe(true);
    });

    await waitFor(() => {
      expect(dbgAttach).toHaveBeenCalledTimes(1);
      expect(dbgDetach).toHaveBeenCalledTimes(1);
      expect(dbgDetach).toHaveBeenCalledWith({ tabId: 42 });
    });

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
    });
    expect(controller.getState().sessionError).toContain("ECONNREFUSED");
    expect(
      screen.getByRole("button", { name: "Start Offscreen Host" }),
    ).toBeTruthy();

    offscreen.unmount();
  });

  it("detaches chrome.debugger when ensure-offscreen fails after host-pin-tab", async () => {
    const listeners: Array<
      (
        message: ExtensionRuntimeMessage,
        sender: chrome.runtime.MessageSender,
        sendResponse: (resp: ExtensionRuntimeResponse) => void,
      ) => boolean | undefined
    > = [];
    const dbgAttach = vi.fn(async () => {});
    const dbgDetach = vi.fn(async () => {});
    const sessionStorage = setupSignedInStorage();

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: sessionStorage,
      },
      offscreen: {
        hasDocument: async () => false,
        createDocument: vi.fn(async () => {
          throw new Error("Offscreen document creation blocked");
        }),
      },
      tabs: {
        query: async () => [{ id: 42, url: "https://app.example.com/ide" }],
        get: async (tabId: number) => ({
          id: tabId,
          url: "https://app.example.com/ide",
          width: 1280,
          height: 720,
        }),
        onUpdated: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      debugger: {
        attach: dbgAttach,
        detach: dbgDetach,
        sendCommand: vi.fn(async () => ({})),
        onEvent: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        onDetach: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      tabCapture: {
        getMediaStreamId: vi.fn(async () => "stream-42"),
      },
      runtime: {
        onMessage: {
          addListener: (cb: (typeof listeners)[number]) => listeners.push(cb),
          removeListener: vi.fn((cb: (typeof listeners)[number]) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        sendMessage: vi.fn(
          async (
            msg: ExtensionRuntimeMessage,
          ): Promise<ExtensionRuntimeResponse | undefined> => {
            return await new Promise((resolve) => {
              let handledAsync = false;
              let settled = false;
              const sendResponse = (resp: ExtensionRuntimeResponse) => {
                if (!settled) {
                  settled = true;
                  resolve(resp);
                }
              };
              for (const listener of [...listeners]) {
                const res = listener(
                  msg,
                  {} as chrome.runtime.MessageSender,
                  sendResponse,
                );
                if (res === true) {
                  handledAsync = true;
                }
              }
              if (!handledAsync && !settled) {
                settled = true;
                resolve(undefined);
              }
            });
          },
        ),
      },
    };

    const controller = createBackgroundController(
      (globalThis as { chrome: BackgroundChromeApi }).chrome,
    );
    controller.register();

    render(<PopupApp config={TEST_CONFIG} />);

    const startButton = await screen.findByRole("button", {
      name: "Start Offscreen Host",
    });
    await waitFor(() => {
      expect((startButton as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(startButton);

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(
        "Offscreen document creation blocked",
      );
    });

    expect(dbgAttach).toHaveBeenCalledTimes(1);
    expect(dbgDetach).toHaveBeenCalledTimes(1);
    expect(dbgDetach).toHaveBeenCalledWith({ tabId: 42 });
    expect(controller.guardrails?.getState().debuggerAttached).toBe(false);
    expect(controller.getState().pinnedTabId).toBeNull();
  });
});
