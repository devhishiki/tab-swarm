import { PANIC_LOCK_COMMAND } from "../shared/constants.js";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
  ExtensionStateSnapshot,
  PanicLockSource,
} from "../shared/messages.js";

export interface BackgroundChromeApi {
  storage?: {
    session?: {
      setAccessLevel?: (options: {
        accessLevel: "TRUSTED_CONTEXTS";
      }) => Promise<void>;
    };
  };
  commands?: {
    onCommand: {
      addListener: (cb: (command: string) => void) => void;
    };
  };
  runtime: {
    onMessage: {
      addListener: (
        cb: (
          message: ExtensionRuntimeMessage,
          sender: chrome.runtime.MessageSender,
          sendResponse: (response: ExtensionRuntimeResponse) => void,
        ) => boolean | undefined,
      ) => void;
    };
    sendMessage?: (message: ExtensionRuntimeMessage) => Promise<unknown>;
  };
  offscreen?: {
    hasDocument?: () => Promise<boolean>;
    createDocument: (params: {
      url: string;
      reasons: chrome.offscreen.Reason[];
      justification: string;
    }) => Promise<void>;
  };
}

export const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";

export function createBackgroundController(chromeApi: BackgroundChromeApi) {
  const state: ExtensionStateSnapshot = {
    panicLocked: false,
    lastPanicSource: null,
    offscreenStatus: "idle",
    roomId: null,
    hostPeerId: null,
    connectionStatus: "disconnected",
    encryptionStatus: {
      media: "inactive",
      dataChannel: "inactive",
    },
    connectedPeers: 0,
    pendingJoinRequests: [],
    sessionError: null,
  };

  async function ensureTrustedSessionAccessLevel(): Promise<void> {
    const setAccessLevel = chromeApi.storage?.session?.setAccessLevel;
    if (typeof setAccessLevel === "function") {
      await setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    }
  }

  async function ensureOffscreenDocument(): Promise<void> {
    if (!chromeApi.offscreen) {
      throw new Error("chrome.offscreen API is unavailable.");
    }
    if (typeof chromeApi.offscreen.hasDocument === "function") {
      const exists = await chromeApi.offscreen.hasDocument();
      if (exists) {
        return;
      }
    }
    await chromeApi.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [
        "USER_MEDIA" as chrome.offscreen.Reason,
        "WEB_RTC" as chrome.offscreen.Reason,
      ],
      justification:
        "Maintain Host tabCapture ingestion and 1-to-N WebRTC peer connections while popup is closed.",
    });
  }

  function applyPanicLock(source: PanicLockSource): void {
    state.panicLocked = true;
    state.lastPanicSource = source;
    state.offscreenStatus = "locked";
    state.roomId = null;
    state.hostPeerId = null;
    state.connectionStatus = "disconnected";
    state.encryptionStatus = { media: "inactive", dataChannel: "inactive" };
    state.connectedPeers = 0;
    state.pendingJoinRequests = [];

    if (typeof chromeApi.runtime.sendMessage === "function") {
      void chromeApi.runtime
        .sendMessage({ type: "panic-lock", source })
        .catch(() => {
          // No active popup or offscreen listener open; state remains locked.
        });
    }
  }

  function snapshot(): ExtensionStateSnapshot {
    return {
      ...state,
      encryptionStatus: { ...state.encryptionStatus },
      pendingJoinRequests: [...state.pendingJoinRequests],
    };
  }

  function register(): void {
    void ensureTrustedSessionAccessLevel().catch(() => {
      // Surface storage availability errors during explicit auth operations.
    });

    chromeApi.commands?.onCommand.addListener((command) => {
      if (command === PANIC_LOCK_COMMAND) {
        applyPanicLock("command");
      }
    });

    chromeApi.runtime.onMessage.addListener(
      (message, _sender, sendResponse) => {
        if (!message || typeof message !== "object" || !("type" in message)) {
          sendResponse({ ok: false, error: "Invalid runtime message." });
          return false;
        }

        switch (message.type) {
          case "get-state": {
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "panic-lock": {
            applyPanicLock(message.source);
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "reset-panic-lock": {
            state.panicLocked = false;
            state.lastPanicSource = null;
            if (state.offscreenStatus === "locked") {
              state.offscreenStatus = "idle";
            }
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "offscreen-status": {
            if (!state.panicLocked || message.status === "locked") {
              state.offscreenStatus = message.status;
              state.roomId = message.roomId;
              state.hostPeerId = message.hostPeerId ?? state.hostPeerId;
              state.connectionStatus =
                message.connectionStatus ?? state.connectionStatus;
              state.encryptionStatus =
                message.encryptionStatus ?? state.encryptionStatus;
              state.connectedPeers = message.connectedPeers;
              state.pendingJoinRequests =
                message.pendingJoinRequests ?? state.pendingJoinRequests;
              state.sessionError = message.error ?? null;
            }
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "ensure-offscreen": {
            void ensureOffscreenDocument()
              .then(() => {
                sendResponse({ ok: true, state: snapshot() });
              })
              .catch((err: unknown) => {
                const msg =
                  err instanceof Error
                    ? err.message
                    : "Failed to initialize offscreen document.";
                sendResponse({ ok: false, error: msg });
              });
            return true;
          }
          case "host-start":
          case "host-stop":
          case "host-approve-guest":
          case "host-reject-guest":
          case "host-kick-guest": {
            // Handled by the offscreen host document listener.
            return false;
          }
          default: {
            sendResponse({ ok: false, error: "Unsupported message type." });
            return false;
          }
        }
      },
    );
  }

  return {
    getState: snapshot,
    applyPanicLock,
    ensureOffscreenDocument,
    register,
  };
}

if (typeof globalThis.chrome !== "undefined" && globalThis.chrome?.runtime) {
  const controller = createBackgroundController(
    globalThis.chrome as unknown as BackgroundChromeApi,
  );
  controller.register();
}
