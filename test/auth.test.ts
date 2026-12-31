import { describe, it, expect } from "vitest";
import { GatewardAuth } from "../src/index.js";
import { stubFetch, fakeAccessToken, type StubResponse } from "./helpers.js";

const BASE = "https://core.test";
const APP = "app-123";

function tokenResponse(exp: number, scopes: string[] = []): StubResponse {
  return {
    json: {
      access_token: fakeAccessToken(exp, scopes),
      refresh_token: `refresh-${exp}`,
      token_type: "Bearer",
      expires_in: exp - Math.floor(Date.now() / 1000),
    },
  };
}

const future = () => Math.floor(Date.now() / 1000) + 900;
const past = () => Math.floor(Date.now() / 1000) - 10;

describe("GatewardAuth", () => {
  it("login sends app-id header and persists tokens", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(future())]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });

    const set = await auth.login("a@b.co", "pw");

    expect(calls[0]!.url).toBe(`${BASE}/v1/auth/login`);
    expect(calls[0]!.headers["x-gateward-app-id"]).toBe(APP);
    expect(calls[0]!.body).toEqual({ email: "a@b.co", password: "pw" });
    expect(set.accessToken).toContain(".");
    expect(await auth.getAccessToken()).toBe(set.accessToken);
  });

  it("sends an explicit device id as X-Gateward-Device-Id", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(future())]);
    const auth = new GatewardAuth({
      baseUrl: BASE,
      appId: APP,
      deviceId: "dev-fixed-1",
      fetch,
    });

    await auth.login("a@b.co", "pw");

    expect(calls[0]!.headers["x-gateward-device-id"]).toBe("dev-fixed-1");
  });

  it("omits the device id header when disabled", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(future())]);
    const auth = new GatewardAuth({
      baseUrl: BASE,
      appId: APP,
      deviceId: false,
      fetch,
    });

    await auth.login("a@b.co", "pw");

    expect(calls[0]!.headers["x-gateward-device-id"]).toBeUndefined();
  });

  it("getAccessToken refreshes when the token is near expiry", async () => {
    // Captured once: re-calling past()/future() in the asserts flakes when the
    // clock crosses a second boundary mid-test.
    const expired = past();
    const fresh = future();
    const { fetch, calls } = stubFetch([
      tokenResponse(expired), // login → already-expired access token
      tokenResponse(fresh), // refresh → fresh token
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    const loginSet = await auth.login("a@b.co", "pw");

    const token = await auth.getAccessToken();

    expect(calls[1]!.url).toBe(`${BASE}/v1/auth/refresh`);
    expect(calls[1]!.body).toEqual({ refresh_token: `refresh-${expired}` });
    // Returned the freshly-refreshed token, not the expired login one.
    expect(token).not.toBe(loginSet.accessToken);
    expect(token).toBe(fakeAccessToken(fresh));
  });

  it("coalesces concurrent refreshes into a single request", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse(past()),
      tokenResponse(future()),
      tokenResponse(future()),
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    await Promise.all([
      auth.getAccessToken(),
      auth.getAccessToken(),
      auth.getAccessToken(),
    ]);

    const refreshCalls = calls.filter((c) => c.url.endsWith("/v1/auth/refresh"));
    expect(refreshCalls).toHaveLength(1);
  });

  it("authedRequest retries once after a 401 by refreshing", async () => {
    const { fetch, calls } = stubFetch([
      tokenResponse(future()),
      { status: 401, json: { error: "unauthorized" } }, // first GET rejected
      tokenResponse(future()), // refresh
      { json: [{ id: "s1" }] }, // retried GET
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    const sessions = await auth.listSessions();

    expect(sessions).toEqual([{ id: "s1" }]);
    expect(calls.map((c) => c.url)).toContain(`${BASE}/v1/auth/refresh`);
  });

  it("authedRequest stops when its signal fires, and does not refresh", async () => {
    const { fetch, calls } = stubFetch([tokenResponse(future())]);
    const waiting = (url: string, init?: RequestInit) => {
      if (!url.endsWith("/v1/events")) return fetch(url, init);
      return new Promise<Response>((_, fail) =>
        init?.signal?.addEventListener("abort", () => fail(init.signal?.reason)),
      );
    };
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, retry: true, fetch: waiting as typeof fetch });
    await auth.login("a@b.co", "pw");
    const abort = new AbortController();
    const asked = auth.authedRequest("GET", "/v1/events", { signal: abort.signal });
    setTimeout(() => abort.abort());

    await expect(asked).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(1);
  });

  it("listMyApps asks for the apps of the caller", async () => {
    const apps = [{ app_id: APP, name: "Shop", role: "member", status: "active", is_current: true }];
    const { fetch, calls } = stubFetch([tokenResponse(future()), { json: apps }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    expect(await auth.listMyApps()).toEqual(apps);
    expect(calls[1]?.url).toBe(`${BASE}/v1/auth/me/apps`);
  });

  it("logout clears tokens even if the server call fails", async () => {
    const { fetch } = stubFetch([
      tokenResponse(future()),
      { status: 500, json: { error: "internal error" } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    await auth.logout();

    await expect(auth.getAccessToken()).rejects.toMatchObject({ status: 401 });
  });

  it("drops the session when refresh is rejected", async () => {
    const { fetch } = stubFetch([
      tokenResponse(past()),
      { status: 401, json: { error: "unauthorized" } },
    ]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.login("a@b.co", "pw");

    await expect(auth.getAccessToken()).rejects.toMatchObject({ status: 401 });
    // Session cleared → a second call still fails, without another network hit.
    await expect(auth.getAccessToken()).rejects.toMatchObject({ status: 401 });
  });
});
