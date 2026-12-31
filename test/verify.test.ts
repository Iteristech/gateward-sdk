import { afterEach, describe, it, expect, vi } from "vitest";
import { generateKeyPair, exportJWK, SignJWT, type JWK } from "jose";
import * as browser from "../src/index.js";
import { decodeClaims, type FetchLike } from "../src/index.js";
import { GatewardServer, JwtVerifier, type VerifyOptions } from "../src/server.js";

const BASE = "https://core.test";
const ISSUER = "https://core.test";

/** Mint an ES256 keypair, expose its public JWK through an injected fetch
 *  (no global patching), and return a signer for tokens against it. */
async function withKeys() {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = (await exportJWK(publicKey)) as JWK;
  jwk.kid = "test-key";
  jwk.alg = "ES256";

  const fetch = (async (input: string | URL) => {
    if (String(input).endsWith("/.well-known/jwks.json")) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch: ${String(input)}`);
  }) as unknown as FetchLike;

  const sign = (claims: Record<string, unknown>, opts?: { exp?: string }) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: "test-key" })
      .setIssuedAt()
      .setIssuer(ISSUER)
      .setExpirationTime(opts?.exp ?? "5m")
      .sign(privateKey);

  return { sign, fetch };
}

describe("JwtVerifier", () => {
  it("stays out of the browser entry", () => {
    expect(browser).not.toHaveProperty("JwtVerifier");
  });

  it("verifies a valid ES256 token and returns claims", async () => {
    const { sign, fetch } = await withKeys();
    const token = await sign({
      sub: "user-1",
      aud: "app-123",
      scopes: ["session:read_own"],
    });

    const verifier = new JwtVerifier({ baseUrl: BASE, issuer: ISSUER, fetch });
    const claims = await verifier.verify(token, "app-123");

    expect(claims.sub).toBe("user-1");
    expect(claims.scopes).toContain("session:read_own");
  });

  it("rejects a token with the wrong audience", async () => {
    const { sign, fetch } = await withKeys();
    const token = await sign({ sub: "user-1", aud: "app-123" });

    const verifier = new JwtVerifier({ baseUrl: BASE, issuer: ISSUER, fetch });
    await expect(verifier.verify(token, "other-app")).rejects.toThrow();
  });

  it("rejects an expired token", async () => {
    const { sign, fetch } = await withKeys();
    const token = await sign({ sub: "user-1", aud: "app-123" }, { exp: "-1m" });

    const verifier = new JwtVerifier({ baseUrl: BASE, issuer: ISSUER, fetch });
    await expect(verifier.verify(token, "app-123")).rejects.toThrow();
  });

  it("decodeClaims reads claims without verifying", async () => {
    const { sign } = await withKeys();
    const token = await sign({ sub: "user-9", aud: "app-123" });

    expect(decodeClaims(token).sub).toBe("user-9");
  });
});

/** A JWKS endpoint whose keys and health the test controls, on a clock the
 *  test moves. */
async function endpoint(opts: Partial<VerifyOptions> = {}) {
  const keys: JWK[] = [];
  const state = { hits: 0, reply: "ok" as "ok" | "down" | "hang" | "empty" };
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);

  const addKey = async (kid: string, published = true) => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    if (published) keys.push({ ...(await exportJWK(publicKey)), kid, alg: "ES256" });
    return (aud = "app-123") =>
      new SignJWT({ sub: "user-1", aud })
        .setProtectedHeader({ alg: "ES256", kid })
        .setIssuer(ISSUER)
        .setExpirationTime("5m")
        .sign(privateKey);
  };
  const fetch = (async () => {
    state.hits++;
    if (state.reply === "hang") return new Promise(() => {});
    if (state.reply === "down") return new Response("", { status: 503 });
    return new Response(JSON.stringify({ keys: state.reply === "empty" ? [] : keys }));
  }) as unknown as FetchLike;

  const sign = await addKey("k1");
  const verifier = new JwtVerifier({ baseUrl: BASE, audience: "app-123", fetch, ...opts });
  return {
    state,
    verifier,
    fetch,
    sign,
    addKey,
    at: (sec: number) => clock.mockReturnValue(start + sec * 1000),
  };
}

const HOUR = 3600;

describe("JWKS fetching", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shares one request between concurrent cold verifications", async () => {
    const { state, verifier, sign } = await endpoint();
    const token = await sign();

    await Promise.all(Array.from({ length: 20 }, () => verifier.verify(token)));

    expect(state.hits).toBe(1);
  });

  it("does not let unknown kids trigger a request each", async () => {
    const { state, verifier, sign, addKey, at } = await endpoint();
    await verifier.verify(await sign());
    const forged = await (await addKey("made-up", false))();
    const attack = () =>
      Promise.allSettled(Array.from({ length: 50 }, () => verifier.verify(forged)));

    at(10);
    await attack();
    expect(state.hits).toBe(1);

    at(31);
    expect((await attack()).every((r) => r.status === "rejected")).toBe(true);
    expect(state.hits).toBe(2);
  });

  it("accepts a rotated key once the cooldown is over", async () => {
    const { verifier, sign, addKey, at } = await endpoint();
    await verifier.verify(await sign());
    const rotated = await (await addKey("k2"))();

    await expect(verifier.verify(rotated)).rejects.toMatchObject({
      code: "ERR_JWKS_NO_MATCHING_KEY",
    });
    at(31);
    const claims = await Promise.all([verifier.verify(rotated), verifier.verify(rotated)]);

    expect(claims.map((c) => c.sub)).toEqual(["user-1", "user-1"]);
  });

  it("keeps verifying with the last keys while the Core is down", async () => {
    const { state, verifier, sign, at } = await endpoint();
    const token = await sign();
    await verifier.verify(token);
    state.reply = "down";

    at(HOUR + 1);
    await verifier.verify(token);
    await verifier.verify(token);
    expect(state.hits).toBe(2);

    at(26 * HOUR);
    await expect(verifier.verify(token)).rejects.toThrow(/503/);
  });

  it("does not take an answer without keys for the keys", async () => {
    const { state, verifier, sign, at } = await endpoint();
    const token = await sign();
    state.reply = "empty";
    await expect(verifier.verify(token)).rejects.toThrow(/no keys/);
    state.reply = "ok";
    await verifier.verify(token);
    state.reply = "empty";

    at(HOUR + 1);
    expect((await verifier.verify(token)).sub).toBe("user-1");
  });

  it("gives up on a request that never answers", async () => {
    const { state, verifier, sign } = await endpoint({ fetchTimeoutSec: 0.02 });
    state.reply = "hang";

    await expect(verifier.verify(await sign())).rejects.toThrow(/timed out/);
  });
});

describe("audience", () => {
  afterEach(() => vi.restoreAllMocks());

  it("defaults to the server client's own app", async () => {
    const { fetch, sign } = await endpoint();
    const server = new GatewardServer({ baseUrl: BASE, apiKey: "k", appId: "app-123", fetch });

    expect((await server.verifyToken(await sign())).sub).toBe("user-1");
    await expect(server.verifyToken(await sign("other-app"))).rejects.toMatchObject({
      claim: "aud",
    });
  });

  it("is checked with the keys and the patience the server client was given", async () => {
    const { fetch, sign, at } = await endpoint();
    const urls: string[] = [];
    const server = new GatewardServer({
      baseUrl: "https://inside.test",
      apiKey: "k",
      appId: "app-123",
      fetch: (url, init) => {
        urls.push(String(url));
        return fetch(url, init);
      },
      verify: { jwksUrl: "https://cdn.test/keys.json", cacheMaxAgeSec: 60, clockToleranceSec: 0 },
    });
    const token = await sign();
    await server.verifyToken(token);
    at(59);
    await server.verifyToken(token);
    expect(urls).toEqual(["https://cdn.test/keys.json"]);
    at(61);
    await server.verifyToken(token);
    expect(urls).toHaveLength(2);
  });

  it("is required when there is no app to default to", async () => {
    const { fetch, sign } = await endpoint();
    const server = new GatewardServer({ baseUrl: BASE, apiKey: "k", fetch });

    await expect(server.verifyToken(await sign())).rejects.toThrow(/no audience/);
    await expect(server.verifyToken(await sign(), "")).rejects.toThrow(/no audience/);
  });

  it("never falls back to the default when the one given is empty", async () => {
    const { verifier, sign } = await endpoint();
    const token = await sign();

    for (const empty of ["", []]) {
      await expect(verifier.verify(token, empty)).rejects.toThrow(/no audience/);
      await expect(verifier.verify(token, { audience: empty })).rejects.toThrow(/no audience/);
    }
  });

  it("accepts a list for a backend that serves several apps", async () => {
    const { verifier, sign } = await endpoint();
    const apps = ["app-123", "app-456"];

    expect((await verifier.verify(await sign("app-456"), apps)).sub).toBe("user-1");
    await expect(verifier.verify(await sign("app-789"), apps)).rejects.toThrow();
  });
});

describe("requireMfa", () => {
  const setup = async () => {
    const { sign, fetch } = await withKeys();
    const server = new GatewardServer({ baseUrl: BASE, apiKey: "k", appId: "app-123", fetch });
    const token = (amr?: unknown, aud = "app-123") =>
      sign({ sub: "user-1", aud, ...(amr !== undefined ? { amr } : {}) });
    return { server, token };
  };

  it("accepts a session that used a second factor", async () => {
    const { server, token } = await setup();

    const claims = await server.verifyToken(await token(["pwd", "otp", "mfa"]), { requireMfa: true });

    expect(claims.amr).toEqual(["pwd", "otp", "mfa"]);
  });

  it.each([
    ["only the password", ["pwd"]],
    ["no amr, from an older Core", undefined],
    ["an empty amr", []],
    ["an amr that is not a list", "pwd mfa"],
  ])("rejects a token with %s", async (_name, amr) => {
    const { server, token } = await setup();
    const signed = await token(amr);

    await expect(server.verifyToken(signed, { requireMfa: true })).rejects.toMatchObject({
      code: "ERR_JWT_CLAIM_VALIDATION_FAILED",
      claim: "amr",
    });
    expect((await server.verifyToken(signed)).sub).toBe("user-1");
  });

  it("still checks the audience, by default or the one given", async () => {
    const { server, token } = await setup();
    const foreign = await token(["pwd", "mfa"], "other-app");

    await expect(server.verifyToken(foreign, { requireMfa: true })).rejects.toMatchObject({ claim: "aud" });
    const claims = await server.verifyToken(foreign, { audience: "other-app", requireMfa: true });
    expect(claims.sub).toBe("user-1");
  });
});
