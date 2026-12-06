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
});
