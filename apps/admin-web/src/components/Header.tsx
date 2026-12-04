import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface HeaderProps {
  store: AdminStore;
}

export function Header({ store }: HeaderProps) {
  const authStatus = useAdminStore((s) => s.authStatus, store);
  const user = useAdminStore((s) => s.user, store);
  const signalingApiUrl = useAdminStore((s) => s.config.signalingApiUrl, store);
  const signOut = useAdminStore((s) => s.signOut, store);

  return (
    <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold tracking-tight text-white">
              tab-swarm Admin
            </h1>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
              In-Memory Session
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Signaling API:{" "}
            <span className="font-mono text-slate-300">
              {signalingApiUrl || "(same-origin /api)"}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-3">
          {authStatus === "authenticated" && user ? (
            <>
              <div className="text-right">
                <p className="text-sm font-medium text-slate-100">
                  {user.email}
                </p>
                <p className="text-xs text-slate-400">
                  {user.role ? `Role: ${user.role}` : "Verified OIDC Admin"}
                  {user.hd ? ` · ${user.hd}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => signOut()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
              >
                Sign out
              </button>
            </>
          ) : (
            <span className="text-xs text-slate-400">Not signed in</span>
          )}
        </div>
      </div>
    </header>
  );
}
