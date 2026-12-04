import { useEffect, useState } from "react";
import { buildFragmentSessionUrl } from "../lib/sessionUrl.js";
import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface SessionUrlPanelProps {
  store: AdminStore;
}

export function SessionUrlPanel({ store }: SessionUrlPanelProps) {
  const configuredExtensionId = useAdminStore(
    (s) => s.config.extensionId,
    store,
  );
  const selectedRoomId = useAdminStore((s) => s.selectedRoomId, store);
  const setSelectedRoomId = useAdminStore((s) => s.setSelectedRoomId, store);

  const [extensionId, setExtensionId] = useState(configuredExtensionId);
  const [viewerBaseUrl, setViewerBaseUrl] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setExtensionId((prev) => prev || configuredExtensionId);
  }, [configuredExtensionId]);

  const result = selectedRoomId.trim()
    ? buildFragmentSessionUrl({
        roomId: selectedRoomId,
        extensionId,
        viewerBaseUrl,
      })
    : null;

  async function handleCopy(url: string): Promise<void> {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        setCopied(false);
      }
    }
  }

  return (
    <section
      aria-labelledby="session-url-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-6"
    >
      <h2 id="session-url-heading" className="text-lg font-semibold text-white">
        Fragment Session URL Generator
      </h2>
      <p className="mt-1 text-sm text-slate-300">
        Issues leak-safe guest links using URL fragments (
        <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">
          #room=&lt;roomId&gt;
        </code>
        ) so room IDs never appear in HTTP Referer headers or server access
        logs.
      </p>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <label
            htmlFor="session-room-id"
            className="block text-xs font-medium text-slate-300"
          >
            Room ID (UUID v4)
          </label>
          <input
            id="session-room-id"
            type="text"
            value={selectedRoomId}
            onChange={(e) => {
              setCopied(false);
              setSelectedRoomId(e.target.value);
            }}
            placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="session-extension-id"
            className="block text-xs font-medium text-slate-300"
          >
            Extension ID (32-char a-p)
          </label>
          <input
            id="session-extension-id"
            type="text"
            value={extensionId}
            onChange={(e) => {
              setCopied(false);
              setExtensionId(e.target.value);
            }}
            placeholder="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="mt-3">
        <label
          htmlFor="session-viewer-base-url"
          className="block text-xs font-medium text-slate-300"
        >
          Optional Custom Viewer Base URL (overrides Extension ID)
        </label>
        <input
          id="session-viewer-base-url"
          type="text"
          value={viewerBaseUrl}
          onChange={(e) => {
            setCopied(false);
            setViewerBaseUrl(e.target.value);
          }}
          placeholder="https://viewer.internal.example/viewer.html"
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
        />
      </div>

      {result && !result.ok && (
        <p role="alert" className="mt-3 text-sm text-rose-300">
          {result.error}
        </p>
      )}

      {result?.ok && (
        <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-emerald-300">
              Generated Fragment Session URL
            </span>
            <button
              type="button"
              onClick={() => {
                void handleCopy(result.url);
              }}
              className="rounded border border-emerald-500/40 bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/30"
            >
              {copied ? "Copied" : "Copy URL"}
            </button>
          </div>
          <output
            aria-label="Generated session URL"
            className="mt-2 block break-all font-mono text-xs text-slate-100"
          >
            {result.url}
          </output>
        </div>
      )}
    </section>
  );
}
