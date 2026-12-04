import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface ExtensionGuideProps {
  store: AdminStore;
}

export function ExtensionGuide({ store }: ExtensionGuideProps) {
  const extensionId = useAdminStore((s) => s.config.extensionId, store);
  const extensionWebstoreUrl = useAdminStore(
    (s) => s.config.extensionWebstoreUrl,
    store,
  );

  return (
    <section
      aria-labelledby="extension-guide-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2
            id="extension-guide-heading"
            className="text-lg font-semibold text-white"
          >
            Chrome Extension Distribution Guide
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            Distribute the Manifest V3 extension internally via Chrome
            Enterprise policy or unpacked build verification.
          </p>
        </div>

        {extensionWebstoreUrl ? (
          <a
            href={extensionWebstoreUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-medium text-indigo-300 ring-1 ring-slate-700 transition hover:bg-slate-700"
          >
            Open Extension Package
          </a>
        ) : null}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <h3 className="text-sm font-medium text-slate-100">
            1. Install Extension Bundle
          </h3>
          <ol className="mt-2 list-inside list-decimal space-y-1.5 text-xs text-slate-300">
            <li>
              Obtain the signed CRX / Enterprise store package or build{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">
                apps/extension/dist
              </code>
              .
            </li>
            <li>
              In Chrome, open{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">
                chrome://extensions
              </code>{" "}
              (or push via{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">
                ExtensionInstallForcelist
              </code>
              ).
            </li>
            <li>
              Configured Extension ID:{" "}
              <span className="font-mono text-slate-200">
                {extensionId || "Not configured (VITE_EXTENSION_ID)"}
              </span>
            </li>
          </ol>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <h3 className="text-sm font-medium text-slate-100">
            2. Security &amp; Panic Controls
          </h3>
          <ul className="mt-2 list-inside list-disc space-y-1.5 text-xs text-slate-300">
            <li>
              Minimal MV3 permissions:{" "}
              <span className="font-mono text-slate-200">
                activeTab, tabCapture, offscreen, identity, debugger
              </span>
              .
            </li>
            <li>
              Global Panic Lock shortcut:{" "}
              <span className="font-mono text-slate-200">
                Ctrl+Shift+X / Command+Shift+X
              </span>
              .
            </li>
            <li>
              Cross-origin navigation on the shared tab automatically mutes
              video and detaches the debugger.
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}
