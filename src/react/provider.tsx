import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { GatewardAuth, type GatewardAuthOptions } from "../auth/client.js";
import { GatewardError } from "../core/errors.js";
import type { AuthEvent } from "../core/events.js";
import type { TokenSet } from "../core/storage.js";
import type { GatewardUser } from "../core/types.js";
import {
  GatewardContext,
  type AuthStatus,
  type GatewardContextValue,
} from "./context.js";

export interface GatewardProviderProps {
  children: ReactNode;
  /** Pass a client you already built (shared with non-React code), or… */
  auth?: GatewardAuth;
  /** …the options to build one. Exactly one of the two is required. */
  config?: GatewardAuthOptions;
  /** Server dropped the session — not an explicit `logout()`. Where a Next
   *  app does its hard redirect so middleware re-evaluates. */
  onSessionExpired?: () => void;
}

/** Owns the session state React renders from. */
export function GatewardProvider({
  children,
  auth: injected,
  config,
  onSessionExpired,
}: GatewardProviderProps) {
  const client = useMemo(() => {
    if (injected) return injected;
    if (config) return new GatewardAuth(config);
    throw new Error("<GatewardProvider> needs either `auth` or `config`");
  }, [injected, config]);

  const [user, setUser] = useState<GatewardUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [error, setError] = useState<Error | null>(null);
  const [checkError, setCheckError] = useState<Error | null>(null);
  // Only the latest check may write state: an older answer can be about a
  // user who already left.
  const check = useRef(0);

  // Via ref so the subscription below survives a new inline closure.
  const onExpired = useRef(onSessionExpired);
  useEffect(() => {
    onExpired.current = onSessionExpired;
  }, [onSessionExpired]);

  const loadUser = useCallback(
    async (opts: { force?: boolean; keepUser?: boolean } = {}) => {
      const id = ++check.current;
      setCheckError(null);
      try {
        const me = await client.getUser(opts.force ? { force: true } : {});
        if (id !== check.current) return;
        setUser(me);
        setStatus("authenticated");
      } catch (err) {
        if (id === check.current) {
          const signedOut = err instanceof GatewardError && err.isUnauthorized;
          if (signedOut || !opts.keepUser) setUser(null);
          if (signedOut) setStatus("unauthenticated");
          else if (!opts.keepUser) setStatus("loading");
          if (!signedOut) setCheckError(toError(err));
        }
        throw err;
      }
    },
    [client],
  );

  useEffect(() => {
    setStatus("loading");
    loadUser().catch(ignore);
    return () => {
      check.current++;
    };
  }, [loadUser]);

  useEffect(() => {
    return client.onAuthStateChange(({ event }) => {
      if (event === "signed_in") {
        loadUser({ force: true }).catch(ignore);
        return;
      }
      if (event === "signed_out" || event === "session_expired") {
        check.current++;
        setUser(null);
        setStatus("unauthenticated");
        if (event === "session_expired") onExpired.current?.();
      }
      // token_refreshed: same identity — nothing to re-render.
    });
  }, [client, loadUser]);

  const run = useCallback(async <T,>(op: () => Promise<T>): Promise<T> => {
    setError(null);
    try {
      return await op();
    } catch (err) {
      setError(toError(err));
      throw err;
    }
  }, []);

  const login = useCallback(
    (email: string, password: string): Promise<TokenSet> =>
      run(() => client.login(email, password)),
    [client, run],
  );

  const register = useCallback(
    async (email: string, password: string): Promise<void> => {
      // Only signs in when the app skips email verification; the signed_in
      // subscription below then loads the user.
      await run(() => client.register(email, password));
    },
    [client, run],
  );

  const updateProfile = useCallback(
    async (metadata: Record<string, unknown>): Promise<void> => {
      setUser(await run(() => client.updateProfile(metadata)));
    },
    [client, run],
  );

  const logout = useCallback(
    () => run(() => client.logout({ onRevokeError: setError })),
    [client, run],
  );

  const refreshUser = useCallback(async () => {
    await loadUser({ force: true, keepUser: true });
  }, [loadUser]);

  // Once a user is on screen, a failed re-read is only the caller's problem.
  const sessionError = status === "loading" ? checkError : null;

  const value = useMemo<GatewardContextValue>(
    () => ({
      auth: client,
      user,
      status,
      isAuthenticated: status === "authenticated",
      error: error ?? sessionError,
      sessionError,
      login,
      register,
      updateProfile,
      logout,
      refreshUser,
    }),
    [
      client,
      user,
      status,
      error,
      sessionError,
      login,
      register,
      updateProfile,
      logout,
      refreshUser,
    ],
  );

  return (
    <GatewardContext.Provider value={value}>
      {children}
    </GatewardContext.Provider>
  );
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** For checks nobody awaits: their failure is already in the state. */
function ignore(): void {}

export type { AuthEvent };
