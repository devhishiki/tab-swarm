import { createApp } from "./app.js";
import { type Authenticator, denyAllAuthenticator } from "./auth.js";
import { loadConfig } from "./config.js";
import { createHttpJwksProvider, createJwtAuthenticator } from "./jwt.js";

/**
 * Local entry point (`make run`). Uses configured OIDC JWT verification when
 * provided, or falls back to `denyAllAuthenticator` (fail closed) so `/healthz`
 * stays reachable without weakening auth.
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  let authenticator: Authenticator = denyAllAuthenticator;

  if (config.auth) {
    authenticator =
      config.auth.alg === "RS256"
        ? createJwtAuthenticator({
            alg: "RS256",
            issuer: config.auth.issuer,
            audience: config.auth.audience,
            jwks: createHttpJwksProvider(config.auth.jwksUri),
            adminEmails: config.adminEmails,
            ...(config.auth.hostedDomain
              ? { hostedDomain: config.auth.hostedDomain }
              : {}),
          })
        : createJwtAuthenticator({
            alg: "HS256",
            issuer: config.auth.issuer,
            audience: config.auth.audience,
            secret: config.auth.secret,
            adminEmails: config.adminEmails,
            ...(config.auth.hostedDomain
              ? { hostedDomain: config.auth.hostedDomain }
              : {}),
          });
  }

  const { app } = await createApp({
    config,
    authenticator,
    logger: { level: "info" },
  });
  await app.listen({ host: config.host, port: config.port });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed to start");
  process.exit(1);
});
