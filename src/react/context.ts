import { createContext, useContext } from "react";

import type { GatewardAuth } from "../auth/client.js";
import type { GatewardUser, MfaEnrollment } from "../core/types.js";
import type { TokenSet } from "../core/storage.js";

/** `loading` means the session is not known yet: treating it as signed out
 *  flashes the login screen on every reload. It lasts while the server can't
 *  be reached, see `sessionError`. Notes in docs/ARCHITECTURE/SESSION.md. */
export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

/** A sign-in with the right password that still owes the second factor. */
export interface MfaChallenge {
  mfaToken: string;
  /** False when the app requires a factor this account lacks: `enrollMfa()`
   *  and `confirmMfa(code)` instead of `verifyMfa(code)`. */
  enrolled: boolean;
}

/** A sign-in with the right password that looks like someone else's: it owes the
 *  code that was mailed to the owner. */
export interface EmailCodeChallenge {
  confirmToken: string;
}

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
  /** Set when `login` or `register` reject with `MfaRequiredError`, which is not
   *  an `error`. Show the code form until it is `null` again: signed in,
   *  cancelled or expired. */
  mfaChallenge: MfaChallenge | null;
  /** Finish the sign-in with a code from the app, or a recovery code. */
  verifyMfa(code: string): Promise<TokenSet>;
  /** The secret to add to an authenticator app, in the middle of a sign-in. */
  enrollMfa(): Promise<MfaEnrollment>;
  /** Turn the factor on and finish the sign-in. */
  confirmMfa(code: string): Promise<string[]>;
  /** Set when `login` rejects with `EmailCodeRequiredError`, which is not an
   *  `error` either. The second factor can still come after it. */
  emailCodeChallenge: EmailCodeChallenge | null;
  /** Finish the sign-in with the code of the email. */
  confirmLogin(code: string): Promise<TokenSet>;
  /** Back to the password form, from either step. */
  cancelMfa(): void;
  /** What `confirmMfa` resolved to. Kept here because being signed in unmounts
   *  the screen that called it, and they are never shown again. */
  recoveryCodes: string[] | null;
  dismissRecoveryCodes(): void;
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
