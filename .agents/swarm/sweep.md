# UX sweep configuration

`ux_sweep.py` reads this file. "How to test" and "Journeys" are required.

## How to test

- Run `make verify` to confirm all workspace checks pass offline without network access or credentials.
- Start the signaling server with `make run` (listens on `http://localhost:8080`) and check `GET /healthz`, REST auth/RBAC, and Socket.io handshake behavior with `curl` or a temporary script under `/tmp`.
- For `apps/admin-web` and `apps/extension` UI, run `pnpm --filter @tab-swarm/admin-web preview` (or `dev`) and verify with Playwright at desktop (`1280x800`) and phone (`390x844`) viewports, judging layout from screenshots.
- Keep throwaway scripts under `/tmp` and clean up processes after testing.

## Journeys

- Signaling health, JWT claims & fail-closed allowlist: `GET /healthz` returns 200; unauthenticated, wrong `iss`/`aud`/`hd`, unauthorized `Origin`, or non-allowlisted users outside `ADMIN_EMAILS` are rejected with `401`/`403`: R-3, R-4, A-3, A-4
- Signaling host-approval, host-star relay & redacted logs: create room, require host approval before guest join, relay offer/answer/ice-candidate only between Host and approved Guests of the same room, and verify stdout/error logs contain no `Authorization` headers, raw tokens, keystrokes, or SDP/ICE strings: R-1, R-2, R-5, R-6, A-2, A-5
- Admin web UI & leak-safe auth/URLs: open admin dashboard, verify in-memory OIDC PKCE auth state (nothing stored in `localStorage`/`sessionStorage`), fragment-based session URLs (`#room=<roomId>`), allowlist views, and explicit error/empty states when signaling server is unreachable: R-11, A-8
- Extension production MV3 bundle & guardrails check: build extension and verify `dist/manifest.json` contains only `activeTab`, `tabCapture`, `offscreen`, `identity`, `debugger` permissions (no `<all_urls>` or `scripting`), declares Panic Lock `commands`, enforces strict CSP, and bundles `popup.html`, `offscreen.html`, and `viewer.html`: R-7, R-8, R-9, R-10, A-6, A-7
