import { describe, expect, it } from "vitest";
import { createCodeChallengeS256, createPkcePair } from "./pkce.js";

describe("PKCE S256 helpers", () => {
  it("generates an RFC 7636 compliant code_verifier and S256 code_challenge", async () => {
    const deterministic = new Uint8Array(32);
    for (let i = 0; i < deterministic.length; i += 1) {
      deterministic[i] = i + 1;
    }

    const pair = await createPkcePair((arr) => {
      arr.set(deterministic.subarray(0, arr.length));
      return arr;
    });

    expect(pair.codeChallengeMethod).toBe("S256");
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.codeVerifier).not.toMatch(/[+/=]/);
    expect(pair.codeChallenge).not.toMatch(/[+/=]/);
    expect(pair.codeChallenge).toBe(
      await createCodeChallengeS256(pair.codeVerifier),
    );
  });

  it("matches the RFC 7636 Appendix B S256 test vector", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = await createCodeChallengeS256(verifier);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});
