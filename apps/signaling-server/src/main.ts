import { createApp } from "./app.js";
import { denyAllAuthenticator } from "./auth.js";
import { loadConfig } from "./config.js";

/**
 * Local entry point (`make run`). No token verifier is configured yet, so every
 * connection and API call is rejected (fail closed); `/healthz` works.
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const { app } = await createApp({
    config,
    authenticator: denyAllAuthenticator,
    logger: { level: "info" },
  });
  await app.listen({ host: config.host, port: config.port });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed to start");
  process.exit(1);
});
