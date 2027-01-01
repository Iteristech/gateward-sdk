import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { JoinWaitlistOptions } from "../core/access.js";
import { GatewardError } from "../core/errors.js";
import type { SubmitFormOptions } from "../core/forms.js";
import type { SubscribeOptions } from "../core/messaging.js";
import type { MySubscription, PublicForm } from "../core/types.js";
import { useAuth } from "./context.js";

// Hooks for the pieces that need no account: the waiting list, mailing lists
// and contact forms. They hold the state of a request (sending, failed, done)
// and nothing else. They never return JSX: the app draws its own inputs.

export type RequestStatus = "idle" | "pending" | "done" | "error";

export interface RequestState {
  status: RequestStatus;
  /** The last failure, cleared when the next request starts. */
  error: Error | null;
  /** Per-field messages when the Core rejected a form post. */
  fieldErrors: Record<string, string>;
  reset(): void;
}

/** `track` resolves `true` on success and `false` on failure instead of
 *  throwing, so an event handler can `if (await join(email)) …` with no
 *  try/catch. Of two at once, the last one is what the state tells. `submit` is
 *  for what must not go twice: while one is on its way it sends nothing and
 *  resolves `false`. */
function useRequestState(): {
  state: RequestState;
  track(work: () => Promise<unknown>): Promise<boolean>;
  submit(work: () => Promise<unknown>): Promise<boolean>;
} {
  const [status, setStatus] = useState<RequestStatus>("idle");
  const [error, setError] = useState<Error | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const latest = useRef(0);
  const submitting = useRef(false);

  const begin = useCallback((next: RequestStatus) => {
    setStatus(next);
    setError(null);
    setFieldErrors({});
    return ++latest.current;
  }, []);

  useEffect(() => () => void latest.current++, []);

  const track = useCallback(
    async (work: () => Promise<unknown>) => {
      const id = begin("pending");
      try {
        await work();
        if (id === latest.current) setStatus("done");
        return true;
      } catch (e) {
        if (id === latest.current) {
          setError(e instanceof Error ? e : new Error(String(e)));
          setFieldErrors(e instanceof GatewardError ? (e.fieldErrors ?? {}) : {});
          setStatus("error");
        }
        return false;
      }
    },
    [begin],
  );

  const submit = useCallback(
    async (work: () => Promise<unknown>) => {
      if (submitting.current) return false;
      submitting.current = true;
      try {
        return await track(work);
      } finally {
        submitting.current = false;
      }
    },
    [track],
  );

  const reset = useCallback(() => void begin("idle"), [begin]);

  const state = useMemo(
    () => ({ status, error, fieldErrors, reset }),
    [status, error, fieldErrors, reset],
  );
  return { state, track, submit };
}

export interface UseWaitlist extends RequestState {
  join(email: string, opts?: JoinWaitlistOptions): Promise<boolean>;
  confirm(token: string): Promise<boolean>;
}

/** Join the app's waiting list and confirm the place from the emailed code. */
export function useWaitlist(): UseWaitlist {
  const { auth } = useAuth();
  const { state, track, submit } = useRequestState();
  const actions = useMemo<Omit<UseWaitlist, keyof RequestState>>(
    () => ({
      join: (email, opts) => submit(() => auth.joinWaitlist(email, opts)),
      confirm: (token) => track(() => auth.confirmWaitlist(token)),
    }),
    [auth, track, submit],
  );
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}

export interface UseSubscription extends RequestState {
  subscribe(email: string, opts?: SubscribeOptions): Promise<boolean>;
  confirm(token: string): Promise<boolean>;
  unsubscribe(token: string): Promise<boolean>;
}

/** One mailing list, for visitors without an account. */
export function useSubscription(list: string): UseSubscription {
  const { auth } = useAuth();
  const { state, track, submit } = useRequestState();
  const actions = useMemo<Omit<UseSubscription, keyof RequestState>>(
    () => ({
      subscribe: (email, opts) => submit(() => auth.subscribeToList(list, email, opts)),
      confirm: (token) => track(() => auth.confirmSubscription(token)),
      unsubscribe: (token) => track(() => auth.unsubscribeFromList(token)),
    }),
    [auth, list, track, submit],
  );
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}

export interface UseSubscriptions extends RequestState {
  /** The app's lists with the signed-in user's state on each; `null` until loaded. */
  lists: MySubscription[] | null;
  set(list: string, subscribed: boolean): Promise<boolean>;
  refresh(): Promise<boolean>;
}

/** The signed-in user's preferences across the app's lists. Loads once the
 *  session is authenticated. */
export function useSubscriptions(): UseSubscriptions {
  const { auth, user } = useAuth();
  const { state, track } = useRequestState();
  const [lists, setLists] = useState<MySubscription[] | null>(null);
  const userId = user?.user_id;
  // Another tab can sign someone else in while a request is under way.
  const owner = useRef(userId);

  const refresh = useCallback(
    () =>
      track(async () => {
        const loaded = await auth.listSubscriptions();
        if (owner.current === userId) setLists(loaded);
      }),
    [auth, track, userId],
  );

  useEffect(() => {
    owner.current = userId;
    setLists(null);
    if (userId) void refresh();
  }, [userId, refresh]);

  const set = useCallback(
    (list: string, subscribed: boolean) =>
      track(async () => {
        const status = await auth.setSubscription(list, subscribed);
        if (owner.current !== userId) return;
        setLists((now) => now?.map((l) => (l.slug === list ? { ...l, status } : l)) ?? null);
      }),
    [auth, track, userId],
  );

  return useMemo(() => ({ ...state, lists, refresh, set }), [state, lists, refresh, set]);
}

export interface UseForm extends RequestState {
  /** The definition to draw; `null` while loading or if it failed to load. */
  form: PublicForm | null;
  loading: boolean;
  /** Posts the values. The time the form was shown is sent for you. */
  submit(
    values: Record<string, string | boolean>,
    opts?: Omit<SubmitFormOptions, "bearer" | "startedAt"> & { anonymous?: boolean },
  ): Promise<boolean>;
}

/** A contact form: loads its definition and posts the values. A rejected post
 *  leaves `fieldErrors` naming every failing field. */
export function useForm(slug: string): UseForm {
  const { auth } = useAuth();
  const { state, track, submit: once } = useRequestState();
  const [form, setForm] = useState<PublicForm | null>(null);
  const [loading, setLoading] = useState(true);
  const shownAt = useRef(Date.now());

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setForm(null);
    auth
      .getForm(slug)
      .then((f) => {
        if (cancelled) return;
        shownAt.current = Date.now();
        setForm(f);
      })
      .catch((e) => {
        if (!cancelled) void track(() => Promise.reject(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [auth, slug, track]);

  const submit = useCallback<UseForm["submit"]>(
    (values, opts) =>
      once(() => auth.submitForm(slug, values, { ...opts, startedAt: shownAt.current })),
    [auth, slug, once],
  );

  return useMemo(() => ({ ...state, form, loading, submit }), [state, form, loading, submit]);
}
