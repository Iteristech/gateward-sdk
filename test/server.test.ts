import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect } from "vitest";
import { GatewardServer } from "../src/server.js";
import { stubFetch } from "./helpers.js";

const BASE = "https://core.test";
const KEY = "gw_test_key";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("GatewardServer", () => {
  it("sendEvent posts to /v1/events with the API key and namespaced type", async () => {
    const { fetch, calls } = stubFetch([{ status: 202 }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await server.sendEvent({
      eventType: "app.checkout.completed",
      metadata: { amount: 42 },
    });

    expect(calls[0]!.url).toBe(`${BASE}/v1/events`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
    expect(calls[0]!.body).toEqual({
      event_type: "app.checkout.completed",
      metadata: { amount: 42 },
    });
  });

  it("listEvents drops undefined query params", async () => {
    const { fetch, calls } = stubFetch([{ json: [] }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await server.listEvents({ eventType: "app.x", limit: 10 });

    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/v1/events");
    expect(url.searchParams.get("event_type")).toBe("app.x");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(url.searchParams.has("user_id")).toBe(false);
  });

  it("getMetrics asks for one app, with the key", async () => {
    const { fetch, calls } = stubFetch([{ json: { days: [], active_users: 3 } }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    expect((await server.getMetrics("app-1", { days: 30 })).active_users).toBe(3);

    expect(calls[0]!.url).toBe(`${BASE}/v1/apps/app-1/metrics?days=30`);
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });

  it("blocks an account and lets it back in, with the reason", async () => {
    const change = { status: "blocked", cause: "abuse", reason: "sells accounts" };
    const { fetch, calls } = stubFetch([
      { json: [{ id: "u 1" }], headers: { "x-total-count": "41" } },
      { json: { id: "u 1" } },
      { status: 204 },
      { status: 204 },
      { json: [change] },
    ]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    const found = await server.findAccounts({ email: "ana@", status: "active", limit: 5 });
    expect(found).toEqual({ accounts: [{ id: "u 1" }], total: 41 });
    expect((await server.getAccount("u 1")).id).toBe("u 1");
    await server.blockAccount("u 1", { cause: "abuse", reason: "sells accounts" });
    await server.unblockAccount("u 1", "it was a mistake");
    expect(await server.getAccountHistory("u 1")).toEqual([change]);

    expect(calls.map((c) => `${c.method} ${c.url.slice(BASE.length)}`)).toEqual([
      "GET /v1/admin/users?q=ana%40&status=active&limit=5",
      "GET /v1/admin/users/u%201",
      "PATCH /v1/admin/users/u%201",
      "PATCH /v1/admin/users/u%201",
      "GET /v1/admin/users/u%201/status-history",
    ]);
    expect(calls[2]!.body).toEqual({ account_status: "blocked", cause: "abuse", reason: "sells accounts" });
    expect(calls[3]!.body).toEqual({ account_status: "active", reason: "it was a mistake" });
    expect(calls.every((c) => c.headers["x-api-key"] === KEY)).toBe(true);
  });

  it("surfaces a 429 as a GatewardError", async () => {
    const { fetch } = stubFetch([
      { status: 429, json: { error: "too many requests" } },
    ]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(
      server.sendEvent({ eventType: "app.x.y" }),
    ).rejects.toMatchObject({ status: 429, isRateLimited: true });
  });
});

describe("GatewardServer user metadata", () => {
  it("getUserMetadata GETs and unwraps metadata", async () => {
    const { fetch, calls } = stubFetch([{ json: { metadata: { tier: "gold" } } }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });
    const meta = await server.getUserMetadata("u1");
    expect(meta).toEqual({ tier: "gold" });
    expect(calls[0]!.url).toBe(`${BASE}/v1/users/u1/metadata`);
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });

  it("updateUserMetadata PATCHes the patch under metadata", async () => {
    const { fetch, calls } = stubFetch([{ json: { metadata: { tier: "gold", flag: true } } }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });
    const meta = await server.updateUserMetadata("u1", { flag: true });
    expect(meta).toEqual({ tier: "gold", flag: true });
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.body).toEqual({ metadata: { flag: true } });
  });
});

describe("ids in request paths", () => {
  it("stay one segment whatever they contain", async () => {
    const { fetch, calls } = stubFetch([{ json: { metadata: {} } }, { json: {} }]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await server.getUserMetadata("../apps/x?y#z");
    await server.getMember("a/b", "u1");

    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/v1/users/..%2Fapps%2Fx%3Fy%23z/metadata`,
      `${BASE}/v1/apps/a%2Fb/members/u1`,
    ]);
  });

  it.each(["", ".", ".."])("reject %j, which would be another endpoint", async (id) => {
    const { fetch, calls } = stubFetch([]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(server.getUserMetadata(id)).rejects.toThrow(/refusing GET/);
    await expect(server.revokeInvitation("a1", id)).rejects.toThrow(/refusing DELETE/);
    expect(calls).toEqual([]);
  });
});

describe("where the API key goes", () => {
  it("is never to the host of a redirect", async () => {
    const reached: unknown[] = [];
    const elsewhere = createServer((req, res) => {
      reached.push(req.headers["x-api-key"]);
      res.end("[]");
    });
    const there = await listen(elsewhere);
    const core = createServer((_req, res) => res.writeHead(307, { location: `${there}/v1/events` }).end());
    const server = new GatewardServer({ baseUrl: await listen(core), apiKey: KEY });

    await expect(server.listEvents()).rejects.toThrow(/307: the address redirects/);
    await expect(server.sendEvent({ eventType: "app.x" })).rejects.toMatchObject({ status: 307 });
    expect(reached).toEqual([]);

    core.close();
    elsewhere.close();
  });

  it.each(["http://core.example.com", "http://10.0.0.4:8080", "http://localhost.example.com", "http://127.example.com"])(
    "is not over %s, unless told to",
    (baseUrl) => {
      const { fetch } = stubFetch([]);
      expect(() => new GatewardServer({ baseUrl, apiKey: KEY, fetch })).toThrow(/must be https/);
      expect(() => new GatewardServer({ baseUrl, apiKey: KEY, fetch, allowHttp: true })).not.toThrow();
    },
  );

  it.each(["http://localhost:8080", "http://core.localhost", "http://127.0.0.1:8080", "http://[::1]:8080"])(
    "is over %s, which stays in this machine",
    (baseUrl) => {
      const { fetch } = stubFetch([]);
      expect(() => new GatewardServer({ baseUrl, apiKey: KEY, fetch })).not.toThrow();
    },
  );
});
