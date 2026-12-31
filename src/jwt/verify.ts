import { decodeJwt, errors, jwtVerify } from "jose";
import type { FetchLike, GatewardClaims } from "../core/types.js";
import { JwksCache, type KeySet } from "./jwks.js";

export interface VerifyOptions {
  /** Base URL of the Core; the JWKS is fetched from
   *  `${baseUrl}/.well-known/jwks.json`. Either this or `jwksUrl` is required. */
  baseUrl?: string;
  /** Explicit JWKS URL (overrides `baseUrl`). */
  jwksUrl?: string;
  /** Expected `iss`: the Core's `JWT_ISSUER`. Unchecked when omitted. */
  issuer?: string;
  /** Expected `aud` — the app id (any of them, for a list), or
   *  `gateward:platform` for admin tokens. Required here or in each `verify`. */
  audience?: string | string[];
  /** Clock skew tolerance in seconds (default 5). */
  clockToleranceSec?: number;
  /** Cache the fetched JWKS this long, in seconds (default 3600 — matches the
   *  Core's `Cache-Control`). A key rotation is picked up before this via a
   *  refetch on an unknown `kid`. */
  cacheMaxAgeSec?: number;
  /** Least time between JWKS requests once keys are cached, in seconds
   *  (default 30), so tokens with made-up `kid`s can't flood the Core. */
  refetchCooldownSec?: number;
  /** Give up on a JWKS request after this many seconds (default 5). */
  fetchTimeoutSec?: number;
  /** Keep verifying with the last keys this many seconds past
   *  `cacheMaxAgeSec` while the Core can't be reached (default 86400). */
  staleIfErrorSec?: number;
  /** Custom fetch for the JWKS request (tests, non-global-fetch runtimes). */
  fetch?: FetchLike;
}

export interface VerifyTokenOptions {
  /** Same as passing the audience directly. */
  audience?: string | string[];
  /** Only accept a session that used a second factor (`mfa` in `amr`). A token
   *  without `amr` is rejected too. The error thrown has `claim: "amr"`. */
  requireMfa?: boolean;
}

/** Reusable local ES256 verifier over a cached JWKS. Any {@link FetchLike}
 *  works. See docs/ARCHITECTURE/VERIFY.md. */
export class JwtVerifier {
  private readonly issuer: string | undefined;
  private readonly audience: string | string[] | undefined;
  private readonly clockToleranceSec: number;
  private readonly jwks: JwksCache;

  constructor(opts: VerifyOptions) {
    this.issuer = opts.issuer;
    this.audience = opts.audience;
    this.clockToleranceSec = opts.clockToleranceSec ?? 5;
    const fetch = opts.fetch ?? globalThis.fetch;
    if (!fetch) {
      throw new Error("no fetch available — pass `fetch` in VerifyOptions");
    }
    this.jwks = new JwksCache({
      url: opts.jwksUrl ?? jwksUrlFor(opts.baseUrl),
      fetch,
      maxAgeMs: (opts.cacheMaxAgeSec ?? 3600) * 1000,
      cooldownMs: (opts.refetchCooldownSec ?? 30) * 1000,
      timeoutMs: (opts.fetchTimeoutSec ?? 5) * 1000,
      staleIfErrorMs: (opts.staleIfErrorSec ?? 86_400) * 1000,
    });
  }

  /** Verifies signature, expiry and audience (and issuer when configured)
   *  against the cached JWKS. Throws (jose error) on any failure, and when
   *  neither `audience` nor the constructor default says who the token is for. */
  async verify(
    token: string,
    expect: string | string[] | VerifyTokenOptions = {},
  ): Promise<GatewardClaims> {
    const { audience, requireMfa } = asOptions(expect);
    // An empty one was meant to say something: it never falls back to the default.
    const expected = audience ?? this.audience;
    if (!expected?.length) {
      throw new Error(
        "no audience to verify against: pass one, or configure the app id. " +
          "Without it a token issued for any other app would be accepted",
      );
    }
    const claims = await this.verifyRotating(token, expected);
    if (requireMfa && !usedSecondFactor(claims)) {
      throw new errors.JWTClaimValidationFailed(
        "a second factor is required",
        { ...claims },
        "amr",
        "check_failed",
      );
    }
    return claims;
  }

  private async verifyRotating(
    token: string,
    audience: string | string[],
  ): Promise<GatewardClaims> {
    const keySet = await this.jwks.get();
    try {
      return await this.verifyWith(token, audience, keySet);
    } catch (err) {
      const rotated = isUnknownKey(err) && (await this.jwks.newerThan(keySet));
      if (!rotated) throw err;
      return this.verifyWith(token, audience, rotated);
    }
  }

  private async verifyWith(
    token: string,
    audience: string | string[],
    keySet: KeySet,
  ): Promise<GatewardClaims> {
    const { payload } = await jwtVerify(token, keySet, {
      algorithms: ["ES256"],
      clockTolerance: this.clockToleranceSec,
      audience,
      ...(this.issuer ? { issuer: this.issuer } : {}),
    });
    return payload as unknown as GatewardClaims;
  }
}

/** Decode claims WITHOUT verifying — never trust these for authorization.
 *  Used internally to read `exp` for refresh scheduling. */
export function decodeClaims(token: string): GatewardClaims {
  return decodeJwt(token) as unknown as GatewardClaims;
}

function asOptions(
  expect: string | string[] | VerifyTokenOptions,
): VerifyTokenOptions {
  return typeof expect === "string" || Array.isArray(expect)
    ? { audience: expect }
    : expect;
}

/** `amr` is checked as a list: on a string, `includes` matches substrings. */
function usedSecondFactor({ amr }: GatewardClaims): boolean {
  return Array.isArray(amr) && amr.includes("mfa");
}

function isUnknownKey(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ERR_JWKS_NO_MATCHING_KEY"
  );
}

function jwksUrlFor(baseUrl: string | undefined): string {
  if (!baseUrl) throw new Error("verify requires `baseUrl` or `jwksUrl`");
  return baseUrl.replace(/\/+$/, "") + "/.well-known/jwks.json";
}
