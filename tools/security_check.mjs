#!/usr/bin/env node
/**
 * Offline static security & secret check for tab-swarm.
 * Runs in <1s with zero network access (compatible with pre-commit hooks, `make verify`, and CI).
 *
 * Usage:
 *   node tools/security_check.mjs           # Scan entire workspace
 *   node tools/security_check.mjs --staged  # Scan only git-staged files (pre-commit)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const CLI_ARGS = process.argv.slice(2);
const STAGED_ONLY = CLI_ARGS.includes("--staged");
const EXPLICIT_FILES = CLI_ARGS.filter((arg) => !arg.startsWith("--"));

const IGNORED_DIR_NAMES = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".git",
  ".agents",
]);

const IGNORED_PREFIXES = [
  "node_modules/",
  "dist/",
  "coverage/",
  ".git/",
  ".pnpm-store/",
  ".agents/",
];

const IGNORED_BASENAMES = new Set([".DS_Store"]);

const SELF_PATH = "tools/security_check.mjs";

const FORBIDDEN_FILE_PATTERNS = [
  { pattern: /(?:^|\/)\.env(?:\..+)?$/, allow: /(?:^|\/)\.env\.example$/, reason: "Environment secret file must not be tracked" },
  { pattern: /\.(?:pem|key|p12|pfx)$/i, reason: "Private key / certificate archive must not be tracked" },
  { pattern: /service[-_]?account.*\.json$/i, reason: "Service account key file must not be tracked" },
  { pattern: /(?:^|\/)\.pnpm-store\//, reason: ".pnpm-store directory must not be tracked" },
];

const SECRET_REGEXES = [
  { name: "Private Key Header", regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "GitHub Token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: "GitHub Fine-Grained PAT", regex: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/ },
  { name: "Google API Key", regex: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
  { name: "Google OAuth Client Secret", regex: /\bGOCSPX-[A-Za-z0-9\-_]{24,}\b/ },
  { name: "AWS Access Key ID", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "Slack Token", regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
];

const HARDCODED_JWT_REGEX = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;

const PROD_SOURCE_RULES = [
  {
    name: "Forbidden Web Storage (R-10 / R-11)",
    regex: /\b(?:localStorage|sessionStorage)\b/,
    hint: "Store tokens only in chrome.storage.session (extension) or in-memory Zustand state (admin-web).",
  },
  {
    name: "Broad <all_urls> Permission (R-7)",
    regex: /<all_urls>/,
    hint: "Never request <all_urls>; scope strictly to activeTab / tabCapture.",
  },
  {
    name: "Untrusted Session Storage Access (R-10)",
    regex: /TRUSTED_AND_UNTRUSTED_CONTEXTS/,
    hint: "Keep chrome.storage.session restricted to TRUSTED_CONTEXTS.",
  },
  {
    name: "Dynamic Code Execution (CSP / XSS)",
    regex: /\beval\s*\(|\bnew\s+Function\s*\(/,
    hint: "Never use eval() or new Function().",
  },
  {
    name: "Unescaped HTML Injection",
    regex: /\bdangerouslySetInnerHTML\b/,
    hint: "Avoid dangerouslySetInnerHTML in React UI.",
  },
  {
    name: "Wildcard chrome-extension:// Origin Check (R-3)",
    regex: /(?:startsWith|includes)\s*\(\s*["'`]chrome-extension:\/\//,
    hint: "Match exact configured chrome-extension://<exact-id> origins only.",
  },
  {
    name: "Insecure JWT alg:none (R-4)",
    regex: /alg\s*:\s*["'`]none["'`]/i,
    hint: "Never allow JWT alg 'none'; pin RS256 or explicit HS256.",
  },
];

const ALLOWED_MV3_PERMISSIONS = new Set([
  "activeTab",
  "tabCapture",
  "offscreen",
  "identity",
  "debugger",
]);

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".yml",
  ".yaml",
  ".md",
  ".html",
  ".css",
  ".sh",
  ".py",
]);

function getCandidateFiles() {
  if (EXPLICIT_FILES.length > 0) {
    return EXPLICIT_FILES.map((f) => path.relative(ROOT, path.resolve(ROOT, f)).replaceAll("\\", "/"));
  }
  try {
    const args = STAGED_ONLY
      ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR"]
      : ["ls-files", "--cached", "--others", "--exclude-standard"];
    const out = execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
    return out
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return walkDir(ROOT).map((abs) => path.relative(ROOT, abs).replaceAll("\\", "/"));
  }
}

function walkDir(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_BASENAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replaceAll("\\", "/");
    if (IGNORED_PREFIXES.some((p) => rel === p.slice(0, -1) || rel.startsWith(p))) {
      continue;
    }
    if (entry.isDirectory()) {
      if (IGNORED_DIR_NAMES.has(entry.name)) continue;
      results.push(...walkDir(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function isTestFile(relPath) {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath) ||
    relPath.includes("/__tests__/") ||
    relPath.includes("/__mocks__/")
  );
}

function isProdWorkspaceCode(relPath) {
  if (!relPath.startsWith("apps/") && !relPath.startsWith("packages/")) {
    return false;
  }
  if (isTestFile(relPath) || relPath.endsWith(".md")) {
    return false;
  }
  const ext = path.extname(relPath).toLowerCase();
  return [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".html"].includes(ext);
}

function checkManifestFile(relPath, content, violations) {
  let manifest;
  try {
    manifest = JSON.parse(content);
  } catch (err) {
    violations.push(`${relPath}: Invalid JSON in manifest (${err.message})`);
    return;
  }
  if (manifest.manifest_version !== 3) {
    violations.push(`${relPath}: manifest_version must be 3`);
  }
  if (Array.isArray(manifest.permissions)) {
    for (const perm of manifest.permissions) {
      if (!ALLOWED_MV3_PERMISSIONS.has(perm)) {
        violations.push(
          `${relPath}: Disallowed MV3 permission "${perm}" (allowed: ${[...ALLOWED_MV3_PERMISSIONS].join(", ")})`,
        );
      }
    }
  }
  if (Array.isArray(manifest.host_permissions)) {
    for (const hp of manifest.host_permissions) {
      if (hp === "<all_urls>" || hp === "*://*/*" || hp === "https://*/*" || hp === "http://*/*") {
        violations.push(`${relPath}: Broad host_permission "${hp}" is forbidden`);
      }
    }
  }
  const csp = manifest.content_security_policy?.extension_pages;
  if (typeof csp === "string" && (csp.includes("'unsafe-inline'") || csp.includes("'unsafe-eval'"))) {
    violations.push(`${relPath}: CSP extension_pages must not allow 'unsafe-inline' or 'unsafe-eval'`);
  }
}

function main() {
  const files = getCandidateFiles();
  const violations = [];

  for (const relPath of files) {
    if (relPath === SELF_PATH) continue;

    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.pattern.test(relPath) && !(rule.allow && rule.allow.test(relPath))) {
        violations.push(`${relPath}: ${rule.reason}`);
      }
    }

    if (IGNORED_PREFIXES.some((p) => relPath.startsWith(p))) continue;

    const absPath = path.join(ROOT, relPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) continue;

    const ext = path.extname(relPath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext) && path.basename(relPath) !== "Makefile") continue;

    const content = fs.readFileSync(absPath, "utf8");
    const lines = content.split("\n");

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      for (const secret of SECRET_REGEXES) {
        if (secret.regex.test(line)) {
          violations.push(`${relPath}:${lineNo}: Potential secret detected (${secret.name})`);
        }
      }
      if (!isTestFile(relPath) && !relPath.endsWith(".md") && HARDCODED_JWT_REGEX.test(line)) {
        violations.push(`${relPath}:${lineNo}: Hardcoded JWT literal detected outside test files`);
      }
    });

    if (isProdWorkspaceCode(relPath)) {
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        const lineNo = idx + 1;
        for (const rule of PROD_SOURCE_RULES) {
          if (rule.regex.test(line)) {
            violations.push(`${relPath}:${lineNo}: ${rule.name} — ${rule.hint}`);
          }
        }
      });
    }

    if (
      relPath === "apps/extension/manifest.json" ||
      relPath === "apps/extension/public/manifest.json" ||
      relPath === "apps/extension/src/manifest.json"
    ) {
      checkManifestFile(relPath, content, violations);
    }

    if (relPath.startsWith(".github/workflows/") && (relPath.endsWith(".yml") || relPath.endsWith(".yaml"))) {
      lines.forEach((line, idx) => {
        const lineNo = idx + 1;
        if (/\bpull_request_target\b/.test(line)) {
          violations.push(`${relPath}:${lineNo}: Forbidden trigger "pull_request_target" in public repository`);
        }
        const usesMatch = line.match(/^\s*(?:-\s+)?uses:\s*([^\s#]+)/);
        if (usesMatch && !usesMatch[1].startsWith("./") && !/@[0-9a-f]{40}$/.test(usesMatch[1])) {
          violations.push(`${relPath}:${lineNo}: GitHub Action "${usesMatch[1]}" must be pinned to a 40-char commit SHA`);
        }
      });
    }
  }

  // Also check built production manifest & Dependabot config during full workspace verification
  if (!STAGED_ONLY && EXPLICIT_FILES.length === 0) {
    const builtManifest = path.join(ROOT, "apps/extension/dist/manifest.json");
    if (fs.existsSync(builtManifest)) {
      checkManifestFile("apps/extension/dist/manifest.json", fs.readFileSync(builtManifest, "utf8"), violations);
    }

    const dependabotPath = path.join(ROOT, ".github/dependabot.yml");
    if (!fs.existsSync(dependabotPath)) {
      violations.push(".github/dependabot.yml: Missing Dependabot configuration for SHA-pinned GitHub Actions updates");
    } else {
      const depContent = fs.readFileSync(dependabotPath, "utf8");
      if (!depContent.includes("github-actions")) {
        violations.push('.github/dependabot.yml: Must configure package-ecosystem "github-actions" to maintain SHA-pinned actions');
      }
    }
  }

  if (violations.length > 0) {
    console.error("Security check failed with violations:");
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(
    `Security check passed (${files.length} file${files.length === 1 ? "" : "s"} scanned${STAGED_ONLY ? ", staged mode" : ""}).`,
  );
}

main();
