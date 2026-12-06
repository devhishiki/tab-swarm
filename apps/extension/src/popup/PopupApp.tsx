import { RoomIdSchema } from "@tab-swarm/shared";
import { useCallback, useEffect, useState } from "react";
import {
  createAuthSessionStore,
  createChromeSessionStorageAdapter,
} from "../auth/chromeSessionStore.js";
import {
  createChromeWebAuthFlowLauncher,
  signInWithOidcPkce,
} from "../auth/oidc.js";
import { type ExtensionConfig, readExtensionConfig } from "../config.js";
import { buildViewerFragmentUrl } from "../shared/fragment.js";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
  ExtensionStateSnapshot,
} from "../shared/messages.js";
import { useExtensionStore } from "../state/useExtensionStore.js";

export interface PopupAppProps {
  config?: ExtensionConfig;
}

export function PopupApp({ config: providedConfig }: PopupAppProps) {
  const config = providedConfig ?? readExtensionConfig();
  const {
    authStatus,
    userEmail,
    authError,
    role,
    roomId,
    connectionStatus,
    encryptionStatus,
    connectedPeers,
    pendingJoinRequests,
    sessionError,
    panicLocked,
    lastPanicSource,
    originLocked,
    setAuthLoading,
    setAuthSigningIn,
    setAuthSession,
    setAuthError,
    clearAuth,
    setRoomSession,
    setEncryptionStatus,
    setPendingJoinRequests,
    setSessionError,
    engageOriginLock,
    clearOriginLock,
    engagePanicLock,
    resetPanicLock,
    removeJoinRequest,
  } = useExtensionStore();

  const [joinRoomInput, setJoinRoomInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  const applySnapshot = useCallback(
    (snapshot: ExtensionStateSnapshot) => {
      if (snapshot.panicLocked) {
        engagePanicLock(snapshot.lastPanicSource ?? "popup");
        return;
      }

      const activeHost =
        snapshot.offscreenStatus === "capturing" ||
        snapshot.offscreenStatus === "connecting";

      setRoomSession({
        role: activeHost ? "host" : "idle",
        roomId: snapshot.roomId,
        connectionStatus: snapshot.connectionStatus,
        connectedPeers: snapshot.connectedPeers,
      });
      setEncryptionStatus(
        snapshot.originLocked
          ? { ...snapshot.encryptionStatus, media: "inactive" }
          : snapshot.encryptionStatus,
      );
      setPendingJoinRequests(snapshot.pendingJoinRequests);
      if (snapshot.originLocked) {
        engageOriginLock(
          snapshot.sessionError ??
            "Cross-origin or inaccessible navigation detected.",
        );
      } else {
        clearOriginLock();
        if (snapshot.sessionError) {
          setSessionError(snapshot.sessionError);
        } else if (
          snapshot.offscreenStatus === "error" ||
          snapshot.connectionStatus === "error"
        ) {
          setSessionError("Failed to start host session.");
        }
      }
    },
    [
      clearOriginLock,
      engageOriginLock,
      engagePanicLock,
      setEncryptionStatus,
      setPendingJoinRequests,
      setRoomSession,
      setSessionError,
    ],
  );

  useEffect(() => {
    let active = true;
    async function hydrate() {
      setAuthLoading();
      try {
        const sessionStore = createAuthSessionStore(
          createChromeSessionStorageAdapter(),
        );
        const existing = await sessionStore.load();
        if (!active) return;
        if (existing) {
          setAuthSession(existing);
        } else {
          clearAuth();
        }
      } catch (err) {
        if (!active) return;
        setAuthError(
          err instanceof Error
            ? err.message
            : "Failed to read chrome.storage.session.",
        );
      }

      if (globalThis.chrome?.runtime?.sendMessage) {
        try {
          const resp = (await globalThis.chrome.runtime.sendMessage({
            type: "get-state",
          })) as ExtensionRuntimeResponse | undefined;
          if (active && resp?.ok) {
            applySnapshot(resp.state);
          }
        } catch {
          // Background worker may not be awake yet; local default stays safe.
        }
      }
    }

    void hydrate();

    const runtime = globalThis.chrome?.runtime;
    const listener = (message: ExtensionRuntimeMessage) => {
      if (!active || !message || typeof message !== "object") return;
      if (message.type === "panic-lock") {
        engagePanicLock(message.source);
        return;
      }
      if (message.type === "origin-lock") {
        engageOriginLock(message.reason);
        return;
      }
      if (message.type === "offscreen-status") {
        const current = useExtensionStore.getState();
        const nextOriginLocked =
          message.status === "idle" || message.status === "locked"
            ? false
            : (message.originLocked ?? false) || current.originLocked;
        applySnapshot({
          panicLocked: message.status === "locked",
          lastPanicSource: null,
          originLocked: nextOriginLocked,
          offscreenStatus: message.status,
          roomId: message.roomId,
          hostPeerId: message.hostPeerId ?? null,
          connectionStatus: message.connectionStatus ?? "disconnected",
          encryptionStatus: message.encryptionStatus ?? {
            media: "inactive",
            dataChannel: "inactive",
          },
          connectedPeers: message.connectedPeers,
          pendingJoinRequests: message.pendingJoinRequests ?? [],
          sessionError:
            message.error ?? (nextOriginLocked ? current.sessionError : null),
        });
      }
    };

    runtime?.onMessage?.addListener(listener);
    return () => {
      active = false;
      runtime?.onMessage?.removeListener(listener);
    };
  }, [
    applySnapshot,
    clearAuth,
    engageOriginLock,
    engagePanicLock,
    setAuthError,
    setAuthLoading,
    setAuthSession,
  ]);

  async function handleSignIn() {
    if (!config.oidc) {
      setAuthError("OIDC provider is not configured.");
      return;
    }

    setAuthSigningIn();
    try {
      const sessionStore = createAuthSessionStore(
        createChromeSessionStorageAdapter(),
      );
      const redirectUri = globalThis.chrome?.identity?.getRedirectURL("oidc");
      if (!redirectUri) {
        throw new Error("chrome.identity.getRedirectURL is unavailable.");
      }

      const session = await signInWithOidcPkce({
        config: config.oidc,
        redirectUri,
        launchWebAuthFlow: createChromeWebAuthFlowLauncher(),
        sessionStore,
      });
      setAuthSession(session);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "OIDC PKCE sign-in failed.",
      );
    }
  }

  async function handleSignOut() {
    try {
      const sessionStore = createAuthSessionStore(
        createChromeSessionStorageAdapter(),
      );
      await sessionStore.clear();
    } finally {
      clearAuth();
    }
  }

  async function handleTogglePanicLock() {
    if (panicLocked) {
      resetPanicLock();
      if (globalThis.chrome?.runtime?.sendMessage) {
        await globalThis.chrome.runtime
          .sendMessage({ type: "reset-panic-lock" })
          .catch(() => undefined);
      }
      return;
    }

    engagePanicLock("popup");
    if (globalThis.chrome?.runtime?.sendMessage) {
      await globalThis.chrome.runtime
        .sendMessage({ type: "panic-lock", source: "popup" })
        .catch(() => undefined);
    }
  }

  async function handleStartHost() {
    if (panicLocked) {
      setSessionError("Panic Lock is active. Reset Panic Lock before sharing.");
      return;
    }
    if (!config.signalingUrl) {
      setSessionError(
        "Signaling server URL is not configured (VITE_SIGNALING_URL).",
      );
      return;
    }
    clearOriginLock();
    setSessionError(null);
    let pinnedTab = false;
    async function unpinHostTab() {
      if (!pinnedTab || !globalThis.chrome?.runtime?.sendMessage) {
        return;
      }
      pinnedTab = false;
      await globalThis.chrome.runtime
        .sendMessage({ type: "host-unpin-tab" })
        .catch(() => undefined);
    }
    try {
      const sessionStore = createAuthSessionStore(
        createChromeSessionStorageAdapter(),
      );
      const session = await sessionStore.load();
      if (!session) {
        setSessionError("Sign in before starting a Host session.");
        return;
      }

      if (!globalThis.chrome?.runtime?.sendMessage) {
        setSessionError("Extension runtime messaging is unavailable.");
        return;
      }

      let streamId: string | undefined;
      if (globalThis.chrome?.tabs?.query) {
        // Capture the target tabId and Origin once at session start; never re-queried dynamically.
        const [initialTab] = await globalThis.chrome.tabs.query({
          active: true,
          currentWindow: true,
        });
        if (initialTab?.id !== undefined) {
          const pinResp = (await globalThis.chrome.runtime.sendMessage({
            type: "host-pin-tab",
            tabId: initialTab.id,
            ...(initialTab.url !== undefined
              ? { initialUrl: initialTab.url }
              : {}),
          })) as ExtensionRuntimeResponse | undefined;
          if (pinResp && !pinResp.ok) {
            setSessionError(pinResp.error);
            return;
          }
          if (pinResp?.ok) {
            pinnedTab = true;
            streamId = pinResp.streamId;
          }
        }
      }

      const ensureResp = (await globalThis.chrome.runtime.sendMessage({
        type: "ensure-offscreen",
      })) as ExtensionRuntimeResponse | undefined;
      if (ensureResp && !ensureResp.ok) {
        await unpinHostTab();
        setSessionError(ensureResp.error);
        return;
      }

      const startResp = (await globalThis.chrome.runtime.sendMessage({
        type: "host-start",
        signalingUrl: config.signalingUrl,
        token: session.token,
        ...(streamId !== undefined ? { streamId } : {}),
      })) as ExtensionRuntimeResponse | undefined;
      if (!startResp) {
        await unpinHostTab();
        setSessionError("Offscreen host did not respond to start request.");
        return;
      }
      if (!startResp.ok) {
        await unpinHostTab();
        if (startResp.state) {
          applySnapshot(startResp.state);
        }
        setSessionError(startResp.error);
        return;
      }
      if (
        startResp.state.offscreenStatus === "error" ||
        startResp.state.connectionStatus === "error" ||
        startResp.state.panicLocked
      ) {
        await unpinHostTab();
      }
      applySnapshot(startResp.state);
    } catch (err) {
      await unpinHostTab();
      setSessionError(
        err instanceof Error
          ? err.message
          : "Failed to start offscreen host session.",
      );
    }
  }

  async function handleStopHost() {
    if (globalThis.chrome?.runtime?.sendMessage) {
      await globalThis.chrome.runtime
        .sendMessage({ type: "host-stop" })
        .catch(() => undefined);
    }
    setRoomSession({
      role: "idle",
      roomId: null,
      connectionStatus: "disconnected",
      connectedPeers: 0,
    });
    clearOriginLock();
    setEncryptionStatus({ media: "inactive", dataChannel: "inactive" });
    setPendingJoinRequests([]);
  }

  async function handleApproveGuest(guestPeerId: string) {
    removeJoinRequest(guestPeerId);
    if (globalThis.chrome?.runtime?.sendMessage) {
      await globalThis.chrome.runtime
        .sendMessage({ type: "host-approve-guest", guestPeerId })
        .catch(() => undefined);
    }
  }

  async function handleRejectGuest(guestPeerId: string) {
    removeJoinRequest(guestPeerId);
    if (globalThis.chrome?.runtime?.sendMessage) {
      await globalThis.chrome.runtime
        .sendMessage({ type: "host-reject-guest", guestPeerId })
        .catch(() => undefined);
    }
  }

  async function handleOpenViewer(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = joinRoomInput.trim();
    const parsed = RoomIdSchema.safeParse(trimmed);
    if (!parsed.success) {
      setJoinError("Enter a valid UUID v4 Room ID.");
      return;
    }
    setJoinError(null);

    const baseViewerUrl =
      globalThis.chrome?.runtime?.getURL?.("viewer.html") ?? "viewer.html";
    const targetUrl = buildViewerFragmentUrl(baseViewerUrl, parsed.data);

    if (globalThis.chrome?.tabs?.create) {
      await globalThis.chrome.tabs.create({ url: targetUrl });
    } else if (typeof window !== "undefined") {
      window.open(targetUrl, "_blank", "noopener,noreferrer");
    }
  }

  const isHostActive =
    role === "host" &&
    (connectionStatus === "connecting" || connectionStatus === "connected");

  return (
    <main className="flex flex-col gap-3 p-4 text-sm text-slate-100">
      <header className="flex items-center justify-between border-b border-slate-800 pb-3">
        <div>
          <h1 className="text-base font-semibold tracking-tight text-white">
            tab-swarm
          </h1>
          <p className="text-xs text-slate-400">Zero Trust Tab Sharing</p>
        </div>
        <button
          type="button"
          onClick={() => void handleTogglePanicLock()}
          className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
            panicLocked
              ? "bg-amber-500 text-slate-950 hover:bg-amber-400"
              : "bg-rose-600 text-white hover:bg-rose-500"
          }`}
          title="Shortcut: Ctrl+Shift+X / Cmd+Shift+X"
        >
          {panicLocked ? "Reset Panic Lock" : "Panic Lock"}
        </button>
      </header>

      {panicLocked && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200"
        >
          Panic Lock engaged ({lastPanicSource ?? "manual"}). Remote input and
          outgoing streams are halted.
        </div>
      )}

      {originLocked && !panicLocked && (
        <div
          role="alert"
          className="rounded-md border border-amber-500/40 bg-amber-950/60 px-3 py-2 text-xs text-amber-200"
        >
          Origin Lock engaged
          {sessionError
            ? `: ${sessionError}${/[.!?]$/.test(sessionError) ? "" : "."}`
            : "."}{" "}
          Remote input is dropped and outgoing video is muted.
        </div>
      )}

      <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Authentication
          </span>
          <span className="text-xs text-slate-400">{authStatus}</span>
        </div>

        {!config.oidc ? (
          <p className="mt-2 text-xs text-amber-300">
            OIDC is not configured. Set VITE_OIDC_AUTHORIZATION_ENDPOINT,
            VITE_OIDC_TOKEN_ENDPOINT, and VITE_OIDC_CLIENT_ID.
          </p>
        ) : authStatus === "signed-in" && userEmail ? (
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-emerald-300">
              {userEmail}
            </span>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-800"
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="mt-2 flex flex-col gap-2">
            <button
              type="button"
              disabled={authStatus === "signing-in" || authStatus === "loading"}
              onClick={() => void handleSignIn()}
              className="w-full rounded-md bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {authStatus === "signing-in"
                ? "Signing in..."
                : "Sign in with OIDC PKCE"}
            </button>
            {authError && (
              <p role="alert" className="text-xs text-rose-400">
                {authError}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Host Session
          </span>
          <span className="text-xs text-slate-400">
            {originLocked ? "origin-locked" : connectionStatus}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            Media: {encryptionStatus.media.toUpperCase()}
          </span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            Input:{" "}
            {originLocked
              ? "LOCKED"
              : encryptionStatus.dataChannel.toUpperCase()}
          </span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            Peers: {connectedPeers}
          </span>
        </div>

        {roomId && role === "host" && (
          <p className="mt-2 break-all rounded bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-300">
            Room: {roomId}
          </p>
        )}

        {isHostActive ? (
          <button
            type="button"
            onClick={() => void handleStopHost()}
            className="mt-2.5 w-full rounded-md bg-slate-700 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-600"
          >
            Stop Host Session
          </button>
        ) : (
          <button
            type="button"
            disabled={authStatus !== "signed-in" || panicLocked}
            onClick={() => void handleStartHost()}
            className="mt-2.5 w-full rounded-md bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Start Offscreen Host
          </button>
        )}

        {sessionError && !originLocked && (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {sessionError}
          </p>
        )}

        {pendingJoinRequests.length > 0 && (
          <div className="mt-3 border-t border-slate-800 pt-2">
            <p className="text-xs font-medium text-slate-300">
              Pending Join Approvals
            </p>
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {pendingJoinRequests.map((req) => (
                <li
                  key={req.guestPeerId}
                  className="flex items-center justify-between rounded bg-slate-950 px-2 py-1.5 text-xs"
                >
                  <span className="truncate text-slate-200">
                    {req.guestEmail}
                  </span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => void handleApproveGuest(req.guestPeerId)}
                      className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRejectGuest(req.guestPeerId)}
                      className="rounded bg-slate-700 px-2 py-0.5 text-[11px] text-slate-200"
                    >
                      Reject
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
          Join as Guest
        </span>
        <form
          onSubmit={(e) => void handleOpenViewer(e)}
          className="mt-2 flex gap-2"
        >
          <input
            type="text"
            value={joinRoomInput}
            onChange={(e) => setJoinRoomInput(e.target.value)}
            placeholder="Room UUID v4"
            aria-label="Room ID"
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
          >
            Open Viewer
          </button>
        </form>
        {joinError && (
          <p role="alert" className="mt-1.5 text-xs text-rose-400">
            {joinError}
          </p>
        )}
      </section>
    </main>
  );
}
