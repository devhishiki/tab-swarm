# Contributing to `tab-swarm`

Thank you for your interest in contributing to `tab-swarm`! Because `tab-swarm` handles browser tab sharing and `chrome.debugger` input dispatch, security and testability are first-class requirements on every change.

## Development Setup

1. Install **Node.js `>= 24.0.0`** and **pnpm `>= 10.0.0`**.
2. Install dependencies (this also installs `Lefthook` pre-commit hooks):

   ```bash
   pnpm install
   ```
3. Run the full offline verification suite:

   ```bash
   make verify
   ```

## Security & Engineering Rules

Every pull request must uphold the invariants in [`spec/ARCHITECTURE.md`](./spec/ARCHITECTURE.md) and [`spec/REQUIREMENTS.md`](./spec/REQUIREMENTS.md):

1. **Offline, Credential-Free Tests:** `make verify` must pass with zero network access and zero live credentials. Inject fakes/adapters for external boundaries (JWT verifier, allowlist/room repository, WebRTC `RTCPeerConnection`, Chrome extension APIs). Never add test-detection branches in production `src/` code.
2. **Strict TypeScript & Biome:** `strict: true` is mandatory across all packages. Format and lint with `pnpm format` and `pnpm lint`.
3. **Never Weaken Security Guardrails (`pnpm security:check`):**
   - Never request `<all_urls>`, `scripting`, or broad `host_permissions` in `manifest.json`.
   - Never store tokens in `localStorage` or `sessionStorage` (`chrome.storage.session` with `TRUSTED_CONTEXTS` in the extension; in-memory Zustand store in `admin-web`).
   - Never weaken the `chrome.debugger` input allowlist (no `Meta`/`Ctrl`/`Alt` shortcuts, no Paste, no CDP `commands`).
   - Never log keystrokes, DOM contents, raw JWTs, `Authorization` headers, or SDP/ICE payloads.
   - Pin any GitHub Action in `.github/workflows/` to a full 40-char commit SHA and never use `pull_request_target`.
4. **No Fake/Placeholder UI Data:** When a backend call fails or returns empty data, render an explicit error or empty state — never invented fallback data.

## Pull Request Process

1. Open an issue (or pick an unassigned open issue) using the repository templates.
2. Create a feature branch from `main` and keep changes focused (one feature or fix per PR, with unit/integration tests).
3. Ensure `make verify` passes locally before pushing.
4. Changes touching security-critical paths (`.github/`, `tools/`, `spec/`, `**/manifest.json`, root configs) automatically request review from Code Owners (`.github/CODEOWNERS`).
