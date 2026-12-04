import { create, type StateCreator } from "zustand";
import { createStore } from "zustand/vanilla";
import type { AuthSession } from "../auth/chromeSessionStore.js";
import type { PanicLockSource } from "../shared/messages.js";

export type AuthStatus =
  | "loading"
  | "signed-out"
  | "signing-in"
  | "signed-in"
  | "error";

export type SessionRole = "idle" | "host" | "guest";

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "waiting-approval"
  | "connected"
  | "error";

export interface EncryptionStatus {
  media: "srtp" | "inactive";
  dataChannel: "dtls" | "inactive";
}

export interface PendingJoinRequest {
  guestPeerId: string;
  guestEmail: string;
}

export interface ExtensionState {
  authStatus: AuthStatus;
  userEmail: string | null;
  tokenExpiresAt: number | null;
  authError: string | null;

  role: SessionRole;
  roomId: string | null;
  connectionStatus: ConnectionStatus;
  encryptionStatus: EncryptionStatus;
  connectedPeers: number;
  pendingJoinRequests: PendingJoinRequest[];
  sessionError: string | null;

  panicLocked: boolean;
  lastPanicSource: PanicLockSource | null;

  setAuthLoading: () => void;
  setAuthSigningIn: () => void;
  setAuthSession: (session: AuthSession) => void;
  setAuthError: (message: string) => void;
  clearAuth: () => void;

  setRoomSession: (params: {
    role: SessionRole;
    roomId: string | null;
    connectionStatus: ConnectionStatus;
    connectedPeers?: number;
  }) => void;
  setEncryptionStatus: (status: EncryptionStatus) => void;
  addJoinRequest: (request: PendingJoinRequest) => void;
  removeJoinRequest: (guestPeerId: string) => void;
  setSessionError: (message: string | null) => void;

  engagePanicLock: (source: PanicLockSource) => void;
  resetPanicLock: () => void;
}

export const INITIAL_EXTENSION_STATE = {
  authStatus: "signed-out" as AuthStatus,
  userEmail: null,
  tokenExpiresAt: null,
  authError: null,

  role: "idle" as SessionRole,
  roomId: null,
  connectionStatus: "disconnected" as ConnectionStatus,
  encryptionStatus: {
    media: "inactive",
    dataChannel: "inactive",
  } satisfies EncryptionStatus,
  connectedPeers: 0,
  pendingJoinRequests: [] as PendingJoinRequest[],
  sessionError: null,

  panicLocked: false,
  lastPanicSource: null,
};

const extensionStateCreator: StateCreator<ExtensionState> = (set) => ({
  ...INITIAL_EXTENSION_STATE,

  setAuthLoading: () =>
    set({
      authStatus: "loading",
      authError: null,
    }),

  setAuthSigningIn: () =>
    set({
      authStatus: "signing-in",
      authError: null,
    }),

  setAuthSession: (session) =>
    set({
      authStatus: "signed-in",
      userEmail: session.email,
      tokenExpiresAt: session.expiresAt,
      authError: null,
    }),

  setAuthError: (message) =>
    set({
      authStatus: "error",
      userEmail: null,
      tokenExpiresAt: null,
      authError: message,
    }),

  clearAuth: () =>
    set({
      authStatus: "signed-out",
      userEmail: null,
      tokenExpiresAt: null,
      authError: null,
    }),

  setRoomSession: ({ role, roomId, connectionStatus, connectedPeers }) =>
    set((state) => ({
      role,
      roomId,
      connectionStatus,
      connectedPeers: connectedPeers ?? state.connectedPeers,
      sessionError: null,
    })),

  setEncryptionStatus: (encryptionStatus) => set({ encryptionStatus }),

  addJoinRequest: (request) =>
    set((state) => {
      if (
        state.pendingJoinRequests.some(
          (r) => r.guestPeerId === request.guestPeerId,
        )
      ) {
        return state;
      }
      return {
        pendingJoinRequests: [...state.pendingJoinRequests, request],
      };
    }),

  removeJoinRequest: (guestPeerId) =>
    set((state) => ({
      pendingJoinRequests: state.pendingJoinRequests.filter(
        (r) => r.guestPeerId !== guestPeerId,
      ),
    })),

  setSessionError: (sessionError) => set({ sessionError }),

  engagePanicLock: (source) =>
    set({
      panicLocked: true,
      lastPanicSource: source,
      connectionStatus: "disconnected",
      encryptionStatus: {
        media: "inactive",
        dataChannel: "inactive",
      },
      connectedPeers: 0,
      pendingJoinRequests: [],
    }),

  resetPanicLock: () =>
    set({
      panicLocked: false,
      lastPanicSource: null,
    }),
});

export function createExtensionStore() {
  return createStore<ExtensionState>()(extensionStateCreator);
}

export const useExtensionStore = create<ExtensionState>()(
  extensionStateCreator,
);
