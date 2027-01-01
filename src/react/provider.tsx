import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { GatewardAuth, type GatewardAuthOptions } from "../auth/client.js";
import { EmailCodeRequiredError, GatewardError, MfaRequiredError } from "../core/errors.js";
import type { AuthEvent } from "../core/events.js";
import type { TokenSet } from "../core/storage.js";
import type { GatewardUser } from "../core/types.js";
import {
  GatewardContext,
  type AuthStatus,
  type EmailCodeChallenge,
  type GatewardContextValue,
  type MfaChallenge,
} from "./context.js";

export interface GatewardProviderProps {
  children: ReactNode;
  /** Pass a client you already built (shared with non-React code), or… */
  auth?: GatewardAuth;
  /** …the options to build one. Exactly one of the two is required. Read once
   *  per `baseUrl` and `appId`: an inline object does not build a client on
   *  every render, and changing anything else has no effect. */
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: a `config` written inline is a new object in every render
  const client = useMemo(() => {
    if (injected) return injected;
    // Other tabs are followed below: React may throw this render away, and its
    // listener on `window` would stay.
    if (config) return new GatewardAuth({ ...config, syncTabs: false });
    throw new Error("<GatewardProvider> needs either `auth` or `config`");
  }, [injected, config?.baseUrl, config?.appId]);

  const followTabs = config?.syncTabs !== false;
  useEffect(() => {
    if (injected) return;
    if (followTabs) client.watchTabs();
    return () => client.dispose();
  }, [client, injected, followTabs]);

  const [user, setUser] = useState<GatewardUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [error, setError] = useState<Error | null>(null);
  const [checkError, setCheckError] = useState<Error | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallenge | null>(null);
  const [emailCodeChallenge, setEmailCodeChallenge] = useState<EmailCodeChallenge | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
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
        // Not before the user is known: the password form would flash.
        loadUser({ force: true })
          .catch(ignore)
          .finally(() => {
            setMfaChallenge(null);
            setEmailCodeChallenge(null);
          });
        return;
      }
      if (event === "signed_out" || event === "session_expired") {
        check.current++;
        setUser(null);
        // Not on expiry: they are shown once, and losing them locks the person out.
        if (event === "signed_out") setRecoveryCodes(null);
        setMfaChallenge(null);
        setEmailCodeChallenge(null);
        setError(null);
        setCheckError(null);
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
      if (err instanceof MfaRequiredError) {
        setEmailCodeChallenge(null);
        setMfaChallenge({ mfaToken: err.mfaToken, enrolled: err.enrolled });
      } else if (err instanceof EmailCodeRequiredError) {
        setEmailCodeChallenge({ confirmToken: err.confirmToken });
      } else {
        setError(toError(err));
      }
      throw err;
    }
  }, []);

  const signIn = useCallback(
    <T,>(op: () => Promise<T>): Promise<T> => {
      setMfaChallenge(null);
      setEmailCodeChallenge(null);
      setRecoveryCodes(null);
      return run(op);
    },
    [run],
  );

  const login = useCallback(
    (email: string, password: string): Promise<TokenSet> =>
      signIn(() => client.login(email, password)),
    [client, signIn],
  );

  const register = useCallback(
    async (email: string, password: string): Promise<void> => {
      // Only signs in when the app skips email verification; the signed_in
      // subscription below then loads the user.
      await signIn(() => client.register(email, password));
    },
    [client, signIn],
  );

  const answerMfa = useCallback(
    async <T,>(op: (mfaToken: string) => Promise<T>): Promise<T> => {
      if (!mfaChallenge) throw new Error("no sign-in is waiting for a second factor");
      try {
        return await run(() => op(mfaChallenge.mfaToken));
      } catch (err) {
        if (err instanceof GatewardError && err.isUnauthorized) {
          setMfaChallenge((now) => (now === mfaChallenge ? null : now));
        }
        throw err;
      }
    },
    [mfaChallenge, run],
  );

  const verifyMfa = useCallback(
    (code: string) => answerMfa((token) => client.verifyMfa(token, code)),
    [client, answerMfa],
  );

  const enrollMfa = useCallback(
    () => answerMfa((mfaToken) => client.enrollMfa({ mfaToken })),
    [client, answerMfa],
  );

  const confirmMfa = useCallback(
    async (code: string): Promise<string[]> => {
      const codes = await answerMfa((mfaToken) => client.confirmMfa(code, { mfaToken }));
      setRecoveryCodes(codes);
      return codes;
    },
    [client, answerMfa],
  );

  const confirmLogin = useCallback(
    async (code: string): Promise<TokenSet> => {
      if (!emailCodeChallenge) throw new Error("no sign-in is waiting for an emailed code");
      const { confirmToken } = emailCodeChallenge;
      try {
        return await run(() => client.confirmLogin(confirmToken, code));
      } catch (err) {
        if (err instanceof GatewardError && err.isUnauthorized) {
          setEmailCodeChallenge((now) => (now === emailCodeChallenge ? null : now));
        }
        throw err;
      }
    },
    [client, emailCodeChallenge, run],
  );

  const cancelMfa = useCallback(() => {
    setError(null);
    setEmailCodeChallenge(null);
    setMfaChallenge(null);
  }, []);

  const dismissRecoveryCodes = useCallback(() => setRecoveryCodes(null), []);

  const updateProfile = useCallback(
    async (metadata: Record<string, unknown>): Promise<void> => {
      const me = await run(() => client.updateProfile(metadata));
      // Nobody, or somebody else, may be signed in by now.
      setUser((now) => (now?.user_id === me.user_id ? me : now));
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
      mfaChallenge,
      verifyMfa,
      enrollMfa,
      confirmMfa,
      emailCodeChallenge,
      confirmLogin,
      cancelMfa,
      recoveryCodes,
      dismissRecoveryCodes,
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
      mfaChallenge,
      verifyMfa,
      enrollMfa,
      confirmMfa,
      emailCodeChallenge,
      confirmLogin,
      cancelMfa,
      recoveryCodes,
      dismissRecoveryCodes,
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
