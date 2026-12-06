import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createHttpJwksProvider, createJwtAuthenticator } from "./jwt.js";

const ISSUER = "https://idp.example.com";
const AUDIENCE = "tab-swarm-client";
const HS_SECRET = "super-secret-hs256-key-at-least-32-bytes-long";

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function signHs256(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  secret: string | Buffer = HS_SECRET,
): string {
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = createHmac("sha256", secret).update(signingInput).digest();
  return `${signingInput}.${b64url(sig)}`;
}

function signRs256(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKeyPem: string,
): string {
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign(privateKeyPem);
  return `${signingInput}.${b64url(sig)}`;
}

describe("createJwtAuthenticator", () => {
  const nowSeconds = 1_700_000_000;
  const nowMs = () => nowSeconds * 1000;

  it("rejects HS256 secrets shorter than 256 bits", () => {
    expect(() =>
      createJwtAuthenticator({
        alg: "HS256",
        secret: "too-short",
        issuer: ISSUER,
        audience: AUDIENCE,
      }),
    ).toThrow(/at least 32 bytes/);
  });

  it("verifies HS256 JWTs and enforces iss, aud, exp, nbf, email_verified, hd, and admin RBAC", async () => {
    const auth = createJwtAuthenticator({
      alg: "HS256",
      secret: HS_SECRET,
      issuer: ISSUER,
      audience: AUDIENCE,
      hostedDomain: "example.com",
      adminEmails: ["Bootstrap@Example.com"],
      nowMs,
    });

    const baseClaims = {
      iss: ISSUER,
      aud: AUDIENCE,
      exp: nowSeconds + 300,
      nbf: nowSeconds - 10,
      email_verified: true,
      email: "User@Example.com",
      hd: "example.com",
    };

    const userToken = signHs256({ alg: "HS256", typ: "JWT" }, baseClaims);
    expect(await auth(userToken)).toEqual({
      email: "user@example.com",
      admin: false,
      expiresAt: (nowSeconds + 300) * 1000,
    });

    const bootstrapAdminToken = signHs256(
      { alg: "HS256", typ: "JWT" },
      { ...baseClaims, email: "bootstrap@example.com" },
    );
    expect((await auth(bootstrapAdminToken))?.admin).toBe(true);

    const roleAdminToken = signHs256(
      { alg: "HS256", typ: "JWT" },
      { ...baseClaims, aud: ["other", AUDIENCE], role: "admin" },
    );
    expect((await auth(roleAdminToken))?.admin).toBe(true);

    // Reject algorithm switching, wrong signature, bad claims, expired/nbf, unverified email, wrong hd
    expect(
      await auth(signHs256({ alg: "none", typ: "JWT" }, baseClaims)),
    ).toBeUndefined();
    expect(
      await auth(signHs256({ alg: "RS256", typ: "JWT" }, baseClaims)),
    ).toBeUndefined();
    expect(
      await auth(signHs256({ alg: "HS256", crit: ["exp"] }, baseClaims)),
    ).toBeUndefined();
    expect(
      await auth(signHs256({ alg: "HS256" }, baseClaims, `${HS_SECRET}-wrong`)),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, iss: "https://evil.com" }),
      ),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, aud: "wrong-aud" }),
      ),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, exp: nowSeconds }),
      ),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, nbf: nowSeconds + 5 }),
      ),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, email_verified: false }),
      ),
    ).toBeUndefined();
    expect(
      await auth(
        signHs256({ alg: "HS256" }, { ...baseClaims, hd: "other.com" }),
      ),
    ).toBeUndefined();
  });

  it("verifies RS256 JWTs via JWKS, handles key rotation, and blocks alg confusion", async () => {
    const k1 = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const k2 = generateKeyPairSync("rsa", { modulusLength: 2048 });

    const jwk1 = {
      ...k1.publicKey.export({ format: "jwk" }),
      kid: "key-1",
      use: "sig",
      alg: "RS256",
    };
    const jwk2 = {
      ...k2.publicKey.export({ format: "jwk" }),
      kid: "key-2",
      use: "sig",
      alg: "RS256",
    };

    let activeJwks = { keys: [jwk1] };
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify(activeJwks), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const jwks = createHttpJwksProvider("https://idp.example.com/jwks.json", {
      fetchFn,
      nowMs,
    });
    const auth = createJwtAuthenticator({
      alg: "RS256",
      jwks,
      issuer: ISSUER,
      audience: AUDIENCE,
      nowMs,
    });

    const claims = {
      iss: ISSUER,
      aud: AUDIENCE,
      exp: nowSeconds + 600,
      email_verified: true,
      email: "alice@example.com",
    };

    const t1 = signRs256(
      { alg: "RS256", kid: "key-1" },
      claims,
      k1.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    expect((await auth(t1))?.email).toBe("alice@example.com");

    // Cache hit on second verification with key-1
    expect((await auth(t1))?.email).toBe("alice@example.com");
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Key rotation to key-2 triggers refresh on cache miss
    activeJwks = { keys: [jwk1, jwk2] };
    const t2 = signRs256(
      { alg: "RS256", kid: "key-2" },
      claims,
      k2.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    );
    expect((await auth(t2))?.email).toBe("alice@example.com");
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Reject HS256 token even if signed with public key material
    const confusedToken = signHs256(
      { alg: "HS256", kid: "key-1" },
      claims,
      k1.publicKey.export({ format: "pem", type: "spki" }).toString(),
    );
    expect(await auth(confusedToken)).toBeUndefined();
  });
});
