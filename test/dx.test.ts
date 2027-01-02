import { describe, it, expect, vi } from "vitest";
import { GatewardAuth, createWebStorage, type FetchLike } from "../src/index.js";
import { GatewardServer } from "../src/server.js";
import { stubFetch, fakeAccessToken, type StubResponse } from "./helpers.js";

const BASE = "https://core.test";
const APP = "app-1";
const future = () => Math.floor(Date.now() / 1000) + 900;

function token(): StubResponse {
  return {
    json: {
      access_token: fakeAccessToken(future()),
      refresh_token: "r",
      token_type: "Bearer",
      expires_in: 900,
    },
  };
}

describe("observability hooks", () => {
  it("fires onRequest + onResponse on success", async () => {
    const onRequest = vi.fn();
    const onResponse = vi.fn();
    const { fetch } = stubFetch([token()]);
    const auth = new GatewardAuth({
      baseUrl: BASE,
      appId: APP,
      hooks: { onRequest, onResponse },
      fetch,
    });
    await auth.login("a@b.co", "pw");
    expect(onRequest).toHaveBeenCalledWith({
      method: "POST",
      path: "/v1/auth/login",
    });
    expect(onResponse).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/v1/auth/login", status: 200 }),
    );
  });

  it("fires onError on a non-2xx", async () => {
    const onError = vi.fn();
    const { fetch } = stubFetch([{ status: 401, json: { error: "nope" } }]);
    const auth = new GatewardAuth({
      baseUrl: BASE,
      appId: APP,
      hooks: { onError },
      fetch,
    });
    await expect(auth.login("a@b.co", "pw")).rejects.toBeDefined();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/v1/auth/login" }),
    );
    expect(onError.mock.calls[0]![0].error.status).toBe(401);
  });

  it("never see whom a search was for", async () => {
    const onError = vi.fn();
    const fetch = (async (url: string) => {
      throw new TypeError(`error sending request for url (${url})`);
    }) as unknown as FetchLike;
    const server = new GatewardServer({ baseUrl: BASE, apiKey: "gw_key", hooks: { onError }, fetch });
    const error = await server.findAccounts({ email: "ana@example.com", limit: 5 }).catch(String);
    expect(error).toContain("error sending request for url (https://core.test/v1/admin/users)");
    expect(onError.mock.calls[0]![0].error.message).not.toContain("ana");
  });

  it("never see the token of an unsubscribe link", async () => {
    const TOKEN = "a1b2/c3d4";
    const sent: string[] = [];
    const seen: unknown[] = [];
    const see = (info: object) => void seen.push(info, ...Object.values(info));
    const hooks = { onRequest: see, onResponse: see, onError: see, onRetry: see };
    const answers = [429, 400, 0, 200];
    const fetch = (async (url: string) => {
      sent.push(url);
      const status = answers.shift()!;
      // Deno and Bun put the address in the error.
      if (!status) throw new TypeError(`error sending request for url (${url})`);
      return new Response("{}", { status });
    }) as unknown as FetchLike;
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, hooks, fetch, retry: { baseDelayMs: 1 } });

    const errors = [
      await auth.unsubscribeFromList(TOKEN).catch(String),
      await auth.unsubscribeFromList(TOKEN).catch(String),
    ];
    await auth.unsubscribeFromList(TOKEN);

    expect(sent).toHaveLength(4);
    expect(sent.every((url) => url.endsWith("/a1b2%2Fc3d4"))).toBe(true);
    expect(errors[1]).toContain("network error calling POST /v1/lists/unsubscribe/:token");
    const told = [...errors, ...seen.map((value) => (value instanceof Error ? value.message : JSON.stringify(value)))];
    expect(told.length).toBeGreaterThan(10);
    expect(told.join()).not.toContain("a1b2");
  });
});

describe("auth recovery endpoints", () => {
  it("forgotPassword posts to the right path with app-id", async () => {
    const { fetch, calls } = stubFetch([{ json: { message: "ok" } }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.forgotPassword("a@b.co");
    expect(calls[0]!.url).toBe(`${BASE}/v1/auth/forgot-password`);
    expect(calls[0]!.headers["x-gateward-app-id"]).toBe(APP);
    expect(calls[0]!.body).toEqual({ email: "a@b.co" });
  });

  it("resetPassword sends token + new_password", async () => {
    const { fetch, calls } = stubFetch([{ status: 204 }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.resetPassword("tok-1", "newpass123");
    expect(calls[0]!.url).toBe(`${BASE}/v1/auth/reset-password`);
    expect(calls[0]!.body).toEqual({ token: "tok-1", new_password: "newpass123" });
  });

  it("verifyEmail sends the password, and leaves it out for a code that joins an app", async () => {
    const { fetch, calls } = stubFetch([{ status: 204 }, { status: 204 }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await auth.verifyEmail("tok-1", "the-password");
    await auth.verifyEmail("tok-2");
    expect(calls[0]!.url).toBe(`${BASE}/v1/auth/verify-email`);
    expect(calls.map((c) => c.body)).toEqual([
      { token: "tok-1", password: "the-password" },
      { token: "tok-2" },
    ]);
  });

  it("a wrong password in verifyEmail is told apart from a bad code", async () => {
    const body = { error: "wrong password", code: "wrong_password" };
    const { fetch } = stubFetch([{ status: 401, json: body }]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, fetch });
    await expect(auth.verifyEmail("tok-1", "mine")).rejects.toMatchObject({
      status: 401,
      code: "wrong_password",
    });
  });
});

describe("createWebStorage", () => {
  it("says there is none when the browser blocks it", () => {
    const blocked = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    try {
      expect(() => createWebStorage()).toThrow("no Web Storage available in this runtime");
    } finally {
      if (blocked) Object.defineProperty(globalThis, "localStorage", blocked);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});

describe("timezone header", () => {
  it("sends X-Gateward-Timezone from GatewardAuth", async () => {
    const { fetch, calls } = stubFetch([token()]);
    const auth = new GatewardAuth({
      baseUrl: BASE,
      appId: APP,
      timezone: "America/Argentina/Buenos_Aires",
      fetch,
    });
    await auth.login("a@b.co", "pw");
    expect(calls[0]!.headers["x-gateward-timezone"]).toBe(
      "America/Argentina/Buenos_Aires",
    );
  });

  it("omits the timezone header when disabled", async () => {
    const { fetch, calls } = stubFetch([token()]);
    const auth = new GatewardAuth({ baseUrl: BASE, appId: APP, timezone: false, fetch });
    await auth.login("a@b.co", "pw");
    expect(calls[0]!.headers["x-gateward-timezone"]).toBeUndefined();
  });
});
