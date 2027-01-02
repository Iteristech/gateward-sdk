import { describe, it, expect, vi } from "vitest";
import { GatewardAuth, type FetchLike } from "../src/index.js";
import { stubFetch, fakeAccessToken, type StubResponse } from "./helpers.js";

const BASE = "https://core.test";
const APP = "app-123";
const API = "https://api.myapp.com";

const future = () => Math.floor(Date.now() / 1000) + 900;

/** `tag` lands in the token payload so a retry's bearer is distinguishable
 *  from the first attempt's. */
function tokenResponse(tag = "1"): StubResponse {
  return {
    json: {
      access_token: fakeAccessToken(future(), [tag]),
      refresh_token: `refresh-${tag}`,
      token_type: "Bearer",
      expires_in: 900,
    },
  };
}

const bearerOf = (headers: Record<string, string>) =>
  headers.authorization;

describe("createFetch", () => {
  it("attaches the bearer to your own API", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(), { json: { ok: 1 } }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const apiFetch = auth.createFetch({ fetch });
    const res = await apiFetch(`${API}/orders`);

    expect(res.status).toBe(200);
    expect(calls[1]!.url).toBe(`${API}/orders`);
    expect(bearerOf(calls[1]!.headers)).toMatch(/^Bearer /);
  });

  it("preserves the caller's own headers and method", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(), { json: { ok: 1 } }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    await auth.createFetch({ fetch })(`${API}/orders`, {
      method: "POST",
      headers: { "x-trace": "abc", "content-type": "application/json" },
      body: JSON.stringify({ total: 42 }),
    });

    expect(calls[1]!.method).toBe("POST");
    expect(calls[1]!.headers["x-trace"]).toBe("abc");
    expect(calls[1]!.body).toEqual({ total: 42 });
    expect(bearerOf(calls[1]!.headers)).toMatch(/^Bearer /);
  });

  /// Signed out is a normal state, not an error: the request still goes out
  /// so public endpoints work and your API answers with its own 401.
  it("passes the request through unsigned when there is no session", async () => {
    const { fetch, calls } = stubFetch([{ json: { ok: 1 } }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });

    const res = await auth.createFetch({ fetch })(`${API}/public`);

    expect(res.status).toBe(200);
    expect(bearerOf(calls[0]!.headers)).toBeUndefined();
  });

  it("refreshes and retries once on a 401 from your API", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse("first"),
      { status: 401, json: { error: "expired" } },
      tokenResponse("second"),
      { json: { ok: 1 } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const res = await auth.createFetch({ fetch })(`${API}/orders`);

    expect(res.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/v1/auth/login`,
      `${API}/orders`,
      `${BASE}/v1/auth/refresh`,
      `${API}/orders`,
    ]);
    // The retry carries a different token than the first attempt.
    expect(bearerOf(calls[3]!.headers)).not.toBe(bearerOf(calls[1]!.headers));
  });

  it.each([
    ["headers", { headers: { "x-trace": "1" } }, "GET", "1"],
    ["a method", { method: "POST" }, "POST", undefined],
  ])("signs a Request that comes with %s apart, also on the retry", async (_what, init, method, trace) => {
    const { fetch, calls } = stubFetch([
      tokenResponse("first"),
      { status: 401, json: { error: "expired" } },
      tokenResponse("second"),
      { json: { ok: 1 } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const res = await auth.createFetch({ fetch })(new Request(`${API}/orders`), init);

    expect(res.status).toBe(200);
    const [first, retry] = [calls[1]!, calls[3]!];
    for (const call of [first, retry]) {
      expect(call.method).toBe(method);
      expect(call.headers["x-trace"]).toBe(trace);
      expect(bearerOf(call.headers)).toMatch(/^Bearer /);
    }
    expect(bearerOf(retry.headers)).not.toBe(bearerOf(first.headers));
  });

  it("retries at most once", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse("first"),
      { status: 401, json: { error: "expired" } },
      tokenResponse("second"),
      { status: 401, json: { error: "still no" } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const res = await auth.createFetch({ fetch })(`${API}/orders`);

    expect(res.status).toBe(401);
    expect(calls.length).toBe(4);
  });

  /// Masking the API's 401 with a refresh error would hide the real reason
  /// the call failed.
  it("returns the original 401 when the refresh itself fails", async () => {
    const { fetch } = stubFetch([
      tokenResponse(),
      { status: 401, json: { error: "expired" } },
      { status: 401, json: { error: "dead refresh token" } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const res = await auth.createFetch({ fetch })(`${API}/orders`);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "expired" });
  });

  it("does not retry when retryOn401 is off", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse(),
      { status: 401, json: { error: "expired" } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const res = await auth
      .createFetch({ fetch, retryOn401: false })(`${API}/orders`);

    expect(res.status).toBe(401);
    expect(calls.length).toBe(2);
  });

  /// Handing your access token to a third party is the failure mode worth
  /// guarding: an allowlist keeps it on your own API.
  it("only signs allowlisted origins", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse(),
      { json: { ok: 1 } },
      { json: { ok: 1 } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const apiFetch = auth.createFetch({ fetch, origins: [API] });
    await apiFetch(`${API}/orders`);
    await apiFetch("https://analytics.vendor.com/collect");

    expect(bearerOf(calls[1]!.headers)).toMatch(/^Bearer /);
    expect(bearerOf(calls[2]!.headers)).toBeUndefined();
  });

  /// `fetch` sends `//evil.com/x` to evil.com, however much it looks like a path.
  it("does not take another host for a relative URL", async () => {
    const { fetch } = stubFetch([tokenResponse()]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");
    const signed: boolean[] = [];
    const host = (async (_url, init) => {
      signed.push(new Headers(init?.headers).has("authorization"));
      return new Response("{}");
    }) as FetchLike;
    vi.stubGlobal("location", new URL(`${API}/app/`));
    try {
      const apiFetch = auth.createFetch({ fetch: host, origins: [API] });
      for (const url of ["/orders", "orders", "//evil.com/x", "/\\evil.com/x"]) {
        await apiFetch(url);
      }
    } finally {
      vi.unstubAllGlobals();
    }
    expect(signed).toEqual([true, true, false, false]);
  });

  it("accepts an origin written with a path or trailing slash", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(), { json: { ok: 1 } }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    await auth.createFetch({ fetch, origins: [`${API}/v1/`] })(`${API}/orders`);

    expect(bearerOf(calls[1]!.headers)).toMatch(/^Bearer /);
  });

  it("signs a Request object and can still replay it on a 401", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse("first"),
      { status: 401, json: { error: "expired" } },
      tokenResponse("second"),
      { json: { ok: 1 } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const req = new Request(`${API}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-trace": "abc" },
      body: JSON.stringify({ total: 42 }),
    });
    const res = await auth.createFetch({ fetch })(req);

    expect(res.status).toBe(200);
    expect(calls[3]!.method).toBe("POST");
    expect(calls[3]!.headers["x-trace"]).toBe("abc");
    expect(calls[3]!.body).toEqual({ total: 42 });
  });
});

describe("the copy of a Request", () => {
  it.each([
    ["signed out", false, { method: "POST", body: "{}" }, 0],
    ["without a body", true, {}, 0],
    ["with a body to send again", true, { method: "POST", body: "{}" }, 1],
  ])("is made only when it can be needed: %s", async (_, signedIn, init, copies) => {
    const { fetch } = stubFetch([tokenResponse("1")]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    if (signedIn) await auth.login("a@b.co", "pw");
    const req = new Request(`${API}/orders`, init);
    const clone = vi.spyOn(req, "clone");

    await auth.createFetch({ fetch: async () => new Response("ok") })(req);

    expect(clone).toHaveBeenCalledTimes(copies);
  });
});

describe("staggered 401s", () => {
  it("refreshes once when a second request fails after the token already rotated", async () => {
    const original = fakeAccessToken(future(), ["0"]);
    const rotated = fakeAccessToken(future(), ["1"]);
    let refreshes = 0;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const tokens = (access: string, refresh: string) => ({
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer",
      expires_in: 900,
    });

    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/auth/login")) return json(tokens(original, "refresh-0"));
      if (url.endsWith("/v1/auth/refresh")) {
        refreshes += 1;
        return json(tokens(rotated, "refresh-1"));
      }
      const headers = new Headers(init?.headers);
      const stale = headers.get("authorization") === `Bearer ${original}`;
      // The slow request learns its token is dead only after the refresh ran.
      if (stale && url.endsWith("/slow")) await new Promise((r) => setTimeout(r, 30));
      return stale ? json({ error: "expired" }, 401) : json({ ok: 1 });
    }) as typeof globalThis.fetch;

    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");
    const apiFetch = auth.createFetch({ fetch });

    const [fast, slow] = await Promise.all([
      apiFetch(`${API}/fast`),
      apiFetch(`${API}/slow`),
    ]);

    expect(fast.status).toBe(200);
    expect(slow.status).toBe(200);
    expect(refreshes).toBe(1);
  });

  it("lets go of the refused answer before asking again", async () => {
    const { fetch } = stubFetch([tokenResponse("1"), tokenResponse("2")]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");
    const refused = new Response("a body nobody reads", { status: 401 });
    const cancel = vi.spyOn(refused.body!, "cancel");
    const answers = [refused, new Response("ok")];

    const res = await auth.createFetch({ fetch: async () => answers.shift()! })(`${API}/orders`);

    expect(await res.text()).toBe("ok");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not send a spent stream again, but renews the token for the next call", async () => {
    const { fetch } = stubFetch([tokenResponse("1"), tokenResponse("2")]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");
    const before = await auth.getAccessToken();
    const api = vi.fn(async () => new Response("no", { status: 401 }));

    const body = new Response("upload").body!;
    const res = await auth.createFetch({ fetch: api })(`${API}/files`, { method: "POST", body });

    expect(await res.text()).toBe("no");
    expect(api).toHaveBeenCalledOnce();
    expect(await auth.getAccessToken()).not.toBe(before);
  });
});
