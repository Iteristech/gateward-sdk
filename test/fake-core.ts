import type { FetchLike } from "../src/index.js";
import { fakeAccessToken } from "./helpers.js";

interface FakeSession {
  sub: string;
  status: "active" | "revoked" | "compromised";
  current: string;
  previous?: string;
  /** What the last rotation answered. */
  answer?: object;
}

/** The Core's session rules, in memory: a refresh token works once, reusing it
 *  kills the session, and logout wants an access token that is still valid.
 *  With `grace`, the token just rotated gets its answer again, as in the first 30 s. */
export function fakeCore({ grace = false } = {}) {
  const sessions = new Map<string, FakeSession>();
  const access = new Map<string, string>();
  const calls: string[] = [];
  /** Per-request hooks: delay it, or throw to fake a dead network. */
  const net: Record<"before" | "after", (path: string) => Promise<unknown>> = {
    before: async () => {},
    after: async () => {},
  };
  let serial = 0;

  const issue = (id: string) => {
    const s = sessions.get(id)!;
    s.previous = s.current;
    s.current = `r${++serial}`;
    const exp = Math.floor(Date.now() / 1000) + 900;
    const token = fakeAccessToken(exp, [s.current], { sub: s.sub, session_id: id });
    access.set(token, id);
    s.answer = { access_token: token, refresh_token: s.current, token_type: "Bearer", expires_in: 900 };
    return s.answer;
  };

  const answer = (path: string, body: Record<string, string>, bearer: string) => {
    if (path === "/v1/auth/login") {
      const id = `s${sessions.size + 1}`;
      sessions.set(id, { sub: body.email!, status: "active", current: "" });
      return issue(id);
    }
    if (path === "/v1/auth/refresh") {
      for (const [id, s] of sessions) {
        if (s.status !== "active") continue;
        if (s.current === body.refresh_token) return issue(id);
        if (s.previous !== body.refresh_token) continue;
        if (grace) return s.answer;
        s.status = "compromised";
      }
      return null;
    }
    const caller = sessions.get(access.get(bearer) ?? "");
    if (caller && path === "/v1/auth/logout") caller.status = "revoked";
    return caller ? { user_id: caller.sub } : null;
  };

  const fetch = (async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    calls.push(path);
    await net.before(path);
    const { Authorization = "" } = init.headers as Record<string, string>;
    const out = answer(path, JSON.parse(String(init.body ?? "{}")), Authorization.slice(7));
    await net.after(path);
    return new Response(JSON.stringify(out ?? {}), { status: out ? 200 : 401 });
  }) as unknown as FetchLike;

  return {
    fetch,
    net,
    sessions,
    /** Every access token issued so far stops being accepted. */
    expireAccess: () => access.clear(),
    count: (path: string) => calls.filter((c) => c === path).length,
  };
}

/** `navigator.locks`, exclusive mode only. */
export function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, opts: { signal?: AbortSignal }, task: () => Promise<T>) {
      const turn = tails.get(name) ?? Promise.resolve();
      const result = new Promise<T>((resolve, reject) => {
        opts.signal?.addEventListener("abort", () => reject(opts.signal?.reason));
        void turn.then(() => {
          if (!opts.signal?.aborted) task().then(resolve, reject);
        });
      });
      tails.set(name, result.catch(() => {}));
      return result;
    },
  };
}
