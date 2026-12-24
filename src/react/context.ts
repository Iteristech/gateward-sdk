import { createContext, useContext } from "react";

import type { GatewardAuth } from "../auth/client.js";
import type { GatewardUser } from "../core/types.js";
import type { TokenSet } from "../core/storage.js";

/** `loading` means the session is not known yet: treating it as signed out
 *  flashes the login screen on every reload. It lasts while the server can't
 *  be reached, see `sessionError`. Notes in docs/ARCHITECTURE/SESSION.md. */
export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface GatewardContextValue {
  /** The underlying client — escape hatch for anything not wrapped here. */
  auth: GatewardAuth;
  user: GatewardUser | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  /** Last login/register/logout failure, cleared when the next one starts.
   *  Also carries `sessionError` while there is one. */
  error: Error | null;
  /** Why the session could not be checked (network, 5xx). It may still be
   *  valid, so `status` stays `loading`: offer a retry with `refreshUser()`,
   *  not the login screen. */
  sessionError: Error | null;
  login(email: string, password: string): Promise<TokenSet>;
  register(email: string, password: string): Promise<void>;
  /** Shallow-merge the caller's own profile metadata. */
  updateProfile(metadata: Record<string, unknown>): Promise<void>;
  logout(): Promise<void>;
  /** Re-read `/v1/auth/me` — call after your backend writes user metadata, or
   *  to try again after a `sessionError`. */
  refreshUser(): Promise<void>;
}

export const GatewardContext = createContext<GatewardContextValue | null>(null);

/** Session state + actions. Throws outside {@link GatewardProvider}. */
export function useAuth(): GatewardContextValue {
  const ctx = useContext(GatewardContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <GatewardProvider>");
  }
  return ctx;
}

/** Just the current user — `null` while loading or signed out. */
export function useUser(): GatewardUser | null {
  return useAuth().user;
}
