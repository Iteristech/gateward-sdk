import { createLocalJWKSet, type JSONWebKeySet } from "jose";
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
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Raced as well as aborted: a custom fetch may ignore the signal.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`timed out fetching JWKS from ${this.opts.url}`));
        abort.abort();
      }, this.opts.timeoutMs);
    });
    try {
      return await Promise.race([this.request(abort.signal), timeout]);
    } catch (err) {
      const known = this.lastKnown();
      if (known) return known;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(signal: AbortSignal): Promise<KeySet> {
    // Detached on purpose: browsers reject `fetch` called as a method.
    const { fetch, url } = this.opts;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`failed to fetch JWKS (${res.status}) from ${url}`);
    const keySet = createLocalJWKSet((await res.json()) as JSONWebKeySet);
    this.cached = { keySet, fetchedAt: Date.now() };
    return keySet;
  }
}
