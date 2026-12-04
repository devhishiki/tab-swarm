import { useEffect, useState } from "react";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from "../shared/messages.js";

export function OffscreenApp() {
  const [status, setStatus] = useState<"idle" | "capturing" | "locked">("idle");

  useEffect(() => {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime?.onMessage) {
      return;
    }

    const listener = (
      message: ExtensionRuntimeMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: ExtensionRuntimeResponse) => void,
    ): boolean | undefined => {
      if (message?.type === "panic-lock") {
        setStatus("locked");
        sendResponse({
          ok: true,
          state: {
            panicLocked: true,
            lastPanicSource: message.source,
            offscreenStatus: "locked",
            roomId: null,
            connectedPeers: 0,
          },
        });
        return false;
      }

      if (message?.type === "reset-panic-lock") {
        setStatus("idle");
        sendResponse({
          ok: true,
          state: {
            panicLocked: false,
            lastPanicSource: null,
            offscreenStatus: "idle",
            roomId: null,
            connectedPeers: 0,
          },
        });
        return false;
      }

      return false;
    };

    runtime.onMessage.addListener(listener);
    return () => {
      runtime.onMessage.removeListener(listener);
    };
  }, []);

  return (
    <main className="p-4 font-sans text-sm text-slate-200">
      <h1>tab-swarm Offscreen Host</h1>
      <p data-testid="offscreen-status">Status: {status}</p>
    </main>
  );
}
