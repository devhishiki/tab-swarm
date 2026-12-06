import { useEffect, useRef, useState } from "react";
import {
  OIDC_CALLBACK_MESSAGE_TYPE,
  type OidcCallbackPayload,
  parseOidcCallbackSearch,
} from "./auth/oidc.js";
import { AllowlistPanel } from "./components/AllowlistPanel.js";
import { AuthPanel } from "./components/AuthPanel.js";
import { ExtensionGuide } from "./components/ExtensionGuide.js";
import { Header } from "./components/Header.js";
import { RoomsPanel } from "./components/RoomsPanel.js";
import { SessionUrlPanel } from "./components/SessionUrlPanel.js";
import {
  type AdminStore,
  defaultAdminStore,
  useAdminStore,
} from "./store/adminStore.js";

export interface AppProps {
  store?: AdminStore;
}

function isOidcCallbackMessage(data: unknown): data is OidcCallbackPayload {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === OIDC_CALLBACK_MESSAGE_TYPE
  );
}

export function App({ store = defaultAdminStore }: AppProps) {
  const authStatus = useAdminStore((s) => s.authStatus, store);
  const refreshRooms = useAdminStore((s) => s.refreshRooms, store);
  const refreshAllowlist = useAdminStore((s) => s.refreshAllowlist, store);
  const completeLoginCallback = useAdminStore(
    (s) => s.completeLoginCallback,
    store,
  );
  const [isPopupRelay, setIsPopupRelay] = useState(false);
  const handledCallbackRef = useRef(false);
  const loadedForAuthRef = useRef(false);

  useEffect(() => {
    if (handledCallbackRef.current) {
      return;
    }
    const callback = parseOidcCallbackSearch(window.location.search);
    if (!callback.hasCallbackParams) {
      return;
    }
    handledCallbackRef.current = true;
    window.history.replaceState({}, document.title, window.location.pathname);

    if (window.opener && window.opener !== window) {
      setIsPopupRelay(true);
      const payload: OidcCallbackPayload = {
        type: OIDC_CALLBACK_MESSAGE_TYPE,
        ...(callback.code !== undefined ? { code: callback.code } : {}),
        ...(callback.state !== undefined ? { state: callback.state } : {}),
        ...(callback.error !== undefined ? { error: callback.error } : {}),
        ...(callback.errorDescription !== undefined
          ? { errorDescription: callback.errorDescription }
          : {}),
      };
      (window.opener as Window).postMessage(payload, window.location.origin);
      window.close();
      return;
    }

    void completeLoginCallback(callback);
  }, [completeLoginCallback]);

  useEffect(() => {
    function handleMessage(event: MessageEvent): void {
      if (event.origin !== window.location.origin) {
        return;
      }
      if (!isOidcCallbackMessage(event.data)) {
        return;
      }
      void completeLoginCallback(event.data);
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [completeLoginCallback]);

  useEffect(() => {
    if (authStatus === "authenticated") {
      if (!loadedForAuthRef.current) {
        loadedForAuthRef.current = true;
        void refreshRooms();
        void refreshAllowlist();
      }
    } else {
      loadedForAuthRef.current = false;
    }
  }, [authStatus, refreshRooms, refreshAllowlist]);

  if (isPopupRelay) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-200">
        <p className="text-sm">Completing OIDC sign-in...</p>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header store={store} />

      <main className="mx-auto max-w-6xl space-y-6 px-6 py-8">
        {authStatus !== "authenticated" ? (
          <AuthPanel store={store} />
        ) : (
          <>
            <RoomsPanel store={store} />
            <SessionUrlPanel store={store} />
            <AllowlistPanel store={store} />
          </>
        )}

        <ExtensionGuide store={store} />
      </main>
    </div>
  );
}
