import { describe, expect, it } from "vitest";
import { readExtensionConfig } from "./config.js";

describe("readExtensionConfig", () => {
  it("returns null for unconfigured endpoints without inventing defaults", () => {
    expect(readExtensionConfig({})).toEqual({
      signalingUrl: null,
      oidc: null,
    });
  });

  it("rejects non-http(s) URLs and parses valid OIDC + signaling config", () => {
    expect(
      readExtensionConfig({
        VITE_SIGNALING_URL: "javascript:alert(1)",
        VITE_OIDC_AUTHORIZATION_ENDPOINT: "https://idp.example.com/auth",
        VITE_OIDC_TOKEN_ENDPOINT: "https://idp.example.com/token",
        VITE_OIDC_CLIENT_ID: "client-123",
      }),
    ).toEqual({
      signalingUrl: null,
      oidc: {
        authorizationEndpoint: "https://idp.example.com/auth",
        tokenEndpoint: "https://idp.example.com/token",
        clientId: "client-123",
        scope: "openid email profile",
      },
    });
  });
});
