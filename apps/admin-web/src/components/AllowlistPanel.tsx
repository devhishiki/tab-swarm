import { MAX_EMAIL_LENGTH } from "@tab-swarm/shared";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { type AdminStore, useAdminStore } from "../store/adminStore.js";

interface AllowlistPanelProps {
  store: AdminStore;
}

const EmailInputSchema = z.email().max(MAX_EMAIL_LENGTH);

export function AllowlistPanel({ store }: AllowlistPanelProps) {
  const allowlist = useAdminStore((s) => s.allowlist, store);
  const allowlistStatus = useAdminStore((s) => s.allowlistStatus, store);
  const allowlistError = useAdminStore((s) => s.allowlistError, store);
  const allowlistActionError = useAdminStore(
    (s) => s.allowlistActionError,
    store,
  );
  const mutatingEmail = useAdminStore((s) => s.mutatingEmail, store);
  const refreshAllowlist = useAdminStore((s) => s.refreshAllowlist, store);
  const addAllowlistEmail = useAdminStore((s) => s.addAllowlistEmail, store);
  const removeAllowlistEmail = useAdminStore(
    (s) => s.removeAllowlistEmail,
    store,
  );

  const [emailInput, setEmailInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    const trimmed = emailInput.trim();
    const check = EmailInputSchema.safeParse(trimmed);
    if (!check.success) {
      setValidationError("Enter a valid email address.");
      return;
    }
    setValidationError(null);
    const added = await addAllowlistEmail(check.data);
    if (added) {
      setEmailInput("");
    }
  }

  return (
    <section
      aria-labelledby="allowlist-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="allowlist-heading"
            className="text-lg font-semibold text-white"
          >
            Fail-Closed Allowlist
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            Users outside ADMIN_EMAILS are denied (403) until added here.
            Removing a user immediately disconnects active sockets and evicts
            them from rooms.
          </p>
        </div>

        <button
          type="button"
          disabled={allowlistStatus === "loading"}
          onClick={() => {
            void refreshAllowlist();
          }}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
        >
          {allowlistStatus === "loading"
            ? "Refreshing..."
            : "Refresh Allowlist"}
        </button>
      </div>

      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        noValidate
        className="mt-4 flex flex-wrap gap-3"
      >
        <div className="min-w-64 flex-1">
          <label htmlFor="allowlist-email-input" className="sr-only">
            Authorized user email
          </label>
          <input
            id="allowlist-email-input"
            type="email"
            value={emailInput}
            onChange={(e) => {
              setValidationError(null);
              setEmailInput(e.target.value);
            }}
            placeholder="engineer@example.com"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={mutatingEmail !== null}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Add User
        </button>
      </form>

      {validationError && (
        <p role="alert" className="mt-2 text-sm text-rose-300">
          {validationError}
        </p>
      )}

      {allowlistError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          {allowlistError}
        </div>
      )}

      {allowlistActionError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          {allowlistActionError}
        </div>
      )}

      {allowlistStatus === "loaded" && allowlist.length === 0 && (
        <div className="mt-4 rounded-lg border border-dashed border-slate-700 p-6 text-center text-sm text-slate-400">
          Allowlist is empty. Non-admin users are denied access (403) until
          explicitly added.
        </div>
      )}

      {allowlist.length > 0 && (
        <ul className="mt-4 divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950/40">
          {allowlist.map((entry) => {
            const isRemoving = mutatingEmail === entry.email;
            return (
              <li
                key={entry.email}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-slate-100">
                    {entry.email}
                  </p>
                  {entry.addedAt || entry.addedBy ? (
                    <p className="text-xs text-slate-400">
                      {entry.addedAt ? `Added: ${entry.addedAt}` : ""}
                      {entry.addedAt && entry.addedBy ? " · " : ""}
                      {entry.addedBy ? `By: ${entry.addedBy}` : ""}
                    </p>
                  ) : null}
                </div>

                <button
                  type="button"
                  disabled={isRemoving}
                  onClick={() => {
                    void removeAllowlistEmail(entry.email);
                  }}
                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                >
                  {isRemoving ? "Removing..." : "Remove"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
