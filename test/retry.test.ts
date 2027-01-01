import { describe, it, expect, vi } from "vitest";
import { GatewardAuth, HttpClient, GatewardError } from "../src/index.js";
import { GatewardServer } from "../src/server.js";
import { stubFetch } from "./helpers.js";

const BASE = "https://core.test";
// baseDelayMs: 0 keeps tests instant (no real backoff wait).
const RETRY = { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 };

describe("HttpClient retry (idempotency-aware)", () => {
  it("retries a 429 for any method (incl. POST) then succeeds", async () => {
    const { fetch, calls } = stubFetch([
      { status: 429, json: { error: "slow down" } },
      { json: { ok: true } },
    ]);
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, fetch });

    const out = await http.request("POST", "/v1/events", { body: {} });

    expect(out).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it("does not spend another try when the server asks for a longer wait than ours", async () => {
    const limited = (seconds: string) => ({
      status: 429,
      json: { error: "too many requests" },
      headers: { "Retry-After": seconds },
    });
    const { fetch, calls } = stubFetch([limited("600"), limited("0"), { json: { ok: true } }]);
    const http = new HttpClient({ baseUrl: BASE, retry: { ...RETRY, maxDelayMs: 2000 }, fetch });

    await expect(http.request("POST", "/v1/auth/login", { body: {} })).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(1);

    expect(await http.request("POST", "/v1/auth/login", { body: {} })).toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it("does NOT retry a POST on a network error (could double-run)", async () => {
    let hits = 0;
    const fetch = (async () => {
      hits++;
      throw new Error("ECONNRESET");
    }) as unknown as typeof globalThis.fetch;
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, fetch });

    await expect(http.request("POST", "/v1/events", { body: {} })).rejects.toMatchObject({
      status: 0,
    });
    expect(hits).toBe(1);
  });

  it("retries a GET on a network error (idempotent)", async () => {
    let hits = 0;
    const fetch = (async () => {
      hits++;
      if (hits < 2) throw new Error("ECONNRESET");
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof globalThis.fetch;
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, fetch });

    const out = await http.request("GET", "/v1/admin/users");

    expect(out).toEqual([{ id: 1 }]);
    expect(hits).toBe(2);
  });

  it("gives up after maxRetries and throws the last error", async () => {
    const { fetch, calls } = stubFetch([
      { status: 429, json: { error: "1" } },
      { status: 429, json: { error: "2" } },
      { status: 429, json: { error: "3" } },
    ]);
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, fetch });

    await expect(http.request("POST", "/x", { body: {} })).rejects.toMatchObject({
      status: 429,
    });
    expect(calls).toHaveLength(3); // 1 initial + 2 retries
  });

  it("does not retry when retry is disabled (default)", async () => {
    const { fetch, calls } = stubFetch([{ status: 429, json: { error: "x" } }]);
    const http = new HttpClient({ baseUrl: BASE, fetch });

    await expect(http.request("GET", "/x")).rejects.toBeInstanceOf(GatewardError);
    expect(calls).toHaveLength(1);
  });

  it("does not retry a plain 500 (may have executed)", async () => {
    const { fetch, calls } = stubFetch([{ status: 500, json: { error: "boom" } }]);
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, fetch });

    await expect(http.request("POST", "/x", { body: {} })).rejects.toMatchObject({
      status: 500,
    });
    expect(calls).toHaveLength(1);
  });

  it("fires onRetry with attempt + status", async () => {
    const onRetry = vi.fn();
    const { fetch } = stubFetch([{ status: 429, json: {} }, { json: {} }]);
    const http = new HttpClient({
      baseUrl: BASE,
      retry: RETRY,
      hooks: { onRetry },
      fetch,
    });

    await http.request("GET", "/x");

    expect(onRetry).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, status: 429, path: "/x" }),
    );
  });
});

describe("HttpClient in a browser", () => {
  it("calls fetch detached, as browsers require", async () => {
    let receiver: unknown = "not called";
    const native = function (this: unknown) {
      receiver = this;
      return Promise.resolve(new Response("{}", { status: 200 }));
    } as typeof fetch;
    vi.stubGlobal("fetch", native);
    try {
      await new HttpClient({ baseUrl: "https://core.test" }).request("GET", "/x");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(receiver).toBeUndefined();
  });
});

/** Answers only when its signal fires, like a server that hangs. */
const hang = (seen: Array<AbortSignal | undefined> = []) =>
  ((_: string, init?: RequestInit) => {
    seen.push(init?.signal ?? undefined);
    if (init?.signal?.aborted) return Promise.reject(init.signal.reason);
    return new Promise((_ok, fail) =>
      init?.signal?.addEventListener("abort", () => fail(init.signal!.reason)),
    );
  }) as unknown as typeof globalThis.fetch;

describe("HttpClient time limit", () => {
  it("gives up on each attempt and retries only what is safe to repeat", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const http = new HttpClient({ baseUrl: BASE, retry: RETRY, timeoutMs: 10, fetch: hang(seen) });

    const failure = await http.request("GET", "/v1/events").catch((e) => e);
    expect(failure).toBeInstanceOf(GatewardError);
    expect(failure).toMatchObject({ status: 0, message: expect.stringContaining("timed out after 10 ms") });
    expect(seen).toHaveLength(3);
    expect(seen.every((signal) => signal?.aborted)).toBe(true);

    await expect(http.request("POST", "/v1/events", { body: {} })).rejects.toMatchObject({ status: 0 });
    expect(seen).toHaveLength(4);
  });

  it("covers a body that never ends and a fetch that ignores signals", async () => {
    const stuck = new Response(new ReadableStream());
    const body = new HttpClient({ baseUrl: BASE, timeoutMs: 10, fetch: async () => stuck });
    await expect(body.request("GET", "/x")).rejects.toMatchObject({ status: 0 });

    const deaf = new HttpClient({ baseUrl: BASE, timeoutMs: 10, fetch: () => new Promise(() => {}) });
    await expect(deaf.request("GET", "/x")).rejects.toMatchObject({ status: 0 });
  });

  it("is set from the clients an app uses", async () => {
    const opts = { baseUrl: BASE, appId: "app-123", timeoutMs: 10, fetch: hang() };
    await expect(new GatewardAuth(opts).getAppConfig()).rejects.toMatchObject({ status: 0 });
    const server = new GatewardServer({ ...opts, apiKey: "gw_test_key" });
    await expect(server.listEvents()).rejects.toMatchObject({ status: 0 });
  });

  it("is there without asking for it, and can be turned off", async () => {
    vi.useFakeTimers();
    const opts = { baseUrl: BASE, appId: "app-123", fetch: hang() };
    const ended = { app: false, server: false, never: false };
    new GatewardAuth(opts).getAppConfig().catch(() => (ended.app = true));
    new GatewardServer({ ...opts, apiKey: "gw_test_key" }).listEvents().catch(() => (ended.server = true));
    new GatewardAuth({ ...opts, timeoutMs: 0 }).getAppConfig().catch(() => (ended.never = true));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(ended).toEqual({ app: true, server: false, never: false });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(ended).toEqual({ app: true, server: true, never: false });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(ended.never).toBe(false);
    vi.useRealTimers();
  });
});

describe("HttpClient when the caller gives up", () => {
  it.each([
    ["GET", undefined],
    ["GET", 5_000],
    ["POST", undefined],
  ])("rejects a %s with AbortError, without retrying or reporting it", async (method, timeoutMs) => {
    const hooks = { onRetry: vi.fn(), onError: vi.fn() };
    const http = new HttpClient({
      baseUrl: BASE,
      retry: RETRY,
      hooks,
      fetch: hang(),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    const abort = new AbortController();
    const asked = http.request(method, "/v1/events", { signal: abort.signal });

    abort.abort();

    await expect(asked).rejects.toMatchObject({ name: "AbortError" });
    await expect(http.request(method, "/x", { signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(hooks.onRetry).not.toHaveBeenCalled();
    expect(hooks.onError).not.toHaveBeenCalled();
  });

  it("leaves nothing listening on a signal that outlives the request", async () => {
    const { signal } = new AbortController();
    const on = vi.spyOn(signal, "addEventListener");
    const off = vi.spyOn(signal, "removeEventListener");
    const { fetch } = stubFetch([{ status: 503 }, { status: 503 }, { json: { ok: 1 } }]);

    await new HttpClient({ baseUrl: BASE, retry: RETRY, fetch }).request("GET", "/v1/events", { signal });

    expect(on.mock.calls.length).toBeGreaterThan(3);
    expect(off.mock.calls.length).toBe(on.mock.calls.length);
  });
});
