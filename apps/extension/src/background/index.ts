import {
  createHostGuardrails,
  type DebuggerAdapter,
  type TabsAdapter,
} from "../host/hostGuardrails.js";
import { PANIC_LOCK_COMMAND } from "../shared/constants.js";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
  ExtensionStateSnapshot,
  PanicLockSource,
} from "../shared/messages.js";

export interface TabCaptureAdapter {
  getMediaStreamId(options: { targetTabId: number }): Promise<string>;
}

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
  debugger?: DebuggerAdapter;
  tabs?: TabsAdapter;
  tabCapture?: TabCaptureAdapter;
}

export const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";

export function createBackgroundController(chromeApi: BackgroundChromeApi) {
  const state: ExtensionStateSnapshot = {
    panicLocked: false,
    lastPanicSource: null,
    originLocked: false,
    pinnedTabId: null,
    pinnedOrigin: null,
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

  function broadcast(message: ExtensionRuntimeMessage): void {
    if (typeof chromeApi.runtime.sendMessage === "function") {
      void chromeApi.runtime.sendMessage(message).catch(() => {
        // No active popup or offscreen listener open.
      });
    }
  }

  function applyPanicLockState(source: PanicLockSource): void {
    state.panicLocked = true;
    state.lastPanicSource = source;
    state.offscreenStatus = "locked";
    state.roomId = null;
    state.hostPeerId = null;
    state.connectionStatus = "disconnected";
    state.encryptionStatus = { media: "inactive", dataChannel: "inactive" };
    state.connectedPeers = 0;
    state.pendingJoinRequests = [];
    broadcast({ type: "panic-lock", source });
  }

  const guardrails =
    chromeApi.debugger && chromeApi.tabs
      ? createHostGuardrails({
          debugger: chromeApi.debugger,
          tabs: chromeApi.tabs,
          callbacks: {
            onMuteOutgoingVideo: () => {
              state.encryptionStatus = {
                ...state.encryptionStatus,
                media: "inactive",
              };
            },
            onOriginLock: (reason) => {
              state.originLocked = true;
              state.sessionError = reason;
              state.encryptionStatus = {
                ...state.encryptionStatus,
                media: "inactive",
              };
              broadcast({ type: "origin-lock", reason });
            },
            onPanicLock: (source) => {
              applyPanicLockState(source);
            },
          },
        })
      : null;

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
    if (guardrails) {
      guardrails.engagePanicLock(source);
    } else {
      applyPanicLockState(source);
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
            guardrails?.resetPanicLock();
            state.panicLocked = false;
            state.lastPanicSource = null;
            state.originLocked = false;
            state.sessionError = null;
            if (state.offscreenStatus === "locked") {
              state.offscreenStatus = "idle";
            }
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "host-pin-tab": {
            if (state.panicLocked) {
              sendResponse({
                ok: false,
                error: "Panic Lock is active. Reset Panic Lock before sharing.",
              });
              return false;
            }
            if (!guardrails) {
              sendResponse({
                ok: false,
                error: "Host debugger/tabs adapters are unavailable.",
              });
              return false;
            }
            void (async () => {
              const guardrailState = await guardrails.startSession({
                tabId: message.tabId,
                ...(message.initialUrl !== undefined
                  ? { initialUrl: message.initialUrl }
                  : {}),
              });

              let streamId: string | undefined;
              try {
                if (chromeApi.tabCapture?.getMediaStreamId) {
                  streamId = await chromeApi.tabCapture.getMediaStreamId({
                    targetTabId: message.tabId,
                  });
                }
              } catch (err) {
                await guardrails.stopSession();
                state.pinnedTabId = null;
                state.pinnedOrigin = null;
                throw err;
              }

              state.pinnedTabId = guardrailState.pinnedTabId;
              state.pinnedOrigin = guardrailState.pinnedOrigin;
              state.originLocked = false;
              state.sessionError = null;

              sendResponse({
                ok: true,
                state: snapshot(),
                ...(streamId !== undefined ? { streamId } : {}),
              });
            })().catch((err: unknown) => {
              const msg =
                err instanceof Error
                  ? err.message
                  : "Failed to pin target tab for sharing.";
              sendResponse({ ok: false, error: msg });
            });
            return true;
          }
          case "host-input-event": {
            if (!guardrails) {
              sendResponse({
                ok: false,
                error: "Host input dispatcher is unavailable.",
              });
              return false;
            }
            void guardrails
              .dispatchInput(message.guestPeerId, message.raw)
              .then((res) => {
                if (res.accepted) {
                  sendResponse({ ok: true, state: snapshot() });
                } else {
                  sendResponse({
                    ok: false,
                    error: res.reason ?? "disallowed-input",
                  });
                }
              });
            return true;
          }
          case "offscreen-status": {
            if (!state.panicLocked || message.status === "locked") {
              state.offscreenStatus = message.status;
              state.roomId = message.roomId;
              state.hostPeerId = message.hostPeerId ?? state.hostPeerId;
              state.connectionStatus =
                message.connectionStatus ?? state.connectionStatus;
              const incomingEncryption =
                message.encryptionStatus ?? state.encryptionStatus;
              state.encryptionStatus = state.originLocked
                ? { ...incomingEncryption, media: "inactive" }
                : incomingEncryption;
              state.connectedPeers = message.connectedPeers;
              state.pendingJoinRequests =
                message.pendingJoinRequests ?? state.pendingJoinRequests;
              if (message.error) {
                state.sessionError = message.error;
              } else if (message.error === null && !state.originLocked) {
                state.sessionError = null;
              }
              if (
                !state.panicLocked &&
                message.roomId === null &&
                (message.status === "error" || message.status === "idle")
              ) {
                void guardrails?.stopSession();
                state.pinnedTabId = null;
                state.pinnedOrigin = null;
              }
            }
            sendResponse({ ok: true, state: snapshot() });
            return false;
          }
          case "host-unpin-tab": {
            void guardrails?.stopSession();
            state.pinnedTabId = null;
            state.pinnedOrigin = null;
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
          case "host-stop": {
            void guardrails?.stopSession();
            state.pinnedTabId = null;
            state.pinnedOrigin = null;
            state.originLocked = false;
            state.sessionError = null;
            return false;
          }
          case "host-start":
          case "host-approve-guest":
          case "host-reject-guest":
          case "host-kick-guest":
          case "origin-lock": {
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
    guardrails,
    register,
  };
}

if (typeof globalThis.chrome !== "undefined" && globalThis.chrome?.runtime) {
  const controller = createBackgroundController(
    globalThis.chrome as unknown as BackgroundChromeApi,
  );
  controller.register();
}
