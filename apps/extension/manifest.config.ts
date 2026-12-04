import { defineManifest } from "@crxjs/vite-plugin";
import { loadEnv } from "vite";
import {
  EXTENSION_CSP,
  EXTENSION_PERMISSIONS,
  PANIC_LOCK_COMMAND,
} from "./src/shared/constants.js";

export interface ManifestEnv {
  VITE_EXTENSION_PUBLIC_KEY?: string;
}

export function buildExtensionManifest(env: ManifestEnv) {
  const publicKey = env.VITE_EXTENSION_PUBLIC_KEY?.trim();

  return {
    manifest_version: 3 as const,
    name: "tab-swarm",
    version: "0.1.0",
    description:
      "Mob-programming tab sharing with strict allowlisted input and Zero Trust guardrails.",
    ...(publicKey ? { key: publicKey } : {}),
    permissions: [...EXTENSION_PERMISSIONS],
    action: {
      default_title: "tab-swarm",
      default_popup: "popup.html",
    },
    background: {
      service_worker: "src/background/index.ts",
      type: "module" as const,
    },
    commands: {
      [PANIC_LOCK_COMMAND]: {
        suggested_key: {
          default: "Ctrl+Shift+X",
          mac: "Command+Shift+X",
        },
        description:
          "Engage Panic Lock to immediately halt tab sharing and remote input",
      },
    },
    content_security_policy: {
      extension_pages: EXTENSION_CSP,
    },
  };
}

export default defineManifest(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), "VITE_");
  const publicKey =
    process.env.VITE_EXTENSION_PUBLIC_KEY ?? fileEnv.VITE_EXTENSION_PUBLIC_KEY;
  return buildExtensionManifest({
    ...(publicKey !== undefined
      ? { VITE_EXTENSION_PUBLIC_KEY: publicKey }
      : {}),
  });
});
