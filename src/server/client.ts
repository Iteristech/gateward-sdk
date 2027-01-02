import { HttpClient, type RequestHooks, type RetryOptions } from "../core/http.js";
import type { FetchLike } from "../core/types.js";
import type { VerifyOptions } from "../jwt/verify.js";

export interface GatewardServerOptions {
  /** `https:`, since the key travels in every request. */
  baseUrl: string;
  /** Take an `http:` address that is not this machine, such as a container on
   *  the same private network. Off: the constructor throws. */
  allowHttp?: boolean;
  /** Service-account API key, sent as `X-API-Key`. */
  apiKey: string;
  /** App id, sent as `X-Gateward-App-Id` when set, and the audience
   *  `verifyToken` expects by default. */
  appId?: string;
  /** Observability hooks (onRequest/onResponse/onError/onRetry). */
  hooks?: RequestHooks;
  /** Automatic retry (idempotency-aware). `true` for defaults. */
  retry?: RetryOptions | boolean;
  /** Give up on each attempt after this many milliseconds (65 000 by default,
   *  just past what the Core gives itself; `0` for no limit). It throws a
   *  {@link GatewardError} with status 0. */
  timeoutMs?: number;
  /** Custom fetch (defaults to global `fetch`). */
  fetch?: FetchLike;
  /** Expected token issuer for `verifyToken`: the Core's
   *  `JWT_ISSUER`. Not assumed from `baseUrl`, since they can differ. */
  issuer?: string;
  /** How `verifyToken` gets and keeps the public keys. */
  verify?: Pick<
    VerifyOptions,
    | "jwksUrl"
    | "clockToleranceSec"
    | "cacheMaxAgeSec"
    | "refetchCooldownSec"
    | "fetchTimeoutSec"
    | "staleIfErrorSec"
  >;
}

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/;

/** What every group of methods of `GatewardServer` needs: the API key and who to call. */
export abstract class ServerClient {
  protected readonly http: HttpClient;
  protected readonly auth: { readonly apiKey: string };

  constructor(opts: GatewardServerOptions) {
    const { protocol, hostname } = new URL(opts.baseUrl);
    if (protocol !== "https:" && !opts.allowHttp && !LOOPBACK.test(hostname)) {
      throw new Error(`baseUrl must be https, or the API key travels in the clear: ${hostname}`);
    }
    this.http = new HttpClient({
      baseUrl: opts.baseUrl,
      ...(opts.appId ? { appId: opts.appId } : {}),
      ...(opts.hooks ? { hooks: opts.hooks } : {}),
      ...(opts.retry !== undefined ? { retry: opts.retry } : {}),
      timeoutMs: opts.timeoutMs ?? 65_000,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    this.auth = { apiKey: opts.apiKey };
  }
}
