import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { withDeadline } from "../core/deadline.js";
import type { FetchLike } from "../core/types.js";

export type KeySet = ReturnType<typeof createLocalJWKSet>;

export interface JwksCacheOptions {
  url: string;
  fetch: FetchLike;
  maxAgeMs: number;
  cooldownMs: number;
  timeoutMs: number;
  staleIfErrorMs: number;
}

/** The Core's public keys, fetched at most once per cooldown however many
 *  tokens arrive, and kept through an outage. See docs/ARCHITECTURE/VERIFY.md. */
export class JwksCache {
  private cached: { keySet: KeySet; fetchedAt: number } | null = null;
  private inFlight: Promise<KeySet> | null = null;
  private lastTryAt = -Infinity;

  constructor(private readonly opts: JwksCacheOptions) {}

  async get(): Promise<KeySet> {
    return this.youngerThan(this.opts.maxAgeMs) ?? this.load();
  }

  /** A set that replaces `used`, or `null` if there is none to be had yet. */
  async newerThan(used: KeySet): Promise<KeySet | null> {
    const keySet =
      this.cached && this.cached.keySet !== used
        ? this.cached.keySet
        : await this.load();
    return keySet === used ? null : keySet;
  }

  private load(): Promise<KeySet> {
    if (this.inFlight) return this.inFlight;
    const known = this.lastKnown();
    if (known && Date.now() - this.lastTryAt < this.opts.cooldownMs) {
      return Promise.resolve(known);
    }
    this.lastTryAt = Date.now();
    this.inFlight = this.download().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private lastKnown(): KeySet | null {
    return this.youngerThan(this.opts.maxAgeMs + this.opts.staleIfErrorMs);
  }

  private youngerThan(ageMs: number): KeySet | null {
    const { cached } = this;
    return cached && Date.now() - cached.fetchedAt < ageMs ? cached.keySet : null;
  }

  private async download(): Promise<KeySet> {
    try {
      return await withDeadline(
        `fetching JWKS from ${this.opts.url}`,
        (signal) => this.request(signal),
        this.opts.timeoutMs,
      );
    } catch (err) {
      const known = this.lastKnown();
      if (known) return known;
      throw err;
    }
  }

  private async request(signal: AbortSignal | undefined): Promise<KeySet> {
    // Detached on purpose: browsers reject `fetch` called as a method.
    const { fetch, url } = this.opts;
    const res = await fetch(url, signal ? { signal } : {});
    if (!res.ok) throw new Error(`failed to fetch JWKS (${res.status}) from ${url}`);
    const jwks = (await res.json()) as JSONWebKeySet;
    // Kept as an answer, it would refuse every token until it expired.
    if (jwks?.keys?.length === 0) throw new Error(`no keys in the JWKS from ${url}`);
    const keySet = createLocalJWKSet(jwks);
    this.cached = { keySet, fetchedAt: Date.now() };
    return keySet;
  }
}
