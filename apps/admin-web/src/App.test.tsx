// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { OIDC_CALLBACK_MESSAGE_TYPE } from "./auth/oidc.js";
import { base64UrlEncode } from "./auth/pkce.js";
import type { AdminWebConfig } from "./config.js";
import { createAdminStore } from "./store/adminStore.js";

function encodeSegment(value: Record<string, unknown>): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  return `${encodeSegment({ alg: "RS256", typ: "JWT" })}.${encodeSegment(payload)}.sig`;
}

const configuredEnv: AdminWebConfig = {
  signalingApiUrl: "https://signal.example.com",
  extensionId: "abcdefghijklmnopabcdefghijklmnop",
  extensionWebstoreUrl: "https://chromewebstore.google.com/detail/example",
  oidc: {
    authorizationEndpoint: "https://idp.example.com/authorize",
    tokenEndpoint: "https://idp.example.com/token",
    clientId: "admin-web-client",
    redirectUri: "https://admin.example.com/",
    issuer: "https://idp.example.com",
    hostedDomain: "example.com",
    scope: "openid email profile",
    allowedAlgs: ["RS256"],
  },
};

describe("Admin Web App", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shows explicit unconfigured warning without fake auth when OIDC config is missing", () => {
    const store = createAdminStore({
      config: {
        ...configuredEnv,
        oidc: {
          ...configuredEnv.oidc,
          authorizationEndpoint: "",
          tokenEndpoint: "",
          clientId: "",
        },
      },
    });

    render(<App store={store} />);

    expect(screen.getByText("OIDC provider is not configured.")).toBeTruthy();
    const signInBtn = screen.getByRole("button", {
      name: "Sign in with OIDC (PKCE)",
    }) as HTMLButtonElement;
    expect(signInBtn.disabled).toBe(true);
    expect(
      screen.getByText("Chrome Extension Distribution Guide"),
    ).toBeTruthy();
  });

  it("completes OIDC PKCE sign-in, generates fragment session URLs, revokes rooms, and manages allowlist with error/empty states", async () => {
    const now = Date.now();
    const roomId = "550e8400-e29b-41d4-a716-446655440000";
    let openedUrl = "";
    let roomsCallCount = 0;

    const fakeFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === configuredEnv.oidc.tokenEndpoint) {
          const parsedAuth = new URL(openedUrl);
          const nonce = parsedAuth.searchParams.get("nonce");
          return new Response(
            JSON.stringify({
              id_token: makeFakeJwt({
                email: "admin@example.com",
                email_verified: true,
                exp: Math.floor(now / 1000) + 3600,
                nonce,
                iss: configuredEnv.oidc.issuer,
                aud: configuredEnv.oidc.clientId,
                hd: configuredEnv.oidc.hostedDomain,
                role: "admin",
              }),
            }),
            { status: 200 },
          );
        }

        if (url.endsWith("/api/rooms") && init?.method === "GET") {
          roomsCallCount += 1;
          if (roomsCallCount === 1) {
            return new Response(
              JSON.stringify({ message: "Signaling store unavailable" }),
              { status: 503 },
            );
          }
          return new Response(
            JSON.stringify({
              rooms: [
                {
                  roomId,
                  hostEmail: "host@example.com",
                  participantCount: 2,
                },
              ],
            }),
            { status: 200 },
          );
        }

        if (url.endsWith(`/api/rooms/${roomId}`) && init?.method === "DELETE") {
          return new Response(null, { status: 204 });
        }

        if (url.endsWith("/api/allowlist") && init?.method === "GET") {
          return new Response(JSON.stringify({ allowlist: [] }), {
            status: 200,
          });
        }

        if (url.endsWith("/api/allowlist") && init?.method === "POST") {
          return new Response(JSON.stringify({ email: "pair@example.com" }), {
            status: 201,
          });
        }

        if (
          url.endsWith("/api/allowlist/pair%40example.com") &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 });
        }

        return new Response(null, { status: 404 });
      },
    ) as unknown as typeof fetch;

    const store = createAdminStore({
      config: configuredEnv,
      fetchImpl: fakeFetch,
      nowMs: () => now,
      openAuthPopup: (url) => {
        openedUrl = url;
        return {} as Window;
      },
    });

    render(<App store={store} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with OIDC (PKCE)" }),
    );

    await waitFor(() => {
      expect(openedUrl).not.toBe("");
    });

    const parsedAuth = new URL(openedUrl);
    const state = parsedAuth.searchParams.get("state") ?? "";

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          type: OIDC_CALLBACK_MESSAGE_TYPE,
          code: "auth-code-xyz",
          state,
        },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("admin@example.com")).toBeTruthy();
    });

    // Tokens never enter Web Storage
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Explicit error state shown when initial GET /api/rooms failed (503)
    await waitFor(() => {
      expect(screen.getByText("Signaling store unavailable")).toBeTruthy();
    });

    // Explicit empty state shown when GET /api/allowlist returned []
    expect(
      screen.getByText(
        "Allowlist is empty. Non-admin users are denied access (403) until explicitly added.",
      ),
    ).toBeTruthy();

    // Refresh rooms -> succeeds and renders room row
    fireEvent.click(screen.getByRole("button", { name: "Refresh Rooms" }));
    await waitFor(() => {
      expect(screen.getByText(roomId)).toBeTruthy();
    });

    // Use room for fragment session URL generator (#room=<roomId>, never ?room=)
    fireEvent.click(screen.getByRole("button", { name: "Use for URL" }));
    const output = screen.getByLabelText("Generated session URL");
    expect(output.textContent).toBe(
      `chrome-extension://${configuredEnv.extensionId}/viewer.html#room=${roomId}`,
    );

    // Revoke room -> transitions to empty rooms state
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => {
      expect(
        screen.getByText("No active rooms on the signaling server."),
      ).toBeTruthy();
    });

    // Add and remove allowlist user
    const emailInput = screen.getByLabelText("Authorized user email");
    fireEvent.change(emailInput, { target: { value: "pair@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add User" }));
    await waitFor(() => {
      expect(screen.getByText("pair@example.com")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(screen.queryByText("pair@example.com")).toBeNull();
    });
  });

  it("relays popup OIDC callback only once under React StrictMode", async () => {
    const postMessageSpy = vi.fn();
    const closeSpy = vi.fn();
    const originalOpenerDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "opener",
    );
    const originalClose = window.close;

    window.history.replaceState(
      {},
      "",
      "/?code=popup-code-1&state=popup-state-1",
    );
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: { postMessage: postMessageSpy },
    });
    window.close = closeSpy;

    try {
      const store = createAdminStore({ config: configuredEnv });
      render(
        <StrictMode>
          <App store={store} />
        </StrictMode>,
      );

      await waitFor(() => {
        expect(postMessageSpy).toHaveBeenCalledTimes(1);
      });
      expect(postMessageSpy).toHaveBeenCalledWith(
        {
          type: OIDC_CALLBACK_MESSAGE_TYPE,
          code: "popup-code-1",
          state: "popup-state-1",
        },
        window.location.origin,
      );
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe("");
    } finally {
      window.close = originalClose;
      if (originalOpenerDescriptor) {
        Object.defineProperty(window, "opener", originalOpenerDescriptor);
      } else {
        delete (window as { opener?: unknown }).opener;
      }
      window.history.replaceState({}, "", "/");
    }
  });

  it("handles same-window and duplicate OIDC callbacks under StrictMode with a single token exchange", async () => {
    const now = Date.now();
    let openedUrl = "";
    const usedCodes = new Set<string>();
    let tokenCalls = 0;

    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === configuredEnv.oidc.tokenEndpoint) {
        tokenCalls += 1;
        if (usedCodes.has("single-use-code")) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), {
            status: 400,
          });
        }
        usedCodes.add("single-use-code");
        const parsedAuth = new URL(openedUrl);
        const nonce = parsedAuth.searchParams.get("nonce");
        return new Response(
          JSON.stringify({
            id_token: makeFakeJwt({
              email: "admin@example.com",
              email_verified: true,
              exp: Math.floor(now / 1000) + 3600,
              nonce,
              iss: configuredEnv.oidc.issuer,
              aud: configuredEnv.oidc.clientId,
              hd: configuredEnv.oidc.hostedDomain,
              role: "admin",
            }),
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/rooms")) {
        return new Response(JSON.stringify({ rooms: [] }), { status: 200 });
      }
      if (url.endsWith("/api/allowlist")) {
        return new Response(JSON.stringify({ allowlist: [] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const store = createAdminStore({
      config: configuredEnv,
      fetchImpl: fakeFetch,
      nowMs: () => now,
      openAuthPopup: (url) => {
        openedUrl = url;
        return {} as Window;
      },
    });

    await store.getState().beginLogin();
    const state = new URL(openedUrl).searchParams.get("state") ?? "";
    window.history.replaceState(
      {},
      "",
      `/?code=single-use-code&state=${encodeURIComponent(state)}`,
    );

    try {
      render(
        <StrictMode>
          <App store={store} />
        </StrictMode>,
      );

      await waitFor(() => {
        expect(screen.getByText("admin@example.com")).toBeTruthy();
      });

      // Even if a duplicate MessageEvent arrives with the same code/state, no second exchange runs.
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: OIDC_CALLBACK_MESSAGE_TYPE,
            code: "single-use-code",
            state,
          },
        }),
      );

      await waitFor(() => {
        expect(store.getState().authStatus).toBe("authenticated");
      });
      expect(tokenCalls).toBe(1);
      expect(screen.queryByText(/invalid_grant/)).toBeNull();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
});
