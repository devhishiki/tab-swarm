export interface OidcConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  issuer?: string;
  hostedDomain?: string;
  scope: string;
  allowedAlgs: readonly string[];
}

export interface AdminWebConfig {
  signalingApiUrl: string;
  extensionId: string;
  extensionWebstoreUrl: string;
  oidc: OidcConfig;
}

function readEnvString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function loadAdminWebConfig(
  env: Record<string, unknown> = import.meta.env as Record<string, unknown>,
  defaultRedirectUri: string = typeof window !== "undefined"
    ? `${window.location.origin}/`
    : "",
): AdminWebConfig {
  const allowedAlgEnv = readEnvString(env.VITE_OIDC_ALLOWED_ALG);
  const allowedAlgs = allowedAlgEnv ? [allowedAlgEnv] : ["RS256", "ES256"];
  const issuer = readEnvString(env.VITE_OIDC_ISSUER);
  const hostedDomain = readEnvString(env.VITE_OIDC_HOSTED_DOMAIN);
  const scope = readEnvString(env.VITE_OIDC_SCOPE) || "openid email profile";

  return {
    signalingApiUrl: readEnvString(env.VITE_SIGNALING_API_URL).replace(
      /\/+$/,
      "",
    ),
    extensionId: readEnvString(env.VITE_EXTENSION_ID),
    extensionWebstoreUrl: readEnvString(env.VITE_EXTENSION_WEBSTORE_URL),
    oidc: {
      authorizationEndpoint: readEnvString(
        env.VITE_OIDC_AUTHORIZATION_ENDPOINT,
      ),
      tokenEndpoint: readEnvString(env.VITE_OIDC_TOKEN_ENDPOINT),
      clientId: readEnvString(env.VITE_OIDC_CLIENT_ID),
      redirectUri:
        readEnvString(env.VITE_OIDC_REDIRECT_URI) || defaultRedirectUri,
      ...(issuer ? { issuer } : {}),
      ...(hostedDomain ? { hostedDomain } : {}),
      scope,
      allowedAlgs,
    },
  };
}

export function getMissingOidcConfigFields(oidc: OidcConfig): string[] {
  const missing: string[] = [];
  if (!oidc.authorizationEndpoint)
    missing.push("VITE_OIDC_AUTHORIZATION_ENDPOINT");
  if (!oidc.tokenEndpoint) missing.push("VITE_OIDC_TOKEN_ENDPOINT");
  if (!oidc.clientId) missing.push("VITE_OIDC_CLIENT_ID");
  if (!oidc.redirectUri) missing.push("VITE_OIDC_REDIRECT_URI");
  return missing;
}
