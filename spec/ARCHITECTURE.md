# `tab-swarm` System & Security Specification

This specification defines the architecture and security requirements for **tab-swarm**, a mob-programming tab-synchronization Chrome Extension. Access is intended for private/VPN-restricted environments, combining network perimeter controls with Zero Trust application-layer security.

## 1. System Architecture

| Component            | Technology                                          | Role & Responsibilities                                                                                                        |
| :------------------- | :-------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| **Client**           | Chrome Extension (Manifest V3) + React / TypeScript | Tab video capture (`tabCapture` + `offscreen`), allowlisted input emulation (`chrome.debugger`), and WebRTC P2P communication. |
| **Signaling Server** | Node.js + Fastify + Socket.io / TypeScript          | Exchange of peer connection metadata (SDP/ICE), room/approval lifecycle, and ephemeral TURN credential issuance.               |
| **Admin Frontend**   | React + Vite + Tailwind CSS                         | OIDC PKCE sign-in, extension distribution guide, fragment-based session URL issuance, and allowlist management dashboard.      |
| **Database / Store** | Injectable Repository Interface                     | Fail-closed session metadata and allowlist (authorized users) management.                                                      |
| **Relay Server**     | STUN/TURN (e.g., Coturn)                            | Ephemeral HMAC-authenticated STUN/TURN fallback when direct P2P cannot be established under strict NAT/Firewall rules.         |

## 2. Security Principles (Zero Trust & Defense in Depth)

- **Strict OIDC JWT Verification:** Enforce token-based authentication (JWT) verifying signature, `iss` (issuer), `aud` (expected OAuth client ID), `exp`/`nbf` (lifetime), `email_verified: true`, and configured `hd` (hosted domain) claims. Pin a single expected signing algorithm per server configuration mode (`RS256` via JWKS in production, or explicit `HS256` with a >=256-bit secret in local/dev mode — never switching algorithms dynamically based on untrusted token headers).
- **Fail-Closed Authorization & Instant Revocation:** Only bootstrap administrators listed in `ADMIN_EMAILS` (or holding verified admin claims) may manage `/api/allowlist` and access rooms before the allowlist is populated. All non-admin users are denied (`403`) from creating/joining rooms or establishing signaling sessions until explicitly added to the allowlist (even after an in-memory store restart). Removing a user from `/api/allowlist` or reaching token expiration (`exp`) immediately disconnects their active Socket.io connections and evicts them from active rooms.
- **Least-Privilege Access & Zero Static Secrets:** Separate session metadata and user allowlist management behind an injectable repository interface, never store static TURN or OAuth secrets in client bundles, and exclude sensitive payloads from all application and framework error logs.

## 3. Application Component Specifications

### 3.1 Chrome Extension (Manifest V3)

- **Content Security Policy (CSP) & Build-Time Deterministic Origin:** Comply with Manifest V3's strict CSP in production builds (`dist/manifest.json`), prohibiting inline scripts and remote code. Inject the extension's public `"key"` into `manifest.json` at build time via `VITE_EXTENSION_PUBLIC_KEY` (avoiding exposing internal production Extension IDs in the public repository while allowing a deterministic local dev key) so the signaling server enforces exact `Origin` matching (`chrome-extension://<exact-id>`), never prefix wildcards (`startsWith("chrome-extension://")`).
- **Least Privilege Permissions & Offscreen Host Runtime:** Restrict `permissions` strictly to `activeTab`, `tabCapture`, `offscreen`, `identity`, and `debugger` (never `<all_urls>` or unused `scripting`). Because Manifest V3 Service Workers lack WebRTC/DOM media APIs and extension popups close on blur, the Host runs `chrome.tabCapture` media ingestion and its 1-to-N `RTCPeerConnection` mesh inside an **Offscreen Document** (`offscreen.html`), keeping WebRTC isolated from untrusted web page content scripts.
- **Pinned Tab, Strict Input Allowlist & Guardrails:**
  - **Pinned Target:** Scope `tabCapture` and `chrome.debugger` strictly to the single `tabId` and initial `Origin` captured when sharing starts (never dynamically querying `active: true`).
  - **Strict Input Allowlist (Anti-Clipboard Exfiltration):** Validate all `RTCDataChannel` payloads via `@tab-swarm/shared` Zod schemas using an explicit allowlist: permit only printable characters and safe navigation/editing keys (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`, `Backspace`, `Delete`, `Enter`, `Tab`, `Escape`, `Space`, with optional `Shift` modifier only). Reject all `Meta`/`Ctrl`/`Alt` shortcuts (preventing Host clipboard paste via `Cmd/Ctrl+V`, `Shift+Insert`, DevTools, tab close, or file open), forbid CDP `commands` arrays and raw `nativeVirtualKeyCode` fields, and permit only primary (`left`) mouse button actions and scroll wheel events (blocking `right` context-menu and `middle` paste clicks).
  - **Fail-Closed Origin Lock:** Monitor top-level navigation via `chrome.debugger.onEvent` (`Page.frameNavigated`) and `chrome.tabs.onUpdated`. If the shared tab navigates to a different `Origin` (or its URL becomes inaccessible), immediately lock/drop incoming input, **mute all outgoing WebRTC video tracks (`track.enabled = false`)**, and detach `chrome.debugger` from `tabId`.
  - **Flood-Resistant Panic Lock:** Provide both a Popup Panic/Control Lock toggle and a browser-level global keyboard shortcut via `manifest.json` `commands` (e.g., `Ctrl+Shift+X` / `Command+Shift+X`). Treat `chrome.debugger.onDetach` (e.g., clicking Cancel on Chrome's debugging banner) as an immediate Panic Lock/session stop without auto-reattaching. Enforce pre-parse byte limits (max 4 KB per DataChannel message) and per-peer input rate limits on the Host before dispatching CDP events.
- **OIDC PKCE, Session Storage & Guest Viewer:** Authenticate via `chrome.identity.launchWebAuthFlow` using **Authorization Code Flow with PKCE (`S256`)**, `state`, and `nonce` validation. Store tokens strictly in `chrome.storage.session` with default `TRUSTED_CONTEXTS` access level (never `localStorage` or `TRUSTED_AND_UNTRUSTED_CONTEXTS`). Guests view and send normalized input from a dedicated extension tab (`viewer.html`).

### 3.2 Signaling Server

- **Stateless Design, Host-Star Relay & Host Approval:** Manage in-memory session mappings (`Room ID <-> Socket IDs`) and an injectable `Repository` interface using cryptographically random 128-bit+ `roomId`s (UUID v4), configurable participant caps, and mandatory host join-approval (`create-room`, `join-request`, `approve-guest`, `reject-guest`, `guest-joined`, `kick-guest`, `room-closed`). Stamp sender identity (`fromPeerId`) server-side and permit `offer`/`answer`/`ice-candidate` relay strictly between the Room's Host and approved Guests within the same room (blocking cross-room and guest-to-guest signaling). Source code, screen video frames, and input payloads never touch or persist on the server.
- **REST, WebSocket Hardening & Abuse Protection:** Expose `/healthz`, `/api/rooms`, and `/api/allowlist` over Fastify HTTP, plus Socket.io signaling with bounded `maxHttpBufferSize` (64 KB), strict exact `Origin` allowlisting (`chrome-extension://<exact-id>` and Admin Web origin), and per-user/per-socket rate limits.
- **Ephemeral TURN Credentials & Relay Hardening:** Issue short-lived HMAC-SHA1 TURN credentials (Coturn REST API `use-auth-secret`) dynamically to authenticated room participants rather than embedding static TURN credentials in extension builds. Production Coturn deployments must enforce `no-loopback-peers`, `no-multicast-peers`, and `denied-peer-ip` for loopback, link-local/cloud metadata (`169.254.0.0/16`), and restricted internal subnets.

### 3.3 WebRTC (P2P) Encryption

- **Mandatory Encryption (SRTP / DTLS):** Audio/video streams are encrypted with SRTP and `RTCDataChannel` DOM input events are encrypted with DTLS, authenticated via SDP fingerprints exchanged over TLS (`wss://` / `https://` in non-localhost environments).

### 3.4 Admin Frontend (`apps/admin-web`)

- **OIDC PKCE & In-Memory Token Storage:** Sign in against the configured OIDC provider using **Authorization Code Flow + PKCE (`S256`)** with `state`/`nonce` validation, holding the Admin JWT strictly in memory (Zustand store — never `localStorage` or `sessionStorage`).
- **Leak-Safe Session URLs:** Encode room/session identifiers in URL fragments (`#room=<roomId>`) rather than query parameters so identifiers are never transmitted in HTTP `Referer` headers or recorded in proxy/server access logs.

## 4. Auditing & Monitoring

- **Redacted Application & Framework Logs:** Emit structured JSON audit metadata (`timestamp`, `actorEmail`, `roomId`, `eventType`) for room lifecycle and authorization rejections. Configure Fastify/Pino redaction (`req.headers.authorization`, `req.headers.cookie`, and validation error input payloads) so raw JWTs, keystrokes, DOM contents, and SDP/ICE secrets are never written to stdout or error logs.

## 5. Development Environment & Tech Stack

This project uses the following modern toolchain to ensure strong type safety, developer experience, and runtime performance.

### 5.1 Language, Package Management & Repository Layout

- **TypeScript (v7.x):** Required across the extension, signaling server, and shared type definitions. `strict: true` is mandatory.
- **pnpm:** Monorepo (`pnpm workspace`) with committed lockfile and restricted lifecycle build scripts for supply-chain safety.
- **Directory Layout:**
  - `apps/signaling-server` — Fastify + Socket.io signaling server & JWT/Allowlist middleware
  - `apps/extension` — Chrome Extension (Manifest V3, `popup.html`, `offscreen.html`, `viewer.html`)
  - `apps/admin-web` — Admin dashboard (OIDC PKCE, allowlist & fragment session URLs)
  - `packages/shared` — Shared TypeScript contracts & Zod schemas
  - `spec/` — Authoritative specification suite (`ARCHITECTURE.md`, `REQUIREMENTS.md`, `ACCEPTANCE.md`)
  - `tools/` — Offline static security gate (`security_check.mjs`) and repository automation scripts
  - `.github/` — SHA-pinned CI workflows, CodeQL SAST, Dependabot, `CODEOWNERS`, and OSS templates
  - `.agents/` — `/swarm` autonomous workflow scripts and UX sweep configuration

### 5.2 Extension & Frontend Tooling

- **React + Vite:** Fast builds for the Chrome Extension UI (`popup.html`, `viewer.html`, `offscreen.html`) and Admin Web dashboard.
- **CRXJS Vite Plugin:** Manifest V3 extension bundling (security acceptance checks always inspect production `dist/manifest.json` output).
- **Tailwind CSS:** Utility-first styling for rapid UI development.
- **Zustand:** Lightweight in-memory state management.

### 5.3 Backend (Signaling Server)

- **Node.js (v26 LTS):** Runtime environment (`>=24.0.0` supported).
- **Fastify + Socket.io:** Lightweight, high-performance Fastify HTTP server combined with Socket.io for real-time WebSocket signaling.
- **Zod:** Runtime payload validation (bounded string lengths, signaling events, allowlisted DOM input events) integrated with TypeScript type inference.

### 5.4 Code Quality, Pre-Commit & Offline Security Gate

- **Biome (v2.x):** Fast Rust-based linter and formatter replacing ESLint and Prettier.
- **Vitest (v5.x):** Fast unit and integration testing across workspace packages.
- **Offline Security & Secret Check (`tools/security_check.mjs`):** Zero-dependency static gate executed in both `Lefthook` (`pre-commit`) and `make verify` / `make verify-fast` to block private keys/secrets, `localStorage`/`sessionStorage`, `<all_urls>`, `TRUSTED_AND_UNTRUSTED_CONTEXTS`, wildcard `chrome-extension://` checks, `eval`, and MV3 manifest/CSP violations.
- **Lefthook (`lefthook.yml`):** Pre-commit Git hooks enforcing staged `security_check.mjs --staged`, Biome lint/format check, and TypeScript typecheck before commits.

### 5.5 Hardened CI, SAST & Automated SHA Maintenance (`.github/`)

- **GitHub Actions CI (`ci.yml`):** Least-privilege (`permissions: contents: read`) workflow with every action pinned to a full 40-char commit SHA, running `pnpm install --frozen-lockfile`, `make verify`, `pnpm audit --audit-level=high`, `gitleaks` git history secret scanning, and PR `dependency-review-action`.
- **CodeQL SAST (`codeql.yml`):** Automated GitHub CodeQL static analysis for JavaScript/TypeScript on pushes, pull requests, and weekly schedules.
- **Dependabot SHA & Dependency Rotation (`dependabot.yml`):** Automated weekly grouped pull requests rotating SHA-pinned `github-actions` commit hashes (updating both the 40-char SHA and `# vX` comment in place) and `npm`/`pnpm` dependencies, protected by a 7-day `cooldown` window to mitigate freshly published supply-chain compromises.
