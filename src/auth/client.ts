import {
  HttpClient,
  type RequestHooks,
  type RetryOptions,
} from "../core/http.js";
import { tokenOrNull } from "../core/authed-fetch.js";
import type { OnCaptcha } from "../core/captcha.js";
import { resolveDeviceId } from "../core/device.js";
import { resolveTimezone } from "../core/timezone.js";
import {
  assertEnvironment,
  checkPassword,
  type AppEnvironment,
} from "../core/app-config.js";
import {
  getMember,
  listMembers,
  setMemberRole,
  type ListMembersQuery,
  type MemberPage,
} from "../core/members.js";
import {
  confirmWaitlist,
  joinWaitlist,
  type JoinWaitlistOptions,
} from "../core/access.js";
import { getForm, submitForm, type SubmitFormOptions } from "../core/forms.js";
import {
  confirmSubscription,
  subscribe,
  unsubscribe,
  type SubscribeOptions,
} from "../core/messaging.js";
import { route } from "../core/route.js";
import { AuthSession, type SessionOptions } from "../core/session.js";
import type { TokenSet } from "../core/storage.js";
import type {
  AppConfig,
  FetchLike,
  ForgotPasswordResponse,
  MembershipResponse,
  MembershipRole,
  MyApp,
  MySubscription,
  PublicForm,
  RegisterResponse,
  ResendVerificationEmailResponse,
  SessionSummary,
  TokenResponse,
} from "../core/types.js";

export interface GatewardAuthOptions extends SessionOptions {
  baseUrl: string;
  /** App id — sent as `X-Gateward-App-Id`, required for auth endpoints. */
  appId: string;
  /** Stable device id (`X-Gateward-Device-Id`). Defaults to a persisted,
   *  auto-generated id in the browser; pass one to control it. Set to `false`
   *  to disable sending it. */
  deviceId?: string | false;
  /** IANA timezone (`X-Gateward-Timezone`). Defaults to the runtime's detected
   *  zone; pass one to control it, or `false` to disable sending it. */
  timezone?: string | false;
  /** Observability hooks (onRequest/onResponse/onError/onRetry). */
  hooks?: RequestHooks;
  /** Automatic retry (idempotency-aware). `true` for defaults. */
  retry?: RetryOptions | boolean;
  /** Give up on each attempt after this many milliseconds (30 000 by default,
   *  `0` for no limit). It throws a {@link GatewardError} with status 0. */
  timeoutMs?: number;
  /** Draws the challenge when the app asks for one, e.g. `turnstile("#captcha")`.
   *  Without it those calls throw `CaptchaRequiredError`. */
  onCaptcha?: OnCaptcha;
  /** Custom fetch (defaults to global `fetch`). */
  fetch?: FetchLike;
  /** Refuse to register or log in unless the app runs in one of these
   *  environments. Catches a test build pointed at production before it
   *  creates real users. Call {@link GatewardAuth.ready} to check at boot. */
  expectEnvironment?: AppEnvironment | AppEnvironment[];
}

/** Browser/user-facing auth client: register, login, automatic refresh,
 *  logout, and the caller's own sessions. App-scoped — every request carries
 *  `X-Gateward-App-Id`. Token lifecycle comes from {@link AuthSession}. */
export class GatewardAuth extends AuthSession {
  private readonly appId: string;
  private readonly expectEnvironment:
    | AppEnvironment
    | AppEnvironment[]
    | undefined;
  private appConfig: AppConfig | null = null;
  private appConfigInFlight: Promise<AppConfig> | null = null;

  constructor(opts: GatewardAuthOptions) {
    const deviceId =
      opts.deviceId === false ? undefined : resolveDeviceId(opts.deviceId);
    const timezone =
      opts.timezone === false ? undefined : resolveTimezone(opts.timezone);
    super(
      new HttpClient({
        baseUrl: opts.baseUrl,
        appId: opts.appId,
        ...(deviceId ? { deviceId } : {}),
        ...(timezone ? { timezone } : {}),
        ...(opts.hooks ? { hooks: opts.hooks } : {}),
        ...(opts.retry !== undefined ? { retry: opts.retry } : {}),
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts.onCaptcha ? { onCaptcha: opts.onCaptcha } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      }),
      opts,
    );
    this.appId = opts.appId;
    this.expectEnvironment = opts.expectEnvironment;
  }

  /** The app's public config (`GET /v1/apps/current`): environment, whether
   *  register gates on email, and the password policy. Cached; the Core also
   *  caches it for 60s.
   *
   *  Served through the same Origin allowlist as everything else — a browser
   *  on an unregistered origin gets 403, not a config. */
  async getAppConfig(opts: { force?: boolean } = {}): Promise<AppConfig> {
    if (!opts.force && this.appConfig) return this.appConfig;
    if (!opts.force && this.appConfigInFlight) return this.appConfigInFlight;

    const request = this.http.request<AppConfig>("GET", "/v1/apps/current");
    this.appConfigInFlight = request;
    try {
      const config = await request;
      if (this.expectEnvironment) {
        assertEnvironment(config, this.expectEnvironment);
      }
      // A forced read may have started after this one: its answer is the newer.
      if (this.appConfigInFlight === request) this.appConfig = config;
      return config;
    } finally {
      if (this.appConfigInFlight === request) this.appConfigInFlight = null;
    }
  }

  /** Resolve the app config and run the environment guard. Await it at boot
   *  to fail on a misconfigured app id before any user can sign up. */
  async ready(): Promise<AppConfig> {
    return this.getAppConfig();
  }

  /** Check a password against this app's policy without a round-trip.
   *  Returns the failed rules, empty when it passes. A UX pre-check — the
   *  Core applies the same rules and is authoritative. */
  async validatePassword(password: string): Promise<string[]> {
    const { password_policy } = await this.getAppConfig();
    return checkPassword(password, password_policy);
  }

  /** No-op unless `expectEnvironment` is set, so apps that don't use the
   *  guard never pay the extra request. */
  private async guardEnvironment(): Promise<void> {
    if (this.expectEnvironment) await this.getAppConfig();
  }

  /** Members of this app. Requires `app:user_manage`, which only an
   *  `app_admin` token carries. */
  listMembers(query: ListMembersQuery = {}): Promise<MemberPage> {
    return this.withToken((bearer) =>
      listMembers(this.http, { bearer }, this.appId, query),
    );
  }

  /** One membership in this app. */
  getMember(userId: string): Promise<MembershipResponse> {
    return this.withToken((bearer) =>
      getMember(this.http, { bearer }, this.appId, userId),
    );
  }

  /** Promote or demote a member of this app. The Core refuses (409) to demote
   *  the last `app_admin`.
   *
   *  Scopes are re-derived at refresh, so changing your OWN role forces one —
   *  otherwise the token keeps its old scopes for up to its 15-minute TTL and
   *  the UI would gate on stale permissions. */
  async setMemberRole(
    userId: string,
    role: MembershipRole,
  ): Promise<MembershipResponse> {
    const updated = await this.withToken((bearer) =>
      setMemberRole(this.http, { bearer }, this.appId, userId, role),
    );
    try {
      const me = await this.getUser();
      if (me.user_id === userId) {
        await this.refresh();
        await this.getUser({ force: true });
      }
    } catch {
      // The role did change: failing here would say it did not.
      this.dropUser();
    }
    return updated;
  }

  /** Register a user into this app. `metadata` is the signup profile (name,
   *  phone, preferences) and lands in the membership, so no second call.
   *
   *  Logs in only when the app runs with `require_email_verification: false`
   *  — then the Core returns tokens, this persists them and emits `signed_in`.
   *  Look for `access_token` in the answer rather than assuming either way.
   *  If that app requires a second factor it throws {@link MfaRequiredError}
   *  with the account already created: continue from there, don't retry. */
  async register(
    email: string,
    password: string,
    opts: {
      metadata?: Record<string, unknown>;
      /** The code from an invitation. Required when the app's
       *  `registration_mode` is `invite_only` or `waitlist`; with it the
       *  address counts as verified and the user is logged in at once. */
      inviteToken?: string;
      /** What the widget returned, for an app that draws it with the form. Not
       *  needed with `onCaptcha`. */
      captchaToken?: string;
    } = {},
  ): Promise<RegisterResponse> {
    await this.guardEnvironment();
    const res = await this.http.request<RegisterResponse>(
      "POST",
      "/v1/auth/register",
      {
        body: {
          email,
          password,
          ...(opts.metadata ? { metadata: opts.metadata } : {}),
          ...(opts.inviteToken ? { invite_token: opts.inviteToken } : {}),
          ...(opts.captchaToken ? { captcha_token: opts.captchaToken } : {}),
        },
      },
    );
    const tokens = tokensOf(res);
    if (tokens) await this.persist(tokens);
    return res;
  }

  /** Join the app's waiting list (apps in `waitlist` or `invite_only` mode).
   *  Resolves the same whether or not the address was already listed; the
   *  person must still confirm from their inbox with {@link confirmWaitlist}. */
  joinWaitlist(email: string, opts: JoinWaitlistOptions = {}): Promise<void> {
    return joinWaitlist(this.http, email, opts);
  }

  /** Confirm a waiting-list place with the emailed code. */
  confirmWaitlist(token: string): Promise<void> {
    return confirmWaitlist(this.http, token);
  }

  /** Subscribe an address to one of the app's mailing lists. No account
   *  needed. On a double opt-in list the person confirms from their inbox with
   *  {@link confirmSubscription}. */
  subscribeToList(
    list: string,
    email: string,
    opts: SubscribeOptions = {},
  ): Promise<void> {
    return subscribe(this.http, list, email, opts);
  }

  /** Confirm a subscription with the emailed code. */
  confirmSubscription(token: string): Promise<void> {
    return confirmSubscription(this.http, token);
  }

  /** Leave a list with the token every broadcast carries. No login needed. */
  unsubscribeFromList(token: string): Promise<void> {
    return unsubscribe(this.http, token);
  }

  /** The app's lists and the signed-in user's state on each
   *  (`subscribed`, `pending`, `unsubscribed` or `none`). Always `none` until
   *  their email is verified. */
  listSubscriptions(): Promise<MySubscription[]> {
    return this.authedRequest<MySubscription[]>("GET", "/v1/auth/me/subscriptions");
  }

  /** Subscribe or unsubscribe the signed-in user, whose email must be verified.
   *  No confirmation email is sent. Resolves to the new `status`. */
  async setSubscription(list: string, subscribed: boolean): Promise<string> {
    const { status } = await this.authedRequest<{ status: string }>(
      "PUT",
      route`/v1/auth/me/subscriptions/${list}`,
      { body: { subscribed } },
    );
    return status;
  }

  /** A contact form's fields, so the app can draw it. The Core validates the
   *  post regardless; this just saves guessing the shape. */
  getForm(slug: string): Promise<PublicForm> {
    return getForm(this.http, slug);
  }

  /** Post a form. Sent as the signed-in user when there is a session (needed
   *  by forms with `access: "authenticated"`); pass `anonymous: true` to send
   *  without it. If the session can't be checked (no network, 5xx) it rejects
   *  instead of sending the form without a name. A rejected value throws a {@link GatewardError} whose
   *  `fieldErrors` names every failing field. */
  async submitForm(
    slug: string,
    values: Record<string, string | boolean>,
    opts: Omit<SubmitFormOptions, "bearer"> & { anonymous?: boolean } = {},
  ): Promise<void> {
    const { anonymous, ...rest } = opts;
    if (anonymous || !(await tokenOrNull(this))) {
      return submitForm(this.http, slug, values, rest);
    }
    return this.withToken((bearer) =>
      submitForm(this.http, slug, values, { ...rest, bearer }),
    );
  }

  /** Log in and persist the returned token pair. Throws
   *  {@link MfaRequiredError}, storing nothing, when a second factor is owed. */
  async login(
    email: string,
    password: string,
    opts: { captchaToken?: string } = {},
  ): Promise<TokenSet> {
    await this.guardEnvironment();
    const tokens = await this.http.request<TokenResponse>("POST", "/v1/auth/login", {
      body: {
        email,
        password,
        ...(opts.captchaToken ? { captcha_token: opts.captchaToken } : {}),
      },
    });
    return this.persist(tokens);
  }

  /** Change the password, proving the current one. The Core revokes the
   *  caller's other sessions and keeps this one alive. */
  async changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    await this.authedRequest<void>("POST", "/v1/auth/change-password", {
      retryOn401: false,
      body: { current_password: currentPassword, new_password: newPassword },
    });
  }

  /** Start an email change. The Core mails a confirmation token to the NEW
   *  address; nothing changes until {@link verifyEmailChange}.
   *
   *  Anti-enumeration: a taken address answers exactly like a free one, so a
   *  typo landing in someone else's inbox looks like success here. Tell the
   *  user the change only lands once they confirm from that inbox. */
  async changeEmail(newEmail: string, password?: string): Promise<void> {
    await this.authedRequest<void>("POST", "/v1/auth/change-email", {
      retryOn401: false,
      body: {
        new_email: newEmail,
        ...(password !== undefined ? { password } : {}),
      },
    });
  }

  /** Confirm the change with the emailed token and the password of the account.
   *
   *  The Core revokes every session in the pool, so this IS a logout: the
   *  stored tokens are dead and the local session is cleared. Send the user
   *  back to login with the new address. */
  async verifyEmailChange(token: string, password?: string): Promise<void> {
    await this.http.request<void>("POST", "/v1/auth/verify-email-change", {
      body: { token, ...(password === undefined ? {} : { password }) },
    });
    await this.forgetLocalSession();
  }

  /** Delete the caller's account. Scoped to THIS app — the user keeps any
   *  membership in other apps, and the identity is only anonymized once none
   *  are left. Irreversible, so the Core wants the password too. */
  async deleteAccount(password?: string): Promise<void> {
    await this.authedRequest<void>("POST", "/v1/auth/delete-account", {
      retryOn401: false,
      body: password !== undefined ? { password } : {},
    });
    await this.forgetLocalSession();
  }

  /** The apps this account is in, across the pool they share. Changing the
   *  password or the second factor changes it in all of them. */
  listMyApps(): Promise<MyApp[]> {
    return this.authedRequest<MyApp[]>("GET", "/v1/auth/me/apps");
  }

  /** List the caller's own active sessions. */
  listSessions(): Promise<SessionSummary[]> {
    return this.authedRequest<SessionSummary[]>("GET", "/v1/sessions");
  }

  /** Revoke one of the caller's sessions by id. */
  async revokeSession(sessionId: string): Promise<void> {
    await this.authedRequest<void>("DELETE", route`/v1/sessions/${sessionId}`);
  }

  /** Sign out everywhere. Keeps the current session unless
   *  `includeCurrent`. Returns how many were revoked. */
  async revokeAllSessions(
    opts: { includeCurrent?: boolean } = {},
  ): Promise<number> {
    const res = await this.authedRequest<{ revoked: number }>(
      "DELETE",
      "/v1/sessions",
      opts.includeCurrent ? { query: { include_current: true } } : {},
    );
    // Revoking our own session leaves the stored tokens dead.
    if (opts.includeCurrent) await this.forgetLocalSession();
    return res.revoked;
  }

  /** Start password recovery — the Core emails a reset token (always 202,
   *  regardless of whether the email exists, to avoid enumeration). */
  forgotPassword(
    email: string,
    opts: { captchaToken?: string } = {},
  ): Promise<ForgotPasswordResponse> {
    return this.http.request<ForgotPasswordResponse>(
      "POST",
      "/v1/auth/forgot-password",
      {
        body: {
          email,
          ...(opts.captchaToken ? { captcha_token: opts.captchaToken } : {}),
        },
      },
    );
  }

  /** Complete password recovery with the emailed token. */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    await this.http.request<void>("POST", "/v1/auth/reset-password", {
      body: { token, new_password: newPassword },
    });
  }

  /**
   * Verify an email address with the emailed token. `password` is the one of the account: a 401
   * `wrong_password` means somebody else registered the address, so offer `forgotPassword()`.
   * Only the code that adds this app to an existing account goes without it.
   */
  async verifyEmail(token: string, password?: string): Promise<void> {
    await this.http.request<void>("POST", "/v1/auth/verify-email", {
      body: { token, ...(password === undefined ? {} : { password }) },
    });
  }

  /** Resend the verification email (always 202, anti-enumeration). */
  resendVerificationEmail(
    email: string,
  ): Promise<ResendVerificationEmailResponse> {
    return this.http.request<ResendVerificationEmailResponse>(
      "POST",
      "/v1/auth/resend-verification-email",
      { body: { email } },
    );
  }
}

/** The token pair a register response carries, or `null` when the app still
 *  requires email verification. */
function tokensOf(res: RegisterResponse): TokenResponse | null {
  if (!res.access_token || !res.refresh_token || res.expires_in == null) {
    return null;
  }
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    token_type: res.token_type ?? "Bearer",
    expires_in: res.expires_in,
  };
}
