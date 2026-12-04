import { describe, expect, it } from "vitest";
import {
  base64UrlEncode,
  createPkcePair,
  deriveCodeChallengeS256,
  generateRandomToken,
} from "./pkce.js";

describe("PKCE S256 helpers", () => {
  it("matches RFC 7636 Appendix B S256 test vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = await deriveCodeChallengeS256(verifier);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("rejects out-of-range code_verifier lengths", async () => {
    await expect(deriveCodeChallengeS256("too-short")).rejects.toThrow(
      RangeError,
    );
    await expect(deriveCodeChallengeS256("a".repeat(129))).rejects.toThrow(
      RangeError,
    );
  });

  it("generates unique S256 PKCE pairs and random tokens", async () => {
    const pairA = await createPkcePair();
    const pairB = await createPkcePair();

    expect(pairA.codeChallengeMethod).toBe("S256");
    expect(pairA.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pairA.codeVerifier).not.toBe(pairB.codeVerifier);
    expect(pairA.codeChallenge).toBe(
      await deriveCodeChallengeS256(pairA.codeVerifier),
    );

    const token = generateRandomToken(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(() => generateRandomToken(8)).toThrow(RangeError);
  });

  it("encodes base64url without padding", () => {
    const bytes = new Uint8Array([251, 255, 191]);
    expect(base64UrlEncode(bytes)).toBe("-_-_");
  });
});
