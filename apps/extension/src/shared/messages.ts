export type PanicLockSource = "popup" | "command" | "debugger-detach";

export type ExtensionRuntimeMessage =
  | { type: "get-state" }
  | { type: "panic-lock"; source: PanicLockSource }
  | { type: "reset-panic-lock" }
  | { type: "ensure-offscreen" }
  | {
      type: "offscreen-status";
      status: "idle" | "capturing" | "locked";
      roomId: string | null;
      connectedPeers: number;
    };

export interface ExtensionStateSnapshot {
  panicLocked: boolean;
  lastPanicSource: PanicLockSource | null;
  offscreenStatus: "idle" | "capturing" | "locked";
  roomId: string | null;
  connectedPeers: number;
}

export type ExtensionRuntimeResponse =
  | { ok: true; state: ExtensionStateSnapshot }
  | { ok: false; error: string };
