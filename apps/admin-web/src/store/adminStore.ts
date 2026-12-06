import type { RoomId } from "@tab-swarm/shared";
import { createStore, useStore } from "zustand";
import {
  type AdminApiClient,
  type AdminApiClientOptions,
  type AllowlistEntry,
  createAdminApiClient,
  type RoomSummary,
} from "../api/client.js";
import {
  parseAndValidateIdToken,
  type ValidatedAdminUser,
} from "../auth/jwt.js";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  type OidcCallbackPayload,
} from "../auth/oidc.js";
import {
  createPkcePair,
  generateRandomToken,
  type PkceChallengePair,
} from "../auth/pkce.js";
import { type AdminWebConfig, loadAdminWebConfig } from "../config.js";

export type AuthStatus =
  | "signed-out"
  | "signing-in"
  | "authenticated"
  | "error";

export type LoadStatus = "idle" | "loading" | "loaded" | "error";

export interface PendingOidcAuth {
  codeVerifier: string;
  state: string;
  nonce: string;
}

export interface AdminState {
  config: AdminWebConfig;
  authStatus: AuthStatus;
  token: string | null;
  user: ValidatedAdminUser | null;
  pendingAuth: PendingOidcAuth | null;
  authError: string | null;

  rooms: RoomSummary[];
  roomsStatus: LoadStatus;
  roomsError: string | null;
  revokingRoomId: string | null;
  roomActionError: string | null;

  allowlist: AllowlistEntry[];
  allowlistStatus: LoadStatus;
  allowlistError: string | null;
  mutatingEmail: string | null;
  allowlistActionError: string | null;

  selectedRoomId: string;

  setSelectedRoomId: (roomId: string) => void;
  beginLogin: () => Promise<Window | null>;
  completeLoginCallback: (
    payload: Omit<OidcCallbackPayload, "type">,
  ) => Promise<void>;
  signOut: (reason?: string) => void;
  refreshRooms: () => Promise<void>;
  revokeRoom: (roomId: RoomId) => Promise<void>;
  refreshAllowlist: () => Promise<void>;
  addAllowlistEmail: (email: string) => Promise<boolean>;
  removeAllowlistEmail: (email: string) => Promise<void>;
}

export interface AdminStoreDeps {
  config?: AdminWebConfig;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  createApiClient?: (options: AdminApiClientOptions) => AdminApiClient;
  openAuthPopup?: (url: string) => Window | null;
  pkceFactory?: () => Promise<PkceChallengePair>;
  randomToken?: (byteLength?: number) => string;
}

function defaultOpenAuthPopup(url: string): Window | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.open(
    url,
    "tab_swarm_oidc",
    "popup=yes,width=520,height=660,noopener=no",
  );
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function createAdminStore(deps: AdminStoreDeps = {}) {
  const config = deps.config ?? loadAdminWebConfig();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const openAuthPopup = deps.openAuthPopup ?? defaultOpenAuthPopup;
  const pkceFactory = deps.pkceFactory ?? createPkcePair;
  const randomToken = deps.randomToken ?? generateRandomToken;
  const apiClientFactory = deps.createApiClient ?? createAdminApiClient;

  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let authAttemptId = 0;
  let inFlightExchange: {
    attemptId: number;
    state: string;
    code: string;
    promise: Promise<void>;
  } | null = null;
  let completedExchange: { state: string; code: string } | null = null;

  function clearExpiryTimer(): void {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  }

  const store = createStore<AdminState>()((set, get) => {
    const apiClient = apiClientFactory({
      baseUrl: config.signalingApiUrl,
      getToken: () => {
        const state = get();
        if (!state.token || !state.user) {
          return null;
        }
        if (state.user.expiresAtMs <= nowMs()) {
          state.signOut("Session expired. Please sign in again.");
          return null;
        }
        return state.token;
      },
      fetchImpl,
      onUnauthorized: () => {
        get().signOut(
          "Session rejected by signaling server (401). Please sign in again.",
        );
      },
    });

    function scheduleExpiry(expiresAtMs: number): void {
      clearExpiryTimer();
      const remainingMs = expiresAtMs - nowMs();
      if (remainingMs <= 0) {
        get().signOut("Session expired. Please sign in again.");
        return;
      }
      // Cap single setTimeout delay to 2^31 - 1 ms (~24.8 days)
      const clampedMs = Math.min(remainingMs, 2_147_483_647);
      expiryTimer = setTimeout(() => {
        const currentUser = get().user;
        if (currentUser && currentUser.expiresAtMs <= nowMs()) {
          get().signOut("Session expired. Please sign in again.");
        }
      }, clampedMs);
    }

    return {
      config,
      authStatus: "signed-out",
      token: null,
      user: null,
      pendingAuth: null,
      authError: null,

      rooms: [],
      roomsStatus: "idle",
      roomsError: null,
      revokingRoomId: null,
      roomActionError: null,

      allowlist: [],
      allowlistStatus: "idle",
      allowlistError: null,
      mutatingEmail: null,
      allowlistActionError: null,

      selectedRoomId: "",

      setSelectedRoomId: (roomId: string) => {
        set({ selectedRoomId: roomId });
      },

      beginLogin: async () => {
        authAttemptId += 1;
        inFlightExchange = null;
        completedExchange = null;
        set({ authError: null });
        try {
          const pkce = await pkceFactory();
          const state = randomToken(32);
          const nonce = randomToken(32);

          const authUrl = buildAuthorizationUrl(config.oidc, {
            codeChallenge: pkce.codeChallenge,
            state,
            nonce,
          });

          set({
            authStatus: "signing-in",
            pendingAuth: {
              codeVerifier: pkce.codeVerifier,
              state,
              nonce,
            },
            authError: null,
          });

          const popup = openAuthPopup(authUrl);
          if (!popup) {
            set({
              authStatus: "error",
              pendingAuth: null,
              authError:
                "Sign-in popup was blocked. Allow popups for this site and try again.",
            });
            return null;
          }
          return popup;
        } catch (err) {
          set({
            authStatus: "error",
            pendingAuth: null,
            authError: getErrorMessage(err, "Unable to start OIDC sign-in."),
          });
          return null;
        }
      },

      completeLoginCallback: async (payload) => {
        if (
          !payload.error &&
          payload.state &&
          payload.code &&
          inFlightExchange &&
          inFlightExchange.state === payload.state &&
          inFlightExchange.code === payload.code
        ) {
          return inFlightExchange.promise;
        }

        if (
          !payload.error &&
          payload.state &&
          payload.code &&
          completedExchange &&
          completedExchange.state === payload.state &&
          completedExchange.code === payload.code &&
          get().authStatus === "authenticated"
        ) {
          return;
        }

        const pending = get().pendingAuth;

        if (payload.error) {
          set({
            authStatus: "error",
            pendingAuth: null,
            authError: payload.errorDescription ?? payload.error,
          });
          return;
        }

        if (!pending) {
          set({
            authStatus: "error",
            authError:
              "No in-memory OIDC login session found. Start sign-in again.",
          });
          return;
        }

        if (!payload.state || payload.state !== pending.state) {
          set({
            authStatus: "error",
            pendingAuth: null,
            authError: "OIDC state mismatch. Sign-in rejected.",
          });
          return;
        }

        if (!payload.code) {
          set({
            authStatus: "error",
            pendingAuth: null,
            authError: "OIDC callback missing authorization code.",
          });
          return;
        }

        // Consume pendingAuth before awaiting so duplicate callbacks cannot
        // fire a second token exchange with the single-use authorization code.
        const attemptId = authAttemptId;
        const code = payload.code;
        const state = payload.state;
        set({ pendingAuth: null });

        let finished = false;
        const exchangePromise = (async () => {
          try {
            const tokens = await exchangeAuthorizationCode(
              config.oidc,
              {
                code,
                codeVerifier: pending.codeVerifier,
              },
              fetchImpl,
            );

            if (authAttemptId !== attemptId) {
              return;
            }

            const validatedUser = parseAndValidateIdToken(tokens.idToken, {
              expectedNonce: pending.nonce,
              expectedIssuer: config.oidc.issuer,
              expectedAudience: config.oidc.clientId,
              expectedHostedDomain: config.oidc.hostedDomain,
              allowedAlgs: config.oidc.allowedAlgs,
              nowMs: nowMs(),
            });

            if (authAttemptId !== attemptId) {
              return;
            }

            completedExchange = { state, code };
            set({
              authStatus: "authenticated",
              token: tokens.idToken,
              user: validatedUser,
              pendingAuth: null,
              authError: null,
            });
            scheduleExpiry(validatedUser.expiresAtMs);
          } catch (err) {
            if (authAttemptId !== attemptId) {
              return;
            }
            clearExpiryTimer();
            set({
              authStatus: "error",
              token: null,
              user: null,
              pendingAuth: null,
              authError: getErrorMessage(err, "OIDC authentication failed."),
            });
          } finally {
            finished = true;
            if (inFlightExchange?.attemptId === attemptId) {
              inFlightExchange = null;
            }
          }
        })();

        if (!finished) {
          inFlightExchange = {
            attemptId,
            state,
            code,
            promise: exchangePromise,
          };
        }
        return exchangePromise;
      },

      signOut: (reason?: string) => {
        authAttemptId += 1;
        inFlightExchange = null;
        completedExchange = null;
        clearExpiryTimer();
        set({
          authStatus: reason ? "error" : "signed-out",
          token: null,
          user: null,
          pendingAuth: null,
          authError: reason ?? null,
          rooms: [],
          roomsStatus: "idle",
          roomsError: null,
          revokingRoomId: null,
          roomActionError: null,
          allowlist: [],
          allowlistStatus: "idle",
          allowlistError: null,
          mutatingEmail: null,
          allowlistActionError: null,
        });
      },

      refreshRooms: async () => {
        set({
          roomsStatus: "loading",
          roomsError: null,
          roomActionError: null,
        });
        try {
          const rooms = await apiClient.listRooms();
          set({ rooms, roomsStatus: "loaded", roomsError: null });
        } catch (err) {
          set({
            rooms: [],
            roomsStatus: "error",
            roomsError: getErrorMessage(
              err,
              "Failed to load active rooms from signaling server.",
            ),
          });
        }
      },

      revokeRoom: async (roomId: RoomId) => {
        set({ revokingRoomId: roomId, roomActionError: null });
        try {
          await apiClient.revokeRoom(roomId);
          set((state) => ({
            revokingRoomId: null,
            rooms: state.rooms.filter((r) => r.roomId !== roomId),
            selectedRoomId:
              state.selectedRoomId === roomId ? "" : state.selectedRoomId,
          }));
        } catch (err) {
          set({
            revokingRoomId: null,
            roomActionError: getErrorMessage(err, "Failed to revoke room."),
          });
        }
      },

      refreshAllowlist: async () => {
        set({
          allowlistStatus: "loading",
          allowlistError: null,
          allowlistActionError: null,
        });
        try {
          const allowlist = await apiClient.listAllowlist();
          set({ allowlist, allowlistStatus: "loaded", allowlistError: null });
        } catch (err) {
          set({
            allowlist: [],
            allowlistStatus: "error",
            allowlistError: getErrorMessage(
              err,
              "Failed to load allowlist from signaling server.",
            ),
          });
        }
      },

      addAllowlistEmail: async (email: string) => {
        const trimmed = email.trim();
        set({ mutatingEmail: trimmed, allowlistActionError: null });
        try {
          const entry = await apiClient.addAllowlistEmail(trimmed);
          set((state) => {
            const exists = state.allowlist.some(
              (item) => item.email.toLowerCase() === entry.email.toLowerCase(),
            );
            return {
              mutatingEmail: null,
              allowlist: exists ? state.allowlist : [...state.allowlist, entry],
            };
          });
          return true;
        } catch (err) {
          set({
            mutatingEmail: null,
            allowlistActionError: getErrorMessage(
              err,
              "Failed to add user to allowlist.",
            ),
          });
          return false;
        }
      },

      removeAllowlistEmail: async (email: string) => {
        set({ mutatingEmail: email, allowlistActionError: null });
        try {
          await apiClient.removeAllowlistEmail(email);
          set((state) => ({
            mutatingEmail: null,
            allowlist: state.allowlist.filter((item) => item.email !== email),
          }));
        } catch (err) {
          set({
            mutatingEmail: null,
            allowlistActionError: getErrorMessage(
              err,
              "Failed to remove user from allowlist.",
            ),
          });
        }
      },
    };
  });

  return store;
}

export type AdminStore = ReturnType<typeof createAdminStore>;

export const defaultAdminStore = createAdminStore();

export function useAdminStore<T>(
  selector: (state: AdminState) => T,
  store: AdminStore = defaultAdminStore,
): T {
  return useStore(store, selector);
}
