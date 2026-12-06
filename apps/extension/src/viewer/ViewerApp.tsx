import { RoomIdSchema } from "@tab-swarm/shared";
import { useEffect, useRef, useState } from "react";
import {
  createAuthSessionStore,
  createChromeSessionStorageAdapter,
} from "../auth/chromeSessionStore.js";
import { type ExtensionConfig, readExtensionConfig } from "../config.js";
import { parseRoomFragment } from "../shared/fragment.js";
import { useExtensionStore } from "../state/useExtensionStore.js";
import { createGuestPeerManager } from "../webrtc/guestPeerManager.js";
import {
  mapKeyEventToDomInput,
  mapMouseEventToDomInput,
  mapWheelEventToDomInput,
} from "./domInputMapper.js";

export interface ViewerAppProps {
  initialHash?: string;
  config?: ExtensionConfig;
  guestPeerFactory?: typeof createGuestPeerManager;
}

export function ViewerApp({
  initialHash,
  config: providedConfig,
  guestPeerFactory = createGuestPeerManager,
}: ViewerAppProps) {
  const config = providedConfig ?? readExtensionConfig();
  const resolvedHash =
    initialHash ?? (typeof window !== "undefined" ? window.location.hash : "");
  const initialParsed = parseRoomFragment(resolvedHash);

  const [roomId, setRoomId] = useState<string | null>(initialParsed.roomId);
  const [fragmentError, setFragmentError] = useState<string | null>(
    initialParsed.error,
  );
  const [manualRoomInput, setManualRoomInput] = useState("");
  const {
    connectionStatus,
    encryptionStatus,
    sessionError,
    panicLocked,
    setRoomSession,
    setEncryptionStatus,
    setSessionError,
  } = useExtensionStore();

  const configurationError = !config.signalingUrl
    ? "Signaling server URL is not configured (VITE_SIGNALING_URL)."
    : null;
  const activeError = configurationError ?? sessionError;
  const displayConnectionStatus =
    activeError && connectionStatus === "disconnected"
      ? "error"
      : connectionStatus;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const guestRef = useRef<ReturnType<typeof createGuestPeerManager> | null>(
    null,
  );

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleHashChange = () => {
      const next = parseRoomFragment(window.location.hash);
      setRoomId(next.roomId);
      setFragmentError(next.error);
      setSessionError(null);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [setSessionError]);

  useEffect(() => {
    if (!roomId || !config.signalingUrl) {
      return;
    }
    if (!globalThis.chrome?.storage?.session) {
      setSessionError(
        "chrome.storage.session is unavailable; open the viewer inside the extension and sign in via the popup.",
      );
      return;
    }

    setSessionError(null);
    let cancelled = false;
    const manager = guestPeerFactory({
      onStateChange: (snapshot) => {
        if (cancelled) return;
        setRoomSession({
          role: "guest",
          roomId: snapshot.roomId,
          connectionStatus: snapshot.connectionStatus,
          connectedPeers: snapshot.connectionStatus === "connected" ? 1 : 0,
        });
        setEncryptionStatus(snapshot.encryptionStatus);
        setSessionError(snapshot.error);
      },
      onRemoteStream: (stream) => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      },
    });
    guestRef.current = manager;

    void (async () => {
      try {
        const sessionStore = createAuthSessionStore(
          createChromeSessionStorageAdapter(),
        );
        const session = await sessionStore.load();
        if (cancelled) return;
        if (!session) {
          setSessionError("Sign in via the extension popup before joining.");
          return;
        }
        await manager.join({
          signalingUrl: config.signalingUrl as string,
          token: session.token,
          roomId,
        });
      } catch (err) {
        if (cancelled) return;
        setSessionError(
          err instanceof Error ? err.message : "Failed to join room.",
        );
      }
    })();

    return () => {
      cancelled = true;
      manager.leave();
      guestRef.current = null;
    };
  }, [
    config.signalingUrl,
    guestPeerFactory,
    roomId,
    setEncryptionStatus,
    setRoomSession,
    setSessionError,
  ]);

  function handleSelectRoom(e: React.FormEvent) {
    e.preventDefault();
    const parsed = RoomIdSchema.safeParse(manualRoomInput.trim());
    if (!parsed.success) {
      setFragmentError("Enter a valid UUID v4 Room ID.");
      return;
    }
    setFragmentError(null);
    setSessionError(null);
    setRoomId(parsed.data);
    if (typeof window !== "undefined") {
      window.location.hash = `room=${encodeURIComponent(parsed.data)}`;
    }
  }

  function handleMouse(
    action: "move" | "down" | "up",
    e: React.MouseEvent<HTMLVideoElement>,
  ) {
    if (panicLocked || !videoRef.current || !guestRef.current) return;
    const mapped = mapMouseEventToDomInput(
      action,
      e.nativeEvent,
      videoRef.current.getBoundingClientRect(),
    );
    if (mapped) {
      guestRef.current.sendInputEvent(mapped);
    }
  }

  function handleWheel(e: React.WheelEvent<HTMLVideoElement>) {
    if (panicLocked || !videoRef.current || !guestRef.current) return;
    const mapped = mapWheelEventToDomInput(
      e.nativeEvent,
      videoRef.current.getBoundingClientRect(),
    );
    if (mapped) {
      guestRef.current.sendInputEvent(mapped);
    }
  }

  function handleKey(
    action: "down" | "up",
    e: React.KeyboardEvent<HTMLVideoElement>,
  ) {
    if (panicLocked || !guestRef.current) return;
    const mapped = mapKeyEventToDomInput(action, e.nativeEvent);
    if (mapped) {
      e.preventDefault();
      guestRef.current.sendInputEvent(mapped);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-4 p-6 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-lg font-semibold text-white">
            tab-swarm Guest Viewer
          </h1>
          <p className="text-xs text-slate-400">
            Allowlisted remote input over DTLS + SRTP encrypted media
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-slate-800 px-2.5 py-1 text-slate-200">
            Status: {displayConnectionStatus}
          </span>
          <span className="rounded-md bg-slate-800 px-2.5 py-1 text-slate-200">
            Media: {encryptionStatus.media.toUpperCase()}
          </span>
          <span className="rounded-md bg-slate-800 px-2.5 py-1 text-slate-200">
            Input: {encryptionStatus.dataChannel.toUpperCase()}
          </span>
          {panicLocked && (
            <span className="rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white">
              PANIC LOCKED
            </span>
          )}
        </div>
      </header>

      {fragmentError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/60 p-3 text-sm text-rose-200"
        >
          {fragmentError}
        </div>
      )}

      {configurationError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/60 p-3 text-sm text-rose-200"
        >
          {configurationError}
        </div>
      )}

      {sessionError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/60 p-3 text-sm text-rose-200"
        >
          {sessionError}
        </div>
      )}

      {roomId ? (
        <section className="flex flex-1 flex-col gap-3">
          <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-2 text-xs">
            <span className="text-slate-400">Room ID (from URL fragment)</span>
            <code className="font-mono text-emerald-300">{roomId}</code>
          </div>

          <div className="relative flex min-h-[420px] flex-1 items-center justify-center rounded-xl border border-slate-800 bg-slate-900">
            <video
              ref={videoRef}
              tabIndex={0}
              aria-label="Shared host tab stream"
              autoPlay
              playsInline
              onMouseMove={(e) => handleMouse("move", e)}
              onMouseDown={(e) => handleMouse("down", e)}
              onMouseUp={(e) => handleMouse("up", e)}
              onWheel={handleWheel}
              onKeyDown={(e) => handleKey("down", e)}
              onKeyUp={(e) => handleKey("up", e)}
              className="max-h-[75vh] w-full rounded-xl object-contain focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <track kind="captions" />
            </video>
            {connectionStatus !== "connected" && (
              <p className="pointer-events-none absolute px-4 text-center text-sm text-slate-400">
                {panicLocked
                  ? "Panic Lock engaged. Remote input and video stream are halted."
                  : activeError || connectionStatus === "error"
                    ? "Unable to connect to room."
                    : "Waiting for host approval and WebRTC video stream..."}
              </p>
            )}
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="text-sm font-semibold text-white">No room selected</h2>
          <p className="mt-1 text-xs text-slate-400">
            Open a session URL ending in <code>#room=&lt;uuid&gt;</code> or
            enter a Room ID below.
          </p>
          <form
            onSubmit={handleSelectRoom}
            className="mt-4 flex max-w-md gap-2"
          >
            <input
              type="text"
              value={manualRoomInput}
              onChange={(e) => setManualRoomInput(e.target.value)}
              placeholder="Room UUID v4"
              aria-label="Room ID"
              className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              Load Room
            </button>
          </form>
        </section>
      )}
    </main>
  );
}
