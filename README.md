# tab-swarm

Zero-trust, real-time mob-programming tab sharing for Chrome (Manifest V3) powered by WebRTC P2P (`SRTP` + `DTLS`) and a stateless Fastify + Socket.io signaling server.

## Key Security & Architecture Highlights

- **Single-Tab Scoped Sharing (No `<all_urls>`):** Captures and controls only the explicitly shared `tabId` using `activeTab`, `tabCapture`, `offscreen`, and `debugger`. Host WebRTC runs inside an isolated MV3 Offscreen Document so web page contexts stay untouched.
- **Strict Input Allowlisting & Origin Lock:** Guest mouse/keyboard events over `RTCDataChannel` are validated with `@tab-swarm/shared` Zod schemas using an explicit allowlist (blocking `Meta`/`Ctrl`/`Alt` shortcuts, Host clipboard Paste exfiltration, CDP `commands`, and context-menu clicks). Cross-origin navigation immediately drops input, mutes video tracks, and detaches `chrome.debugger`.
- **Zero-Persistence Signaling & Redacted Audit Logs:** Screen frames, source code, and keystrokes never touch or persist on the server. Structured JSON audit logs (`timestamp`, `actorEmail`, `roomId`, `eventType`) strictly exclude tokens, keystrokes, and SDP/ICE secrets.
- **OIDC PKCE & Fail-Closed Allowlist:** Enforces OIDC Authorization Code + PKCE (`S256`), strict JWT claim checks (`iss`, `aud`, `exp`, `email_verified`, `hd`), fail-closed allowlist authorization, and host join-approval. Tokens live only in `chrome.storage.session` or in-memory state — never `localStorage`.

See [`spec/ARCHITECTURE.md`](./spec/ARCHITECTURE.md), [`spec/REQUIREMENTS.md`](./spec/REQUIREMENTS.md), and [`spec/ACCEPTANCE.md`](./spec/ACCEPTANCE.md) for the complete specification.

## Repository Structure

```text
tab-swarm/
├── apps/
│   ├── signaling-server/   # Fastify + Socket.io signaling, OIDC JWT/Allowlist RBAC, TURN issuer
│   ├── extension/          # Chrome Extension (MV3, Offscreen WebRTC mesh, viewer.html)
│   └── admin-web/          # Admin dashboard (in-memory OIDC PKCE, allowlist & #room URLs)
├── packages/
│   └── shared/             # Shared TypeScript types & Zod schemas (signaling, allowlisted input, audit)
├── spec/
│   ├── ARCHITECTURE.md     # System architecture & Zero-Trust security design specification
│   ├── REQUIREMENTS.md     # Functional & security requirements (R-1..R-12)
│   └── ACCEPTANCE.md       # Acceptance criteria & verification matrix (A-1..A-9)
├── tools/
│   ├── security_check.mjs  # Offline static security, secret, manifest & CI policy gate
│   ├── seed_issues.py      # Issue backlog seeder for GitHub Issues
│   └── new_project.sh      # Project bootstrap helper
├── .github/                # SHA-pinned CI (Audit/Gitleaks), CodeQL, Dependabot, CODEOWNERS, templates
├── .agents/                # Autonomous /swarm playbook & UX sweep configuration
├── AGENTS.md               # Engineering & security rules for contributors and agents
├── CONTRIBUTING.md         # Open-source contribution & verification guide
├── SECURITY.md             # Private vulnerability reporting policy
├── lefthook.yml            # Pre-commit security, lint & typecheck hooks
└── Makefile                # Standard verification & dev entrypoints (verify, verify-fast, run)
```

## Getting Started

### Prerequisites

- **Node.js** `>= 24.0.0` (v26 LTS recommended)
- **pnpm** `>= 10.0.0`

### Commands

```bash
pnpm install       # Install workspace dependencies & Lefthook pre-commit hooks
make verify        # Full offline check: lint, typecheck, unit tests, build, security:check
make verify-fast   # Fast check: security:check, lint, typecheck, unit tests
make run           # Start local signaling server on http://localhost:8080
```

## Contributing & Security

- Contributions are welcome! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a pull request.
- To report a security vulnerability privately, see [`SECURITY.md`](./SECURITY.md).

## License

Apache License 2.0 — see [`LICENSE`](./LICENSE).
