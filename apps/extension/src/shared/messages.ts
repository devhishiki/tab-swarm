export type PanicLockSource = "popup" | "command" | "debugger-detach";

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

export type OffscreenHostStatus =
  | "idle"
  | "connecting"
  | "capturing"
  | "locked"
  | "error";

export type ExtensionRuntimeMessage =
  | { type: "get-state" }
  | { type: "panic-lock"; source: PanicLockSource }
  | { type: "reset-panic-lock" }
  | { type: "ensure-offscreen" }
  | {
      type: "host-start";
      signalingUrl: string;
      token: string;
    }
  | { type: "host-stop" }
  | { type: "host-approve-guest"; guestPeerId: string }
  | { type: "host-reject-guest"; guestPeerId: string }
  | { type: "host-kick-guest"; guestPeerId: string }
  | {
      type: "offscreen-status";
      status: OffscreenHostStatus;
      roomId: string | null;
      hostPeerId?: string | null;
      connectionStatus?: ConnectionStatus;
      encryptionStatus?: EncryptionStatus;
      connectedPeers: number;
      pendingJoinRequests?: PendingJoinRequest[];
      error?: string | null;
    };

export interface ExtensionStateSnapshot {
  panicLocked: boolean;
  lastPanicSource: PanicLockSource | null;
  offscreenStatus: OffscreenHostStatus;
  roomId: string | null;
  hostPeerId: string | null;
  connectionStatus: ConnectionStatus;
  encryptionStatus: EncryptionStatus;
  connectedPeers: number;
  pendingJoinRequests: PendingJoinRequest[];
  sessionError: string | null;
}

export type ExtensionRuntimeResponse =
  | { ok: true; state: ExtensionStateSnapshot }
  | { ok: false; error: string };
