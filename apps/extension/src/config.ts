export interface OidcConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  scope: string;
}

export interface ExtensionConfig {
  signalingUrl: string | null;
  oidc: OidcConfig | null;
}

export interface ExtensionEnv {
  VITE_SIGNALING_URL?: string;
  VITE_OIDC_AUTHORIZATION_ENDPOINT?: string;
  VITE_OIDC_TOKEN_ENDPOINT?: string;
  VITE_OIDC_CLIENT_ID?: string;
  VITE_OIDC_SCOPE?: string;
}

function normalizeHttpUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function readExtensionConfig(
  env: ExtensionEnv = import.meta.env as ExtensionEnv,
): ExtensionConfig {
  const signalingUrl = normalizeHttpUrl(env.VITE_SIGNALING_URL);
  const authorizationEndpoint = normalizeHttpUrl(
    env.VITE_OIDC_AUTHORIZATION_ENDPOINT,
  );
  const tokenEndpoint = normalizeHttpUrl(env.VITE_OIDC_TOKEN_ENDPOINT);
  const clientId = env.VITE_OIDC_CLIENT_ID?.trim() || null;
  const scope = env.VITE_OIDC_SCOPE?.trim() || "openid email profile";

  const oidc =
    authorizationEndpoint && tokenEndpoint && clientId
      ? {
          authorizationEndpoint,
          tokenEndpoint,
          clientId,
          scope,
        }
      : null;

  return {
    signalingUrl,
    oidc,
  };
}
