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
    connectedPeers: 0,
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
    state.connectedPeers = 0;

    if (typeof chromeApi.runtime.sendMessage === "function") {
      void chromeApi.runtime
        .sendMessage({ type: "panic-lock", source })
        .catch(() => {
          // No active popup or offscreen listener open; state remains locked.
        });
    }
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
            sendResponse({ ok: true, state: { ...state } });
            return false;
          }
          case "panic-lock": {
            applyPanicLock(message.source);
            sendResponse({ ok: true, state: { ...state } });
            return false;
          }
          case "reset-panic-lock": {
            state.panicLocked = false;
            state.lastPanicSource = null;
            if (state.offscreenStatus === "locked") {
              state.offscreenStatus = "idle";
            }
            sendResponse({ ok: true, state: { ...state } });
            return false;
          }
          case "offscreen-status": {
            state.offscreenStatus = message.status;
            state.roomId = message.roomId;
            state.connectedPeers = message.connectedPeers;
            sendResponse({ ok: true, state: { ...state } });
            return false;
          }
          case "ensure-offscreen": {
            void ensureOffscreenDocument()
              .then(() => {
                sendResponse({ ok: true, state: { ...state } });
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
          default: {
            sendResponse({ ok: false, error: "Unsupported message type." });
            return false;
          }
        }
      },
    );
  }

  return {
    getState: (): ExtensionStateSnapshot => ({ ...state }),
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
