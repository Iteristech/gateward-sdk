import type { HttpClient, RequestOptions } from "./http.js";
import { route } from "./route.js";
import type { Account, AccountStatus, AccountStatusChange, BlockCause } from "./types.js";

export interface FindAccountsQuery {
  /** Part of the address. */
  email?: string;
  status?: AccountStatus;
  /** 20 at most, for an API key. */
  limit?: number;
  offset?: number;
}

export interface AccountPage {
  accounts: Account[];
  /** Total across all pages, from `X-Total-Count`. */
  total: number | undefined;
}

export interface BlockAccountInput {
  /** `suspicious` (not like its owner), `compromised` (someone else got in), `abuse` or `other`. */
  cause: BlockCause;
  /** 300 characters at most. The person does not see it. */
  reason: string;
}

export async function findAccounts(
  http: HttpClient,
  auth: RequestOptions,
  { email, ...page }: FindAccountsQuery = {},
): Promise<AccountPage> {
  const res = await http.requestWithMeta<Account[]>("GET", "/v1/admin/users", {
    ...auth,
    query: { q: email, ...page },
  });
  return { accounts: res.data, total: res.totalCount };
}

export function getAccount(http: HttpClient, auth: RequestOptions, userId: string): Promise<Account> {
  return http.request<Account>("GET", route`/v1/admin/users/${userId}`, auth);
}

export function getAccountHistory(
  http: HttpClient,
  auth: RequestOptions,
  userId: string,
): Promise<AccountStatusChange[]> {
  return http.request<AccountStatusChange[]>("GET", route`/v1/admin/users/${userId}/status-history`, auth);
}

export function setAccountStatus(
  http: HttpClient,
  auth: RequestOptions,
  userId: string,
  change: { account_status: "blocked" | "active"; cause?: BlockCause; reason?: string },
): Promise<void> {
  return http.request<void>("PATCH", route`/v1/admin/users/${userId}`, { ...auth, body: change });
}
