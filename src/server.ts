import {
  findAccounts,
  getAccount,
  getAccountHistory,
  setAccountStatus,
  type AccountPage,
  type BlockAccountInput,
  type FindAccountsQuery,
} from "./core/accounts.js";
import type { ListEventsQuery, MetricsQuery, SendEventInput } from "./core/app-events.js";
import {
  getMember,
  listMembers,
  setMemberRole,
  type ListMembersQuery as MembersQuery,
  type MemberPage,
} from "./core/members.js";
import {
  confirmWaitlistEntry,
  createInvitations,
  deleteWaitlistEntry,
  exportWaitlist,
  getWaitlistEntry,
  listInvitations,
  listWaitlist,
  releaseWaitlist,
  resendInvitation,
  revokeInvitation,
  waitlistStats,
  type CreateInvitationsOptions,
  type InvitationInput,
  type ListWaitlistQuery,
  type ReleaseWaitlistInput,
  type WaitlistStatus,
} from "./core/access.js";
import { route } from "./core/route.js";
import { JwtVerifier, type VerifyTokenOptions } from "./jwt/verify.js";
import type { GatewardServerOptions } from "./server/client.js";
import { OutreachClient } from "./server/outreach.js";
import type {
  Account,
  AccountStatusChange,
  CreatedInvitation,
  Invitation,
  ReleasedEntry,
  WaitlistEntry,
  WaitlistStats,
  AppMetrics,
  EventRecord,
  GatewardClaims,
  MembershipResponse,
  MembershipRole,
} from "./core/types.js";

/** Server-to-server client authenticated by an API key. Emits events
 *  (`events:write`), reads them (`events:read_app`), and verifies access
 *  tokens locally via JWKS — no per-verify round-trip to the Core. */
export class GatewardServer extends OutreachClient {
  private readonly verifier: JwtVerifier;

  constructor(opts: GatewardServerOptions) {
    super(opts);
    this.verifier = new JwtVerifier({
      ...opts.verify,
      baseUrl: opts.baseUrl,
      ...(opts.appId ? { audience: opts.appId } : {}),
      ...(opts.issuer ? { issuer: opts.issuer } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  /** Emit a custom app event (requires the `events:write` scope). */
  async sendEvent(input: SendEventInput): Promise<void> {
    await this.http.request<void>("POST", "/v1/events", {
      ...this.auth,
      body: {
        event_type: input.eventType,
        ...(input.userId ? { user_id: input.userId } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    });
  }

  /** Read events scoped to this key's app (requires `events:read_app`). */
  listEvents(query: ListEventsQuery = {}): Promise<EventRecord[]> {
    return this.http.request<EventRecord[]>("GET", "/v1/events", {
      ...this.auth,
      query: {
        event_type: query.eventType,
        user_id: query.userId,
        limit: query.limit,
        offset: query.offset,
      },
    });
  }

  /** Sign-ins, sign-ups and refusals of an app for each day (requires
   *  `events:read_app`). */
  getMetrics(appId: string, query: MetricsQuery = {}): Promise<AppMetrics> {
    return this.http.request<AppMetrics>("GET", route`/v1/apps/${appId}/metrics`, {
      ...this.auth,
      query: { days: query.days, timezone: query.timezone },
    });
  }

  /** People of the key's identity pool (this and the four below require
   *  `accounts:moderate`, with no other app in the pool or a key without app). */
  findAccounts(query: FindAccountsQuery = {}): Promise<AccountPage> {
    return findAccounts(this.http, this.auth, query);
  }

  getAccount(userId: string): Promise<Account> {
    return getAccount(this.http, this.auth, userId);
  }

  /** Ends its sessions and shuts it out of every app of the pool. */
  blockAccount(userId: string, { cause, reason }: BlockAccountInput): Promise<void> {
    const change = { account_status: "blocked", cause, reason } as const;
    return setAccountStatus(this.http, this.auth, userId, change);
  }

  /** `reason` says why it is fine again. */
  unblockAccount(userId: string, reason: string): Promise<void> {
    return setAccountStatus(this.http, this.auth, userId, { account_status: "active", reason });
  }

  /** When it was blocked and let back in, by whom and why, newest first. */
  getAccountHistory(userId: string): Promise<AccountStatusChange[]> {
    return getAccountHistory(this.http, this.auth, userId);
  }

  /** Read this app's metadata for one of its users (requires `users:read_app`).
   *  Per-app data your backend stored on the membership — Gateward stays lean,
   *  your app owns the profile. */
  async getUserMetadata(userId: string): Promise<Record<string, unknown>> {
    const res = await this.http.request<{ metadata: Record<string, unknown> }>(
      "GET",
      route`/v1/users/${userId}/metadata`,
      this.auth,
    );
    return res.metadata;
  }

  /** Shallow-merge `patch` into this app's metadata for a user (requires
   *  `users:write_app`). Existing top-level keys are preserved. Returns the
   *  merged metadata. */
  async updateUserMetadata(
    userId: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await this.http.request<{ metadata: Record<string, unknown> }>(
      "PATCH",
      route`/v1/users/${userId}/metadata`,
      { ...this.auth, body: { metadata: patch } },
    );
    return res.metadata;
  }

  /** Members of one of this key's apps (scope `app:user_manage`). The key
   *  can only reach its own app — another app in the ecosystem is a 403. */
  listMembers(appId: string, query: MembersQuery = {}): Promise<MemberPage> {
    return listMembers(this.http, this.auth, appId, query);
  }

  /** One membership. */
  getMember(appId: string, userId: string): Promise<MembershipResponse> {
    return getMember(this.http, this.auth, appId, userId);
  }

  /** Promote or demote a member. The Core refuses (409) to demote the last
   *  `app_admin`; only a platform admin can. */
  setMemberRole(
    appId: string,
    userId: string,
    role: MembershipRole,
  ): Promise<MembershipResponse> {
    return setMemberRole(this.http, this.auth, appId, userId, role);
  }

  // ---- Access: invitations and the waiting list ------------------------
  // Each needs its own scope on the key (`invitations:write`,
  // `waitlist:manage`), and a key only reaches its own app.

  /** Invite one or many addresses (up to 100, atomic). Each result carries
   *  its `token` once; the Core mails it unless `sendEmail` is false. `null`
   *  when mailed and the app shares its identity pool. */
  createInvitations(
    appId: string,
    invitations: InvitationInput[],
    opts?: CreateInvitationsOptions,
  ): Promise<CreatedInvitation[]> {
    return createInvitations(this.http, this.auth, appId, invitations, opts);
  }

  listInvitations(
    appId: string,
    query?: { status?: "pending" | "accepted" | "revoked" },
  ): Promise<Invitation[]> {
    return listInvitations(this.http, this.auth, appId, query);
  }

  revokeInvitation(appId: string, id: string): Promise<void> {
    return revokeInvitation(this.http, this.auth, appId, id);
  }

  /** A new code and a fresh expiry; the old code stops working. */
  resendInvitation(appId: string, id: string): Promise<CreatedInvitation> {
    return resendInvitation(this.http, this.auth, appId, id);
  }

  listWaitlist(appId: string, query?: ListWaitlistQuery): Promise<WaitlistEntry[]> {
    return listWaitlist(this.http, this.auth, appId, query);
  }

  waitlistStats(appId: string): Promise<WaitlistStats> {
    return waitlistStats(this.http, this.auth, appId);
  }

  /** One entry, by the `entry_id` a waitlist event carries. */
  getWaitlistEntry(appId: string, id: string): Promise<WaitlistEntry> {
    return getWaitlistEntry(this.http, this.auth, appId, id);
  }

  /** For apps whose mail is sent elsewhere (`waitlist_confirm_email` off): the
   *  mail service confirms the entry once its own opt-in is done. */
  confirmWaitlistEntry(appId: string, id: string): Promise<WaitlistEntry> {
    return confirmWaitlistEntry(this.http, this.auth, appId, id);
  }

  /** The list as CSV text, optionally one status only. */
  exportWaitlist(appId: string, status?: WaitlistStatus): Promise<string> {
    return exportWaitlist(this.http, this.auth, appId, status);
  }

  /** Turn waiting-list entries into invitations, by count (arrival order) or
   *  by id. Registering with one marks the entry `joined`. */
  releaseWaitlist(appId: string, input: ReleaseWaitlistInput): Promise<ReleasedEntry[]> {
    return releaseWaitlist(this.http, this.auth, appId, input);
  }

  deleteWaitlistEntry(appId: string, id: string): Promise<void> {
    return deleteWaitlistEntry(this.http, this.auth, appId, id);
  }

  /** Verify a Gateward access token locally (ES256 via JWKS), issued for the
   *  app ids you expect, by default this client's `appId`; throws without any.
   *  `{ requireMfa: true }` also demands a second factor. */
  verifyToken(
    token: string,
    expect?: string | string[] | VerifyTokenOptions,
  ): Promise<GatewardClaims> {
    return this.verifier.verify(token, expect);
  }
}

export type {
  CreateInvitationsOptions,
  InvitationInput,
  ListWaitlistQuery,
  ReleaseWaitlistInput,
  WaitlistStatus,
} from "./core/access.js";
export type { AccountPage, BlockAccountInput, FindAccountsQuery } from "./core/accounts.js";
export type { ListEventsQuery, MetricsQuery, SendEventInput } from "./core/app-events.js";
export type { PutFormInput, SubmissionStatus } from "./core/forms.js";
export { JwtVerifier, type VerifyOptions, type VerifyTokenOptions } from "./jwt/verify.js";
export type { GatewardServerOptions } from "./server/client.js";
export type {
  BroadcastInput,
  BroadcastSlice,
  BroadcastSliceInput,
  CreateMailingListInput,
  SendNotificationInput,
} from "./core/messaging.js";
export type {
  Account,
  AccountStatus,
  AccountStatusChange,
  BlockCause,
  CreatedInvitation,
  FormDefinition,
  FormSubmission,
  Invitation,
  MailingList,
  NotificationRecord,
  NotificationTemplate,
  QueuedNotification,
  ReleasedEntry,
  Subscriber,
  SuppressionStatus,
  WaitlistEntry,
  WaitlistStats,
} from "./core/types.js";
