// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { GatewardAuth, createWebStorage } from "../src/index.js";
import { GatewardProvider, useAuth, type GatewardContextValue } from "../src/react.js";
import { fakeAccessToken, memoryArea, stubFetch, type StubResponse } from "./helpers.js";

const KEY = "gateward.tokens";
const BASE = { baseUrl: "https://core.test", appId: "app-123" };
const me: StubResponse = { json: { user_id: "u1", email: "ana@app.com", metadata: {} } };
const unauthorized: StubResponse = { status: 401, json: { error: "unauthorized" } };
const stored = JSON.stringify({
  accessToken: fakeAccessToken(Math.floor(Date.now() / 1000) + 900, [], { sub: "u1" }),
  refreshToken: "refresh-1",
  expiresAt: Math.floor(Date.now() / 1000) + 900,
});

let ctx: GatewardContextValue;
let area: Storage;
let listening: Set<unknown>;

function Probe() {
  ctx = useAuth();
  return <span data-testid="status">{ctx.status}</span>;
}

const shows = (status: string) =>
  waitFor(() => expect(screen.getByTestId("status").textContent).toBe(status));

const signOutElsewhere = () =>
  act(async () => {
    area.removeItem(KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: KEY, oldValue: stored, newValue: null }),
    );
  });

beforeEach(() => {
  area = memoryArea();
  area.setItem(KEY, stored);
  listening = new Set();
  const { addEventListener, removeEventListener } = window;
  vi.spyOn(window, "addEventListener").mockImplementation((...args: unknown[]) => {
    if (args[0] === "storage") listening.add(args[1]);
    Reflect.apply(addEventListener, window, args);
  });
  vi.spyOn(window, "removeEventListener").mockImplementation((...args: unknown[]) => {
    if (args[0] === "storage") listening.delete(args[1]);
    Reflect.apply(removeEventListener, window, args);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the client <GatewardProvider config> builds", () => {
  const ui = (fetch: typeof globalThis.fetch, more = {}) => (
    <GatewardProvider config={{ ...BASE, storage: createWebStorage(KEY, area), fetch, ...more }}>
      <Probe />
    </GatewardProvider>
  );

  it("is one for as many renders as the parent makes", async () => {
    const { fetch, calls } = stubFetch([me, me, me]);
    const { rerender } = render(ui(fetch));
    await shows("authenticated");
    const { auth } = ctx;

    rerender(ui(fetch));
    rerender(ui(fetch));

    expect(ctx.auth).toBe(auth);
    expect(calls).toHaveLength(1);
    expect(listening.size).toBe(1);
  });

  it("is replaced, and stops listening, when the app changes", async () => {
    const { fetch, calls } = stubFetch([me, me]);
    const { rerender } = render(ui(fetch));
    await shows("authenticated");
    const { auth } = ctx;

    rerender(ui(fetch, { appId: "app-456" }));
    await waitFor(() => expect(calls).toHaveLength(2));

    expect(ctx.auth).not.toBe(auth);
    expect(calls[1]!.headers["x-gateward-app-id"]).toBe("app-456");
    expect(listening.size).toBe(1);
  });

  it("stops listening when the provider goes away", async () => {
    const { unmount } = render(ui(stubFetch([me]).fetch));
    await shows("authenticated");
    unmount();
    expect(listening.size).toBe(0);
  });

  it("still hears the other tabs under StrictMode, through one listener", async () => {
    render(<StrictMode>{ui(stubFetch([me, me]).fetch)}</StrictMode>);
    await shows("authenticated");
    expect(listening.size).toBe(1);

    await signOutElsewhere();
    await shows("unauthenticated");
  });

  it("does not listen when syncTabs is off", async () => {
    render(ui(stubFetch([me]).fetch, { syncTabs: false }));
    await shows("authenticated");
    expect(listening.size).toBe(0);
  });
});

it("leaves alone a client that came from outside", async () => {
  const { fetch } = stubFetch([me]);
  const auth = new GatewardAuth({ ...BASE, storage: createWebStorage(KEY, area), fetch });
  const dispose = vi.spyOn(auth, "dispose");
  const { unmount } = render(<GatewardProvider auth={auth} children={<Probe />} />);
  await shows("authenticated");

  unmount();

  expect(dispose).not.toHaveBeenCalled();
  expect(listening.size).toBe(1);
});

it.each([
  ["the server ends it", () => act(async () => void (await ctx.auth.refresh().catch(() => {})))],
  ["another tab signs out", signOutElsewhere],
])("leaves no challenge or error behind when %s", async (_, end) => {
  const { fetch } = stubFetch([
    me,
    { status: 403, json: { error: "mfa_required", mfa_token: "challenge", enrolled: true } },
    { status: 400, json: { error: "invalid code" } },
    unauthorized,
  ]);
  render(
    <GatewardProvider config={{ ...BASE, storage: createWebStorage(KEY, area), fetch }}>
      <Probe />
    </GatewardProvider>,
  );
  await shows("authenticated");
  const press = (step: () => Promise<unknown>) => act(async () => void (await step().catch(() => {})));
  await press(() => ctx.login("ana@app.com", "pw"));
  await press(() => ctx.verifyMfa("000000"));
  expect(ctx.mfaChallenge).not.toBeNull();
  expect(ctx.error?.message).toContain("invalid code");

  await end();

  await shows("unauthenticated");
  expect(ctx).toMatchObject({ user: null, mfaChallenge: null, emailCodeChallenge: null, error: null });
});
