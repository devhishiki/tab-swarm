# tab-swarm

Build what `spec/REQUIREMENTS.md` describes. `spec/ACCEPTANCE.md` says when it is done.
Full architecture and security context is in `spec/ARCHITECTURE.md`.

## Commands

- `make verify`: the full check (Biome lint/format check, TypeScript typecheck, unit & integration tests, and workspace build). A change is done when it passes. It must pass without network access or credentials.
- `make verify-fast`: the quick check that runs inside the merge lock (Biome lint check + TypeScript typecheck + fast unit tests). Keep it under a minute.
- `make run`: start the local signaling server (`http://localhost:8080`) for local testing and UX sweeps.

## Workspace layout

`pnpm` workspace monorepo (`pnpm-workspace.yaml`):

- `packages/shared`: Shared TypeScript types and Zod schemas (signaling events, DOM input payloads, room state, audit metadata).
- `apps/signaling-server`: Fastify + Socket.io signaling server (Node.js 26 LTS / TypeScript, JWT verification middleware).
- `apps/extension`: Chrome Extension (Manifest V3, React, Vite, CRXJS, Tailwind CSS, Zustand, WebRTC P2P).
- `apps/admin-web`: Admin dashboard & extension distribution frontend (React, Vite, Tailwind CSS).

## Rules

- The work is the open GitHub issues. Each issue names its dependencies in a `Blocked by:` line. Commit with `Fixes #N`.
- TypeScript `strict: true` is mandatory across all packages. Use `Biome` for linting and formatting (`pnpm lint`, `pnpm format`).
- Never show users made-up data as if it were real: when a service fails or leaves a field out, show an error or an empty state, not a default, a fallback or an invented value.
- Tests make no network calls and need no credentials: inject fakes for external services (session/allowlist store, JWT verifier, WebRTC peer connections, Chrome APIs). Production code never detects tests or mocks.
- Never log sensitive payloads (keystrokes, DOM contents, SDP/ICE secrets, raw tokens, `Authorization` headers) in audit, application, or framework error logs; log only structured metadata (user, timestamp, roomId, action).
- Enforce fail-closed security defaults: strict input allowlisting on `chrome.debugger` (no `Meta`/`Ctrl`/`Alt` shortcuts, no Paste, no CDP `commands`), fail-closed allowlist & JWT `iss`/`aud`/`exp`/`email_verified` checks, and tokens stored only in `chrome.storage.session` (extension) or memory (admin-web) — never `localStorage`.
- Keep files small and one feature per module, registered in one place, so parallel workers rarely edit the same file.
- Do not commit `.env`, `.env.*`, `.pnpm-store`, service account/private keys, or `.DS_Store`.
