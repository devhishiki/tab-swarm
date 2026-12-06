// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_SESSION_STORAGE_KEY } from "../auth/chromeSessionStore.js";
import {
  INITIAL_EXTENSION_STATE,
  useExtensionStore,
} from "../state/useExtensionStore.js";
import type { GuestPeerManagerDeps } from "../webrtc/guestPeerManager.js";
import { ViewerApp } from "./ViewerApp.js";

const VALID_ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";

function setupSessionStorage(signedIn: boolean) {
  const storageData: Record<string, unknown> = signedIn
    ? {
        [AUTH_SESSION_STORAGE_KEY]: {
          token: "test-guest-token",
          idToken: "test-guest-id-token",
          email: "guest@example.com",
          expiresAt: Date.now() + 60 * 60 * 1000,
        },
      }
    : {};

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

describe("ViewerApp configuration and connection error states", () => {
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

  it("shows an explicit alert and does not hang waiting when VITE_SIGNALING_URL is unconfigured", () => {
    render(
      <ViewerApp
        initialHash={`#room=${VALID_ROOM_ID}`}
        config={{ signalingUrl: null, oidc: null }}
      />,
    );

    const alerts = screen.getAllByRole("alert");
    expect(
      alerts.some((el) =>
        el.textContent?.includes(
          "Signaling server URL is not configured (VITE_SIGNALING_URL).",
        ),
      ),
    ).toBe(true);
    expect(screen.getByText("Status: error")).toBeTruthy();
    expect(screen.queryByText(/Waiting for host approval/i)).toBeNull();
  });

  it("shows an explicit alert when chrome.storage.session is unavailable", async () => {
    render(
      <ViewerApp
        initialHash={`#room=${VALID_ROOM_ID}`}
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
      />,
    );

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(
        alerts.some((el) =>
          el.textContent?.includes("chrome.storage.session is unavailable"),
        ),
      ).toBe(true);
    });
    expect(screen.getByText("Status: error")).toBeTruthy();
    expect(screen.queryByText(/Waiting for host approval/i)).toBeNull();
  });

  it("shows an explicit alert when user is not signed in", async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: setupSessionStorage(false),
      },
    };

    render(
      <ViewerApp
        initialHash={`#room=${VALID_ROOM_ID}`}
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
      />,
    );

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(
        alerts.some((el) =>
          el.textContent?.includes(
            "Sign in via the extension popup before joining.",
          ),
        ),
      ).toBe(true);
    });
    expect(screen.getByText("Status: error")).toBeTruthy();
    expect(screen.queryByText(/Waiting for host approval/i)).toBeNull();
  });

  it("shows waiting for host approval when configured and joining a room", async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: setupSessionStorage(true),
      },
    };

    const join = vi.fn(
      async (_params: {
        signalingUrl: string;
        token: string;
        roomId: string;
      }) => undefined,
    );
    const leave = vi.fn();
    const fakeGuestFactory = vi.fn((deps: GuestPeerManagerDeps = {}) => {
      return {
        getSnapshot: () => ({
          roomId: VALID_ROOM_ID,
          hostPeerId: null,
          guestPeerId: null,
          connectionStatus: "waiting-approval" as const,
          encryptionStatus: {
            media: "inactive" as const,
            dataChannel: "inactive" as const,
          },
          error: null,
        }),
        join: async (params: {
          signalingUrl: string;
          token: string;
          roomId: string;
        }) => {
          await join(params);
          deps.onStateChange?.({
            roomId: params.roomId,
            hostPeerId: null,
            guestPeerId: null,
            connectionStatus: "waiting-approval",
            encryptionStatus: { media: "inactive", dataChannel: "inactive" },
            error: null,
          });
        },
        leave,
        sendInputEvent: vi.fn(() => false),
      };
    });

    render(
      <ViewerApp
        initialHash={`#room=${VALID_ROOM_ID}`}
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
        guestPeerFactory={fakeGuestFactory}
      />,
    );

    await waitFor(() => {
      expect(join).toHaveBeenCalledWith({
        signalingUrl: "http://localhost:8080",
        token: "test-guest-token",
        roomId: VALID_ROOM_ID,
      });
    });
    expect(screen.getByText("Status: waiting-approval")).toBeTruthy();
    expect(
      screen.getByText("Waiting for host approval and WebRTC video stream..."),
    ).toBeTruthy();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });
});
