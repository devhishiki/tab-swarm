export const EXTENSION_PERMISSIONS = [
  "activeTab",
  "tabCapture",
  "offscreen",
  "identity",
  "debugger",
] as const;

export const PANIC_LOCK_COMMAND = "panic-lock";

export const EXTENSION_CSP = "script-src 'self'; object-src 'self';";
