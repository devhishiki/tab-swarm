import { describe, expect, it } from "vitest";
import { JwtValidationError, parseAndValidateIdToken } from "./jwt.js";
import { base64UrlEncode } from "./pkce.js";

function encodeSegment(value: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return base64UrlEncode(bytes);
}

function makeFakeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  signature = "fake-signature",
): string {
  return `${encodeSegment(header)}.${encodeSegment(payload)}.${signature}`;
}

describe("parseAndValidateIdToken", () => {
  const nowMs = 1_700_000_000_000;
  const validPayload = {
    email: "admin@example.com",
    email_verified: true,
    exp: Math.floor(nowMs / 1000) + 3600,
    nbf: Math.floor(nowMs / 1000) - 10,
    nonce: "nonce-123",
    iss: "https://issuer.example.com",
    aud: "client-id-1",
    hd: "example.com",
    role: "admin",
  };

  it("accepts a valid RS256 ID token matching all claims", () => {
    const jwt = makeFakeJwt({ alg: "RS256", typ: "JWT" }, validPayload);
    const user = parseAndValidateIdToken(jwt, {
      expectedNonce: "nonce-123",
      expectedIssuer: "https://issuer.example.com",
      expectedAudience: "client-id-1",
      expectedHostedDomain: "example.com",
      nowMs,
    });

    expect(user).toEqual({
      email: "admin@example.com",
      expiresAtMs: validPayload.exp * 1000,
      role: "admin",
      hd: "example.com",
      iss: "https://issuer.example.com",
    });
  });

  it("rejects disallowed algorithms including none and HS256 when RS256/ES256 pinned", () => {
    const algNoneJwt = makeFakeJwt({ alg: "none" }, validPayload);
    expect(() => parseAndValidateIdToken(algNoneJwt, { nowMs })).toThrow(
      JwtValidationError,
    );

    const hsJwt = makeFakeJwt({ alg: "HS256" }, validPayload);
    expect(() => parseAndValidateIdToken(hsJwt, { nowMs })).toThrow(
      JwtValidationError,
    );
  });

  it("rejects expired, unverified, or mismatched claim tokens", () => {
    const expiredJwt = makeFakeJwt(
      { alg: "RS256" },
      { ...validPayload, exp: Math.floor(nowMs / 1000) - 1 },
    );
    expect(() => parseAndValidateIdToken(expiredJwt, { nowMs })).toThrow(
      "expired",
    );

    const unverifiedJwt = makeFakeJwt(
      { alg: "RS256" },
      { ...validPayload, email_verified: false },
    );
    expect(() => parseAndValidateIdToken(unverifiedJwt, { nowMs })).toThrow(
      JwtValidationError,
    );

    const validJwt = makeFakeJwt({ alg: "RS256" }, validPayload);
    expect(() =>
      parseAndValidateIdToken(validJwt, {
        expectedNonce: "wrong-nonce",
        nowMs,
      }),
    ).toThrow("nonce mismatch");
    expect(() =>
      parseAndValidateIdToken(validJwt, {
        expectedIssuer: "https://other.example.com",
        nowMs,
      }),
    ).toThrow("issuer");
    expect(() =>
      parseAndValidateIdToken(validJwt, {
        expectedAudience: "other-client",
        nowMs,
      }),
    ).toThrow("audience");
    expect(() =>
      parseAndValidateIdToken(validJwt, {
        expectedHostedDomain: "other.com",
        nowMs,
      }),
    ).toThrow("hosted domain");
  });

  it("rejects malformed JWT syntax", () => {
    expect(() => parseAndValidateIdToken("not-a-jwt", { nowMs })).toThrow(
      JwtValidationError,
    );
    expect(() => parseAndValidateIdToken("a.b.", { nowMs })).toThrow(
      JwtValidationError,
    );
  });
});
