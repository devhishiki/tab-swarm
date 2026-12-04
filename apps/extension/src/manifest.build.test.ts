import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { buildExtensionManifest } from "../manifest.config.js";

const EXTENSION_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

describe("MV3 manifest & production build (A-6)", () => {
  it("injects extension key only when VITE_EXTENSION_PUBLIC_KEY is provided", () => {
    const withoutKey = buildExtensionManifest({});
    expect("key" in withoutKey).toBe(false);

    const withKey = buildExtensionManifest({
      VITE_EXTENSION_PUBLIC_KEY: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A",
    });
    expect(withKey.key).toBe("MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A");
  });

  it("builds valid MV3 dist/manifest.json and popup/offscreen/viewer HTML without inline scripts", async () => {
    const outDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "tab-swarm-ext-build-"),
    );
    const prevKey = process.env.VITE_EXTENSION_PUBLIC_KEY;
    delete process.env.VITE_EXTENSION_PUBLIC_KEY;

    try {
      await build({
        root: EXTENSION_ROOT,
        configFile: path.join(EXTENSION_ROOT, "vite.config.ts"),
        logLevel: "silent",
        build: {
          outDir,
          emptyOutDir: true,
        },
      });

      const manifestPath = path.join(outDir, "manifest.json");
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
        manifest_version: number;
        permissions: string[];
        host_permissions?: string[];
        commands?: Record<string, unknown>;
        content_security_policy?: { extension_pages?: string };
        action?: { default_popup?: string };
        key?: string;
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
      expect(manifest.content_security_policy?.extension_pages).toContain(
        "script-src 'self'",
      );
      expect(manifest.content_security_policy?.extension_pages).not.toContain(
        "'unsafe-inline'",
      );
      expect(manifest.content_security_policy?.extension_pages).not.toContain(
        "'unsafe-eval'",
      );
      expect(manifest.action?.default_popup).toBe("popup.html");
      expect(manifest.key).toBeUndefined();

      for (const htmlFile of ["popup.html", "offscreen.html", "viewer.html"]) {
        const htmlPath = path.join(outDir, htmlFile);
        expect(fs.existsSync(htmlPath)).toBe(true);
        const html = fs.readFileSync(htmlPath, "utf8");
        expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      }
    } finally {
      if (prevKey !== undefined) {
        process.env.VITE_EXTENSION_PUBLIC_KEY = prevKey;
      }
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("injects VITE_EXTENSION_PUBLIC_KEY into built dist/manifest.json", async () => {
    const outDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "tab-swarm-ext-build-key-"),
    );
    const prevKey = process.env.VITE_EXTENSION_PUBLIC_KEY;
    process.env.VITE_EXTENSION_PUBLIC_KEY = "TEST_PUBLIC_KEY_BASE64";

    try {
      await build({
        root: EXTENSION_ROOT,
        configFile: path.join(EXTENSION_ROOT, "vite.config.ts"),
        logLevel: "silent",
        build: {
          outDir,
          emptyOutDir: true,
        },
      });

      const manifest = JSON.parse(
        fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"),
      ) as { key?: string };
      expect(manifest.key).toBe("TEST_PUBLIC_KEY_BASE64");
    } finally {
      if (prevKey === undefined) {
        delete process.env.VITE_EXTENSION_PUBLIC_KEY;
      } else {
        process.env.VITE_EXTENSION_PUBLIC_KEY = prevKey;
      }
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
