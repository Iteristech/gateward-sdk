import type { HttpClient } from "./http.js";
import { createAuthedFetch, type AuthedFetchOptions } from "./authed-fetch.js";
import { GatewardError } from "./errors.js";
import {
  AuthStateEmitter,
  type AuthEvent,
  type AuthStateListener,
} from "./events.js";
import { MemoryStorage, type TokenStorage, type TokenSet } from "./storage.js";
import { withTabLock } from "./tab-lock.js";
import { decodeClaims } from "../jwt/decode.js";
import type {
  FetchLike,
  GatewardClaims,
  GatewardUser,
  MfaConfirmation,
  MfaEnrollment,
  MfaStatus,
  TokenResponse,
} from "./types.js";

export interface SessionOptions {
  /** Token persistence (default {@link MemoryStorage}). */
  storage?: TokenStorage;
  /** Refresh this many seconds before the access token expires (default 30). */
  refreshSkewSec?: number;
  /** Follow sign-in/out from other tabs when the storage supports it
   *  (default `true`). */
  syncTabs?: boolean;
}

export interface LogoutOptions {
  /** Called after the local session is gone when the server could not be told
   *  to end it (offline, 5xx): it stays active there until it expires. */
  onRevokeError?: (error: Error) => void;
}

export interface EnrollMfaOptions {
  /** From {@link MfaRequiredError}, to enroll in the middle of a sign-in. */
  mfaToken?: string;
  /** Without `mfaToken`: the signed-in user's password, if they have one. */
  password?: string;
}

/** How long a 401 waits for the tab that won the race to store its pair, when
 *  no lock kept both from refreshing. */
const RACE_SETTLE_MS = 500;

/** Short enough to ask twice within the 30 s the Core repeats an answer. */
const REFRESH_TIMEOUT_MS = 20_000;

/** Shared token lifecycle for every authenticated client: persistence,
 *  single-flight refresh, logout, and a 401-retrying authed request.
 *  Design notes in docs/ARCHITECTURE/SESSION.md. */
export abstract class AuthSession {
  protected readonly http: HttpClient;
  private readonly storage: TokenStorage;
  private readonly refreshSkewSec: number;
  /** Single-flight guard so concurrent calls trigger at most one refresh. */
  private refreshInFlight: Promise<TokenSet> | null = null;
  private readonly emitter = new AuthStateEmitter();
  private cachedUser: GatewardUser | null = null;
  private userInFlight: Promise<GatewardUser> | null = null;
  /** Changes with the person: an answer about the previous one is not kept. */
  private owner = {};
  /** A renewed pair the storage did not take, and the spent one it still holds. */
  private unsaved: { tokens: TokenSet; spent: string } | null = null;
  private signingOut = false;

  private unsubscribeStorage: (() => void) | null = null;

  protected constructor(http: HttpClient, opts: SessionOptions = {}) {
    this.http = http;
    this.storage = opts.storage ?? new MemoryStorage();
    this.refreshSkewSec = opts.refreshSkewSec ?? 30;
    if (opts.syncTabs !== false) this.watchTabs();
  }

  /** Stop following other tabs. Only needed if the client outlives its use. */
  dispose(): void {
    this.unsubscribeStorage?.();
    this.unsubscribeStorage = null;
  }

  /** Follow other tabs again after {@link dispose}. Safe to call twice. */
  watchTabs(): void {
    this.unsubscribeStorage ??=
      this.storage.subscribe?.((tokens, previous) => {
        if (!tokens) {
          this.dropUser();
          this.emitter.emit({ event: "signed_out", tokens: null });
        } else if (
          !previous ||
          claimDiffers(tokens.accessToken, previous.accessToken, "sub")
        ) {
          this.dropUser();
          this.emitter.emit({ event: "signed_in", tokens });
        } else if (tokens.refreshToken !== previous.refreshToken) {
          this.emitter.emit({ event: "token_refreshed", tokens });
        }
      }) ?? null;
  }

  /** Subscribe to session transitions; returns an unsubscribe. Bind forced
   *  logout to `session_expired`. */
  onAuthStateChange(listener: AuthStateListener): () => void {
    return this.emitter.subscribe(listener);
  }

  /** Revoke the current session server-side and clear stored tokens, renewing
   *  an expired access token first. Always ends the local session and never
   *  rejects because of the server: pass `onRevokeError` to hear about it. */
  async logout(opts: LogoutOptions = {}): Promise<void> {
    const ending = await this.stored();
    let failure: unknown;
    this.signingOut = true;
    try {
      if (ending) await this.authedRequest<void>("POST", "/v1/auth/logout");
    } catch (err) {
      failure = err;
    } finally {
      this.signingOut = false;
    }

    const left = await this.stored();
    if (!ending || !left || !isOtherSession(ending, left.accessToken)) {
      await this.storage.clear();
      this.forget("signed_out");
    }
    // Nothing left means the refresh was refused: the server had already
    // ended the session.
    if (failure && left) {
      opts.onRevokeError?.(
        failure instanceof Error ? failure : new Error(String(failure)),
      );
    }
  }

  /** The caller's identity (`GET /v1/auth/me`). Cached for the session;
   *  `{ force: true }` refetches. Concurrent calls share one request. */
  async getUser(opts: { force?: boolean } = {}): Promise<GatewardUser> {
    if (!opts.force && this.cachedUser) return this.cachedUser;
    if (!opts.force && this.userInFlight) return this.userInFlight;

    const request = this.authedRequest<GatewardUser>("GET", "/v1/auth/me");
    this.userInFlight = request;
    try {
      const user = await request;
      if (this.userInFlight === request) this.cachedUser = user;
      return user;
    } finally {
      if (this.userInFlight === request) this.userInFlight = null;
    }
  }

  /** A `fetch` bound to this session, for calling your own API. Scope it with
   *  `{ origins }` unless it only ever reaches your backend. */
  createFetch(opts: AuthedFetchOptions = {}): FetchLike {
    return createAuthedFetch(this, opts);
  }

  /** Shallow-merge into the caller's own profile metadata (`PATCH
   *  /v1/auth/me`, scope `users:write_own`). Refreshes the cached user. */
  async updateProfile(
    metadata: Record<string, unknown>,
  ): Promise<GatewardUser> {
    const { owner } = this;
    const user = await this.authedRequest<GatewardUser>(
      "PATCH",
      "/v1/auth/me",
      { body: { metadata } },
    );
    if (owner === this.owner) {
      this.cachedUser = user;
      // A read that began before the change would bring back what it was.
      this.userInFlight = null;
    }
    return user;
  }

  /** Finish a sign-in that threw {@link EmailCodeRequiredError}, with the six
   *  digits of the email. 400 is a wrong code, the same `confirmToken` still
   *  works; 401 means it expired, so go back to the password. It throws
   *  {@link MfaRequiredError} when the app also requires a second factor. */
  async confirmLogin(confirmToken: string, code: string): Promise<TokenSet> {
    const tokens = await this.http.request<TokenResponse>(
      "POST",
      "/v1/auth/login/code",
      { body: { confirm_token: confirmToken, code } },
    );
    return this.persist(tokens);
  }

  /** Finish a sign-in that threw {@link MfaRequiredError}. `code`: six digits
   *  from the app, or a recovery code. 400 is a wrong code, the same `mfaToken`
   *  still works; 401 means it expired, so go back to the password. */
  async verifyMfa(mfaToken: string, code: string): Promise<TokenSet> {
    const tokens = await this.http.request<TokenResponse>(
      "POST",
      "/v1/auth/mfa/verify",
      { body: { mfa_token: mfaToken, code } },
    );
    return this.persist(tokens);
  }

  /** The secret to add to an authenticator app. It protects nothing until
   *  {@link confirmMfa}. */
  async enrollMfa(opts: EnrollMfaOptions = {}): Promise<MfaEnrollment> {
    const { mfaToken, password } = opts;
    const path = "/v1/auth/mfa/enroll";
    if (mfaToken !== undefined) {
      return this.http.request("POST", path, { body: { mfa_token: mfaToken } });
    }
    return this.authedRequest("POST", path, {
      retryOn401: false,
      body: password !== undefined ? { password } : {},
    });
  }

  /** Turn the second factor on with a code from the app. Resolves to the
   *  recovery codes, never shown again. With `mfaToken` it also finishes that
   *  sign-in and stores the session. */
  async confirmMfa(
    code: string,
    opts: Pick<EnrollMfaOptions, "mfaToken"> = {},
  ): Promise<string[]> {
    const { mfaToken } = opts;
    const path = "/v1/auth/mfa/confirm";
    if (mfaToken !== undefined) {
      const done = await this.http.request<MfaConfirmation>("POST", path, {
        body: { code, mfa_token: mfaToken },
      });
      if (done.session) await this.persist(done.session);
      return done.recovery_codes;
    }
    const done = await this.authedRequest<MfaConfirmation>("POST", path, {
      body: { code },
    });
    // `amr` gains `mfa` only on refresh. If that fails the codes must still
    // get out: there is no second chance to read them.
    await this.refresh().catch(() => {});
    return done.recovery_codes;
  }

  /** The caller's own second factor, and what the app asks for. */
  getMfaStatus(): Promise<MfaStatus> {
    return this.authedRequest<MfaStatus>("GET", "/v1/auth/mfa");
  }

  /** Ten new recovery codes; the old ones stop working. `code` as in
   *  {@link verifyMfa}. */
  async replaceRecoveryCodes(code: string): Promise<string[]> {
    const res = await this.authedRequest<{ recovery_codes: string[] }>(
      "POST",
      "/v1/auth/mfa/recovery-codes",
      { body: { code } },
    );
    return res.recovery_codes;
  }

  /** Turn the second factor off. `code` as in {@link verifyMfa}. 403 when the
   *  app requires one. */
  async disableMfa(code: string): Promise<void> {
    await this.authedRequest<void>("POST", "/v1/auth/mfa/disable", {
      body: { code },
    });
  }

  /** Drop the local session as if the server had ended it. */
  protected async forgetLocalSession(): Promise<void> {
    await this.storage.clear();
    this.forget("signed_out");
  }

  /** Claims of the current access token, decoded locally. NOT verified — UI
   *  hints only; a backend uses `GatewardServer.verifyToken`. */
  async getClaims(): Promise<GatewardClaims> {
    return decodeClaims(await this.getAccessToken());
  }

  /** Force a refresh using the stored refresh token, rotating both tokens. */
  refresh(): Promise<TokenSet> {
    return this.runRefresh();
  }

  /** Refresh after a 401, unless the stored pair already rotated since
   *  `usedAccessToken` was read. Rejects if another user signed in meanwhile,
   *  so their token never replays this user's request. */
  async refreshIfStale(usedAccessToken: string): Promise<TokenSet> {
    const current = await this.stored();
    const next =
      current && current.accessToken !== usedAccessToken
        ? current
        : await this.runRefresh();
    if (claimDiffers(usedAccessToken, next.accessToken, "sub")) {
      throw new GatewardError("another user signed in meanwhile", 401);
    }
    return next;
  }

  /** A valid access token, refreshing first if it is missing/near expiry.
   *  Throws {@link GatewardError} (401) when there is no session. */
  async getAccessToken(): Promise<string> {
    const current = await this.stored();
    if (!current) throw notAuthenticated();
    if (this.isExpiring(current)) {
      return (await this.runRefresh()).accessToken;
    }
    return current.accessToken;
  }

  /** Fetch against the Core with the current bearer token, auto-refreshing
   *  once on a 401. Reusable for any endpoint the session is scoped to. */
  async authedRequest<T>(
    method: string,
    path: string,
    opts: {
      body?: unknown;
      query?: Record<string, unknown>;
      /** Cancels the request and its retries: it rejects with an `AbortError`. */
      signal?: AbortSignal;
      /** Skip the refresh-and-retry. Required on endpoints where a 401 also
       *  means "wrong password" — retrying can't tell the two apart and would
       *  replay the attempt against the rate limit. */
      retryOn401?: boolean;
    } = {},
  ): Promise<T> {
    const { retryOn401 = true, ...rest } = opts;
    return this.withToken(
      (bearer) => this.http.request<T>(method, path, { ...rest, bearer }),
      retryOn401,
    );
  }

  /** Runs `call` with the access token, and once more with a new one after a 401. */
  protected async withToken<T>(
    call: (bearer: string) => Promise<T>,
    retryOn401 = true,
  ): Promise<T> {
    const token = await this.getAccessToken();
    try {
      return await call(token);
    } catch (err) {
      if (!retryOn401 || !isUnauthorized(err)) throw err;
      return call((await this.refreshIfStale(token)).accessToken);
    }
  }

  /** Persist a fresh token pair (called by subclass login methods). */
  protected async persist(
    tokens: TokenResponse,
    event: AuthEvent = "signed_in",
  ): Promise<TokenSet> {
    const set: TokenSet = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: expiryOf(tokens),
    };
    await this.save(set, event);
    // A login can be a different user; a refresh never is.
    if (event !== "token_refreshed") this.dropUser();
    this.emitter.emit({ event, tokens: set });
    return set;
  }

  /** The Core already spent the old refresh token, so a full or blocked storage
   *  must not lose the new pair. A sign-in that can't be stored does fail. */
  private async save(tokens: TokenSet, event: AuthEvent): Promise<void> {
    try {
      await this.storage.set(tokens);
      this.unsaved = null;
    } catch (err) {
      if (event !== "token_refreshed") throw err;
      const spent = (await this.storage.get())?.refreshToken;
      if (!spent) throw err;
      this.unsaved = { tokens, spent };
    }
  }

  /** What is stored, or the newer pair it could not take. What another tab wrote wins. */
  private async stored(): Promise<TokenSet | null> {
    const kept = await this.storage.get();
    const { unsaved } = this;
    return unsaved && kept?.refreshToken === unsaved.spent ? unsaved.tokens : kept;
  }

  /** Drop every trace of the session locally and announce it. */
  private forget(event: Extract<AuthEvent, "signed_out" | "session_expired">) {
    this.unsaved = null;
    this.dropUser();
    this.emitter.emit({ event, tokens: null });
  }

  /** Also disowns a request in flight, or its late answer would be cached for
   *  whoever signed in after it. */
  protected dropUser(): void {
    this.cachedUser = null;
    this.userInFlight = null;
    this.owner = {};
  }

  private isExpiring(tokens: TokenSet): boolean {
    const now = Math.floor(Date.now() / 1000);
    return tokens.expiresAt - now <= this.refreshSkewSec;
  }

  private runRefresh(): Promise<TokenSet> {
    // Coalesce concurrent refreshes onto one in-flight request.
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.doRefresh().finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  private async doRefresh(): Promise<TokenSet> {
    const before = await this.stored();
    if (!before) throw notAuthenticated();
    return withTabLock(this.storage.lockName, (exclusive) =>
      this.rotate(before, exclusive),
    );
  }

  /** The stored pair is read again before sending, before dropping the session
   *  and before saving: another tab may have changed it at any of those points. */
  private async rotate(before: TokenSet, exclusive: boolean): Promise<TokenSet> {
    const current = await this.stored();
    if (!current) throw notAuthenticated();
    if (current.refreshToken !== before.refreshToken) return current;

    let tokens: TokenResponse;
    try {
      tokens = await this.requestRefresh(current.refreshToken);
    } catch (err) {
      const dead = isUnauthorized(err);
      if (dead && !exclusive) await new Promise((r) => setTimeout(r, RACE_SETTLE_MS));
      const latest = await this.stored();
      if (latest && latest.refreshToken !== current.refreshToken) return latest;
      if (!latest) throw notAuthenticated();
      if (!dead) throw err;
      // Dead refresh token: drop the session and say so, or the UI keeps
      // rendering an authenticated shell over nothing.
      await this.storage.clear();
      if (!this.signingOut) this.forget("session_expired");
      throw err;
    }

    const latest = await this.stored();
    if (!latest) throw notAuthenticated();
    if (isOtherSession(latest, tokens.access_token)) return latest;
    return this.persist(tokens, "token_refreshed");
  }

  /** The Core may have rotated and only the answer got lost. It repeats that answer for 30 s;
   *  later, or once another tab moved on, the old token looks stolen and ends the session. */
  private async requestRefresh(refreshToken: string): Promise<TokenResponse> {
    const ask = () =>
      this.http.request<TokenResponse>("POST", "/v1/auth/refresh", {
        body: { refresh_token: refreshToken },
        timeoutMs: REFRESH_TIMEOUT_MS,
      });
    try {
      return await ask();
    } catch (err) {
      if (!isAnswerLost(err)) throw err;
      if ((await this.stored())?.refreshToken !== refreshToken) throw err;
      return ask();
    }
  }
}

function notAuthenticated(): GatewardError {
  return new GatewardError("not authenticated — log in first", 401);
}

function isUnauthorized(err: unknown): boolean {
  return err instanceof GatewardError && err.status === 401;
}

function isAnswerLost(err: unknown): boolean {
  return err instanceof GatewardError && [0, 502, 503, 504].includes(err.status);
}

/** True only when both tokens carry the claim and the values differ. */
function claimDiffers(a: string, b: string, claim: "sub" | "session_id"): boolean {
  try {
    const [x, y] = [decodeClaims(a)[claim], decodeClaims(b)[claim]];
    return x !== undefined && y !== undefined && x !== y;
  } catch {
    return false;
  }
}

function isOtherSession(stored: TokenSet, accessToken: string): boolean {
  return claimDiffers(stored.accessToken, accessToken, "session_id");
}

/** Counted from receipt on this device's own clock: the token's `exp` is the
 *  server's, so a clock running fast would see every token as expired. */
function expiryOf(tokens: TokenResponse): number {
  return Math.floor(Date.now() / 1000) + tokens.expires_in;
}
