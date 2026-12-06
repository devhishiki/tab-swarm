import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const SECURITY_CHECK_SCRIPT = path.join(HERE, "security_check.mjs");

const CLEAN_SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

const VALID_DEPENDABOT_YML = `version: 2
updates:
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
    cooldown:
      default-days: 7
    groups:
      github-actions:
        patterns:
          - "*"
`;

const VALID_MANIFEST = {
  manifest_version: 3,
  name: "tab-swarm-fixture",
  version: "0.1.0",
  permissions: ["activeTab", "tabCapture", "offscreen", "identity", "debugger"],
  content_security_policy: {
    extension_pages: "script-src 'self'; object-src 'self';",
  },
};

const tempDirs: string[] = [];

function makeTempDir(prefix = "tab-swarm-sec-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFiles(
  root: string,
  files: Record<string, string>,
): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
}

function createCleanWorkspaceFixture(): string {
  const dir = makeTempDir();
  writeFixtureFiles(dir, {
    ".github/dependabot.yml": VALID_DEPENDABOT_YML,
    ".github/workflows/ci.yml": [
      "name: CI",
      "on: [push]",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  verify:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - uses: actions/checkout@${CLEAN_SHA} # v7.0.1`,
    ].join("\n"),
    "apps/extension/manifest.json": JSON.stringify(VALID_MANIFEST, null, 2),
    "apps/extension/src/popup.ts": "export const ok = true;\n",
    "packages/shared/src/index.ts": "export const version = 1;\n",
  });
  return dir;
}

function runSecurityCheck(
  cwd: string,
  args: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(
    process.execPath,
    [SECURITY_CHECK_SCRIPT, ...args],
    {
      cwd,
      encoding: "utf8",
    },
  );
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

// Build secret test fixtures dynamically so this test file never triggers secret scanners.
function makeTestGitHubPat(): string {
  return ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");
}

function makeTestFineGrainedPat(): string {
  return ["github", "pat", "11ABCDEFG" + "0".repeat(45)].join("_");
}

function makeTestGoogleApiKey(): string {
  return ["AIza", "SyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q"].join("");
}

function makeTestGoogleOAuthSecret(): string {
  return ["GOCSPX", "AbCdEfGhIjKlMnOpQrStUvWxYz12"].join("-");
}

function makeTestAwsAccessKey(): string {
  return ["AKIA", "IOSFODNN7EXAMPLE"].join("");
}

function makeTestSlackToken(): string {
  return ["xoxb", "1234567890", "abcdefghijkl"].join("-");
}

function makeTestPrivateKeyHeader(): string {
  return ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
}

function makeTestJwt(): string {
  return [
    "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9",
    "eyJzdWIiOiIxMjM0NTY3ODkwIiwiZW1haWwiOiJ1c2VyQGV4YW1wbGUuY29tIn0",
    "signature_payload_placeholder_12345",
  ].join(".");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("tools/security_check.mjs static security gate (R-12 / A-9)", () => {
  it("passes on the repository workspace", () => {
    const result = runSecurityCheck(REPO_ROOT);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Security check passed");
  });

  it("passes on a clean workspace fixture", () => {
    const dir = createCleanWorkspaceFixture();
    const result = runSecurityCheck(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Security check passed");
  });

  it("rejects localStorage and sessionStorage in production workspace code", () => {
    for (const storageApi of ["localStorage", "sessionStorage"]) {
      const dir = createCleanWorkspaceFixture();
      writeFixtureFiles(dir, {
        "apps/admin-web/src/token.ts": `export const readToken = () => ${storageApi}.getItem("jwt");\n`,
      });
      const result = runSecurityCheck(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Forbidden Web Storage");
      expect(result.stderr).toContain("apps/admin-web/src/token.ts:1");
    }
  });

  it("rejects <all_urls> in production code and in manifest permissions/host_permissions", () => {
    const codeDir = createCleanWorkspaceFixture();
    writeFixtureFiles(codeDir, {
      "apps/extension/src/capture.ts": 'export const target = "<all_urls>";\n',
    });
    const codeResult = runSecurityCheck(codeDir);
    expect(codeResult.status).toBe(1);
    expect(codeResult.stderr).toContain("<all_urls>");

    const hostPermDir = createCleanWorkspaceFixture();
    writeFixtureFiles(hostPermDir, {
      "apps/extension/manifest.json": JSON.stringify({
        ...VALID_MANIFEST,
        host_permissions: ["<all_urls>"],
      }),
    });
    const hostPermResult = runSecurityCheck(hostPermDir);
    expect(hostPermResult.status).toBe(1);
    expect(hostPermResult.stderr).toContain("Broad host_permission");

    const wildcardHostDir = createCleanWorkspaceFixture();
    writeFixtureFiles(wildcardHostDir, {
      "apps/extension/manifest.json": JSON.stringify({
        ...VALID_MANIFEST,
        host_permissions: ["https://*/*"],
      }),
    });
    const wildcardHostResult = runSecurityCheck(wildcardHostDir);
    expect(wildcardHostResult.status).toBe(1);
    expect(wildcardHostResult.stderr).toContain("Broad host_permission");
  });

  it("rejects disallowed MV3 permissions (scripting, tabs) and unsafe CSP", () => {
    for (const perm of ["scripting", "tabs", "<all_urls>"]) {
      const dir = createCleanWorkspaceFixture();
      writeFixtureFiles(dir, {
        "apps/extension/manifest.json": JSON.stringify({
          ...VALID_MANIFEST,
          permissions: [...VALID_MANIFEST.permissions, perm],
        }),
      });
      const result = runSecurityCheck(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Disallowed MV3 permission "${perm}"`);
    }

    const unsafeCspDir = createCleanWorkspaceFixture();
    writeFixtureFiles(unsafeCspDir, {
      "apps/extension/manifest.json": JSON.stringify({
        ...VALID_MANIFEST,
        content_security_policy: {
          extension_pages: "script-src 'self' 'unsafe-inline'; object-src 'self';",
        },
      }),
    });
    const cspResult = runSecurityCheck(unsafeCspDir);
    expect(cspResult.status).toBe(1);
    expect(cspResult.stderr).toContain("CSP extension_pages");

    const builtManifestDir = createCleanWorkspaceFixture();
    writeFixtureFiles(builtManifestDir, {
      "apps/extension/dist/manifest.json": JSON.stringify({
        ...VALID_MANIFEST,
        permissions: ["activeTab", "scripting"],
      }),
    });
    const builtResult = runSecurityCheck(builtManifestDir);
    expect(builtResult.status).toBe(1);
    expect(builtResult.stderr).toContain("apps/extension/dist/manifest.json");
    expect(builtResult.stderr).toContain('Disallowed MV3 permission "scripting"');
  });

  it("rejects TRUSTED_AND_UNTRUSTED_CONTEXTS in extension code", () => {
    const dir = createCleanWorkspaceFixture();
    writeFixtureFiles(dir, {
      "apps/extension/src/auth/store.ts":
        'export const level = "TRUSTED_AND_UNTRUSTED_CONTEXTS";\n',
    });
    const result = runSecurityCheck(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Untrusted Session Storage Access");
  });

  it("rejects wildcard chrome-extension:// origin checks", () => {
    for (const method of ["startsWith", "includes"]) {
      const dir = createCleanWorkspaceFixture();
      writeFixtureFiles(dir, {
        "apps/signaling-server/src/bad-origin.ts": `export const ok = (o: string) => o.${method}("chrome-extension://");\n`,
      });
      const result = runSecurityCheck(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Wildcard chrome-extension:// Origin Check");
    }
  });

  it("rejects eval, new Function, dangerouslySetInnerHTML, and JWT alg:none", () => {
    const evalDir = createCleanWorkspaceFixture();
    writeFixtureFiles(evalDir, {
      "packages/shared/src/bad.ts": 'export const run = () => eval("1+1");\n',
    });
    expect(runSecurityCheck(evalDir).status).toBe(1);

    const htmlDir = createCleanWorkspaceFixture();
    writeFixtureFiles(htmlDir, {
      "apps/admin-web/src/Bad.tsx":
        'export const Bad = () => <div dangerouslySetInnerHTML={{ __html: "x" }} />;\n',
    });
    expect(runSecurityCheck(htmlDir).status).toBe(1);

    const algDir = createCleanWorkspaceFixture();
    writeFixtureFiles(algDir, {
      "apps/signaling-server/src/bad-jwt.ts": 'export const opts = { alg: "none" };\n',
    });
    expect(runSecurityCheck(algDir).status).toBe(1);
  });

  it("rejects unpinned GitHub Actions and pull_request_target triggers", () => {
    const unpinnedDir = createCleanWorkspaceFixture();
    writeFixtureFiles(unpinnedDir, {
      ".github/workflows/bad.yml": [
        "name: Bad",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
      ].join("\n"),
    });
    const unpinnedResult = runSecurityCheck(unpinnedDir);
    expect(unpinnedResult.status).toBe(1);
    expect(unpinnedResult.stderr).toContain("must be pinned to a 40-char commit SHA");

    const prTargetDir = createCleanWorkspaceFixture();
    writeFixtureFiles(prTargetDir, {
      ".github/workflows/pr.yml": [
        "name: PR",
        "on:",
        "  pull_request_target:",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        `      - uses: actions/checkout@${CLEAN_SHA}`,
      ].join("\n"),
    });
    const prTargetResult = runSecurityCheck(prTargetDir);
    expect(prTargetResult.status).toBe(1);
    expect(prTargetResult.stderr).toContain('Forbidden trigger "pull_request_target"');
  });

  it("rejects secret tokens, private keys, hardcoded JWTs, and forbidden files", () => {
    const secretSamples: Array<[string, string]> = [
      ["GitHub Token", makeTestGitHubPat()],
      ["GitHub Fine-Grained PAT", makeTestFineGrainedPat()],
      ["Google API Key", makeTestGoogleApiKey()],
      ["Google OAuth Client Secret", makeTestGoogleOAuthSecret()],
      ["AWS Access Key ID", makeTestAwsAccessKey()],
      ["Slack Token", makeTestSlackToken()],
      ["Private Key Header", makeTestPrivateKeyHeader()],
    ];

    for (const [label, secretValue] of secretSamples) {
      const dir = createCleanWorkspaceFixture();
      writeFixtureFiles(dir, {
        "apps/signaling-server/src/leak.ts": `export const val = "${secretValue}";\n`,
      });
      const result = runSecurityCheck(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Potential secret detected (${label})`);
    }

    const jwtDir = createCleanWorkspaceFixture();
    writeFixtureFiles(jwtDir, {
      "apps/extension/src/fixture.ts": `export const token = "${makeTestJwt()}";\n`,
    });
    const jwtResult = runSecurityCheck(jwtDir);
    expect(jwtResult.status).toBe(1);
    expect(jwtResult.stderr).toContain("Hardcoded JWT literal detected");

    // Hardcoded JWTs inside test files are allowed
    const testJwtDir = createCleanWorkspaceFixture();
    writeFixtureFiles(testJwtDir, {
      "apps/extension/src/fixture.test.ts": `export const token = "${makeTestJwt()}";\n`,
    });
    expect(runSecurityCheck(testJwtDir).status).toBe(0);

    // Forbidden secret files (.env, .pem, service-account*.json), while .env.example is allowed
    for (const forbiddenFile of [".env", ".env.local", "certs/server.pem", "service-account-prod.json"]) {
      const dir = createCleanWorkspaceFixture();
      writeFixtureFiles(dir, { [forbiddenFile]: "SECRET=1\n" });
      expect(runSecurityCheck(dir).status).toBe(1);
    }

    const envExampleDir = createCleanWorkspaceFixture();
    writeFixtureFiles(envExampleDir, { ".env.example": "PORT=8080\n" });
    expect(runSecurityCheck(envExampleDir).status).toBe(0);
  });

  it("rejects missing or misconfigured .github/dependabot.yml", () => {
    const missingDir = createCleanWorkspaceFixture();
    fs.rmSync(path.join(missingDir, ".github/dependabot.yml"));
    const missingRes = runSecurityCheck(missingDir);
    expect(missingRes.status).toBe(1);
    expect(missingRes.stderr).toContain("Missing Dependabot configuration");

    const noActionsDir = createCleanWorkspaceFixture();
    writeFixtureFiles(noActionsDir, {
      ".github/dependabot.yml": 'version: 2\nupdates:\n  - package-ecosystem: "npm"\n',
    });
    const noActionsRes = runSecurityCheck(noActionsDir);
    expect(noActionsRes.status).toBe(1);
    expect(noActionsRes.stderr).toContain('package-ecosystem "github-actions"');
  });

  it("supports --staged mode for pre-commit checks", () => {
    const dir = createCleanWorkspaceFixture();
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "apps/extension/src/popup.ts"], { cwd: dir });
    // Untracked/unstaged violation should not fail --staged mode when only clean files are staged
    writeFixtureFiles(dir, {
      "apps/extension/src/unstaged-bad.ts": 'localStorage.setItem("x", "y");\n',
    });
    expect(runSecurityCheck(dir, ["--staged"]).status).toBe(0);

    // Staging the violating file must fail --staged mode
    execFileSync("git", ["add", "apps/extension/src/unstaged-bad.ts"], { cwd: dir });
    const stagedFail = runSecurityCheck(dir, ["--staged"]);
    expect(stagedFail.status).toBe(1);
    expect(stagedFail.stderr).toContain("Forbidden Web Storage");
  });
});

describe("built workspace artifacts compliance (R-12 / A-6 / A-8 / A-9)", () => {
  it("builds apps/extension dist/manifest.json cleanly and passes tools/security_check.mjs", () => {
    const extRoot = path.join(REPO_ROOT, "apps/extension");
    const viteBin = path.join(extRoot, "node_modules/.bin/vite");
    const outDir = makeTempDir("tab-swarm-ext-dist-");

    const buildRes = spawnSync(
      viteBin,
      ["build", "--outDir", outDir, "--emptyOutDir"],
      { cwd: extRoot, encoding: "utf8" },
    );
    expect(buildRes.status).toBe(0);

    const manifestPath = path.join(outDir, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifestJson = fs.readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(manifestJson) as {
      manifest_version: number;
      permissions: string[];
      host_permissions?: string[];
      commands?: Record<string, unknown>;
      content_security_policy?: { extension_pages?: string };
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual([
      "activeTab",
      "tabCapture",
      "offscreen",
      "identity",
      "debugger",
    ]);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.commands).toHaveProperty("panic-lock");
    expect(manifest.content_security_policy?.extension_pages).toContain("script-src 'self'");
    expect(manifest.content_security_policy?.extension_pages).not.toContain("'unsafe-inline'");
    expect(manifest.content_security_policy?.extension_pages).not.toContain("'unsafe-eval'");

    for (const htmlFile of ["popup.html", "offscreen.html", "viewer.html"]) {
      const htmlPath = path.join(outDir, htmlFile);
      expect(fs.existsSync(htmlPath)).toBe(true);
      const html = fs.readFileSync(htmlPath, "utf8");
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    }

    // Verify tools/security_check.mjs accepts the built dist/manifest.json in a full workspace scan
    const fixtureDir = createCleanWorkspaceFixture();
    writeFixtureFiles(fixtureDir, {
      "apps/extension/dist/manifest.json": manifestJson,
    });
    const secRes = runSecurityCheck(fixtureDir);
    expect(secRes.status).toBe(0);
  }, 30_000);

  it("builds apps/admin-web dist without web storage or inline scripts", () => {
    const adminRoot = path.join(REPO_ROOT, "apps/admin-web");
    const viteBin = path.join(adminRoot, "node_modules/.bin/vite");
    const outDir = makeTempDir("tab-swarm-admin-dist-");

    const buildRes = spawnSync(
      viteBin,
      ["build", "--outDir", outDir, "--emptyOutDir"],
      { cwd: adminRoot, encoding: "utf8" },
    );
    expect(buildRes.status).toBe(0);

    const indexPath = path.join(outDir, "index.html");
    expect(fs.existsSync(indexPath)).toBe(true);
    const indexHtml = fs.readFileSync(indexPath, "utf8");
    expect(indexHtml).toContain('name="referrer"');
    expect(indexHtml).toContain('content="no-referrer"');
    expect(indexHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);

    const assetsDir = path.join(outDir, "assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const jsAssets = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js"));
    expect(jsAssets.length).toBeGreaterThan(0);

    for (const asset of jsAssets) {
      const content = fs.readFileSync(path.join(assetsDir, asset), "utf8");
      expect(content).not.toMatch(/\blocalStorage\b/);
      expect(content).not.toMatch(/\bsessionStorage\b/);
      expect(content).not.toContain("TRUSTED_AND_UNTRUSTED_CONTEXTS");
      expect(content).not.toContain("<all_urls>");
    }
  }, 30_000);
});

describe("CI, CodeQL, Dependabot, and Lefthook compliance (R-12 / A-9)", () => {
  it("enforces offline security gate in lefthook.yml, Makefile, and package.json", () => {
    const lefthook = fs.readFileSync(path.join(REPO_ROOT, "lefthook.yml"), "utf8");
    expect(lefthook).toContain("pre-commit:");
    expect(lefthook).toContain("node tools/security_check.mjs {staged_files}");
    expect(lefthook).toContain("biome check");
    expect(lefthook).toContain("tsc");

    const makefile = fs.readFileSync(path.join(REPO_ROOT, "Makefile"), "utf8");
    expect(makefile).toMatch(/verify:[\s\S]*pnpm security:check/);
    expect(makefile).toMatch(/verify-fast:[\s\S]*pnpm security:check/);

    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.["security:check"]).toBe("node tools/security_check.mjs");
  });

  it("pins all GitHub Actions to 40-char SHAs and enforces least-privilege CI checks", () => {
    for (const relWorkflow of [
      ".github/workflows/ci.yml",
      ".github/workflows/codeql.yml",
    ]) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relWorkflow), "utf8");
      expect(content).not.toMatch(/\bpull_request_target\b/);
      expect(content).toMatch(/^permissions:\s*\n\s+contents:\s*read/m);

      const usesMatches = [...content.matchAll(/^\s*(?:-\s+)?uses:\s*([^\s#]+)/gm)];
      expect(usesMatches.length).toBeGreaterThan(0);
      for (const match of usesMatches) {
        const ref = match[1];
        if (!ref.startsWith("./")) {
          expect(ref).toMatch(/@[0-9a-f]{40}$/);
        }
      }
    }

    const ci = fs.readFileSync(
      path.join(REPO_ROOT, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(ci).toContain("pnpm install --frozen-lockfile");
    expect(ci).toContain("make verify");
    expect(ci).toContain("pnpm audit --audit-level=high");
    expect(ci).toContain("gitleaks/gitleaks-action@");
    expect(ci).toContain("fetch-depth: 0");
    expect(ci).toContain("actions/dependency-review-action@");

    const codeql = fs.readFileSync(
      path.join(REPO_ROOT, ".github/workflows/codeql.yml"),
      "utf8",
    );
    expect(codeql).toContain("github/codeql-action/init@");
    expect(codeql).toContain("github/codeql-action/analyze@");
    expect(codeql).toContain("languages: javascript-typescript");
  });

  it("configures .github/dependabot.yml for weekly grouped github-actions & npm rotation with 7-day cooldown", () => {
    const dependabot = fs.readFileSync(
      path.join(REPO_ROOT, ".github/dependabot.yml"),
      "utf8",
    );
    expect(dependabot).toMatch(/^version:\s*2\b/m);

    const blocks = dependabot.split(/^\s*-\s+package-ecosystem:/m).slice(1);
    const byEcosystem = new Map<string, string>();
    for (const block of blocks) {
      const nameMatch = block.match(/^\s*["']?([a-z-]+)["']?/);
      if (nameMatch) {
        byEcosystem.set(nameMatch[1], block);
      }
    }

    expect(byEcosystem.has("github-actions")).toBe(true);
    expect(byEcosystem.has("npm")).toBe(true);

    for (const ecosystem of ["github-actions", "npm"]) {
      const block = byEcosystem.get(ecosystem) ?? "";
      expect(block).toMatch(/interval:\s*["']weekly["']/);
      expect(block).toMatch(/cooldown:\s*\n\s+default-days:\s*7\b/);
      expect(block).toMatch(/groups:/);
    }
  });
});
