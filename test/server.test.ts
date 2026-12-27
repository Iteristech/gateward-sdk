import { describe, it, expect } from "vitest";
import { GatewardServer } from "../src/server.js";
import { stubFetch } from "./helpers.js";

const BASE = "https://core.test";
const KEY = "gw_test_key";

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

  it.each([".", ".."])("reject %s, which the URL would resolve away", async (id) => {
    const { fetch, calls } = stubFetch([]);
    const server = new GatewardServer({ baseUrl: BASE, apiKey: KEY, fetch });

    await expect(server.getUserMetadata(id)).rejects.toThrow(/not valid ids/);
    await expect(server.revokeInvitation("a1", id)).rejects.toThrow(/not valid ids/);
    expect(calls).toEqual([]);
  });
});
