import { RoomIdSchema } from "@tab-swarm/shared";
import { useEffect, useState } from "react";
import { parseRoomFragment } from "../shared/fragment.js";
import { useExtensionStore } from "../state/useExtensionStore.js";

export interface ViewerAppProps {
  initialHash?: string;
}

export function ViewerApp({ initialHash }: ViewerAppProps) {
  const resolvedHash =
    initialHash ?? (typeof window !== "undefined" ? window.location.hash : "");
  const initialParsed = parseRoomFragment(resolvedHash);

  const [roomId, setRoomId] = useState<string | null>(initialParsed.roomId);
  const [fragmentError, setFragmentError] = useState<string | null>(
    initialParsed.error,
  );
  const [manualRoomInput, setManualRoomInput] = useState("");
  const { connectionStatus, encryptionStatus, panicLocked } =
    useExtensionStore();

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleHashChange = () => {
      const next = parseRoomFragment(window.location.hash);
      setRoomId(next.roomId);
      setFragmentError(next.error);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  function handleSelectRoom(e: React.FormEvent) {
    e.preventDefault();
    const parsed = RoomIdSchema.safeParse(manualRoomInput.trim());
    if (!parsed.success) {
      setFragmentError("Enter a valid UUID v4 Room ID.");
      return;
    }
    setFragmentError(null);
    setRoomId(parsed.data);
    if (typeof window !== "undefined") {
      window.location.hash = `room=${encodeURIComponent(parsed.data)}`;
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
            Status: {connectionStatus}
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

      {roomId ? (
        <section className="flex flex-1 flex-col gap-3">
          <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-2 text-xs">
            <span className="text-slate-400">Room ID (from URL fragment)</span>
            <code className="font-mono text-emerald-300">{roomId}</code>
          </div>

          <div className="relative flex min-h-[420px] flex-1 items-center justify-center rounded-xl border border-slate-800 bg-slate-900">
            <video
              aria-label="Shared host tab stream"
              autoPlay
              playsInline
              className="max-h-[75vh] w-full rounded-xl object-contain"
            >
              <track kind="captions" />
            </video>
            {connectionStatus !== "connected" && (
              <p className="pointer-events-none absolute text-sm text-slate-400">
                Waiting for host approval and WebRTC video stream...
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
