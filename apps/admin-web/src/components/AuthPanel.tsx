import { getMissingOidcConfigFields } from "../config.js";
import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface AuthPanelProps {
  store: AdminStore;
}

export function AuthPanel({ store }: AuthPanelProps) {
  const oidc = useAdminStore((s) => s.config.oidc, store);
  const authStatus = useAdminStore((s) => s.authStatus, store);
  const authError = useAdminStore((s) => s.authError, store);
  const beginLogin = useAdminStore((s) => s.beginLogin, store);
  const signOut = useAdminStore((s) => s.signOut, store);

  const missingFields = getMissingOidcConfigFields(oidc);
  const isConfigured = missingFields.length === 0;

  return (
    <section
      aria-labelledby="auth-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-6"
    >
      <h2 id="auth-heading" className="text-lg font-semibold text-white">
        Admin Authentication (OIDC PKCE S256)
      </h2>
      <p className="mt-1 text-sm text-slate-300">
        Sign in with Authorization Code Flow + PKCE (S256), state, and nonce
        validation. Admin JWTs are held strictly in memory and never persisted
        to browser storage.
      </p>

      {!isConfigured && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200"
        >
          <p className="font-medium">OIDC provider is not configured.</p>
          <p className="mt-1 text-xs text-amber-300">
            Missing environment variables:{" "}
            <span className="font-mono">{missingFields.join(", ")}</span>
          </p>
        </div>
      )}

      {authError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          {authError}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!isConfigured || authStatus === "signing-in"}
          onClick={() => {
            void beginLogin();
          }}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {authStatus === "signing-in"
            ? "Waiting for OIDC sign-in..."
            : "Sign in with OIDC (PKCE)"}
        </button>

        {authStatus === "signing-in" && (
          <button
            type="button"
            onClick={() => signOut()}
            className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:bg-slate-800"
          >
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
