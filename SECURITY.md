# Security Policy

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, please report vulnerabilities privately using **GitHub Private Vulnerability Reporting** on this repository (`Security` tab -> `Report a vulnerability`).

When reporting an issue, please include:

- Affected component (`apps/extension`, `apps/signaling-server`, `apps/admin-web`, or `packages/shared`)
- Reproduction steps or proof-of-concept (without targeting live third-party infrastructure)
- Potential security impact (e.g., Origin Lock bypass, input allowlist bypass, JWT/RBAC bypass, or sensitive data exposure)

## Security Architecture Summary

See [`spec/ARCHITECTURE.md`](./spec/ARCHITECTURE.md) and [`spec/REQUIREMENTS.md`](./spec/REQUIREMENTS.md) for full details on:

- Zero-persistence signaling and redacted structured audit logging
- Strict OIDC JWT claim verification (`iss`, `aud`, `exp`, `email_verified`, `hd`) and fail-closed user allowlisting
- Manifest V3 least-privilege permissions, Offscreen WebRTC isolation, strict input allowlisting on `chrome.debugger`, Fail-Closed Origin Lock, and Panic Lock guardrails
