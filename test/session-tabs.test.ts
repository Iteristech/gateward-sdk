import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GatewardAuth,
  createWebStorage,
  type AuthEvent,
  type TokenSet,
} from "../src/index.js";
import { fakeCore, fakeLocks } from "./fake-core.js";
import { memoryArea } from "./helpers.js";

const REFRESH = "/v1/auth/refresh";
const LOGOUT = "/v1/auth/logout";
const ME = "/v1/auth/me";
const KEY = "gateward.tokens";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two tabs over one storage, with ana signed in from tab `a`. `idle` is what
 *  15 minutes without use do to the pair, on both sides. */
async function setup(opts: { idle?: boolean; grace?: boolean; timeoutMs?: number } = {}) {
  const core = fakeCore(opts);
  const area = memoryArea();
  const events: AuthEvent[] = [];
  const tab = () =>
    new GatewardAuth({
      baseUrl: "https://core.test",
      appId: "app-123",
      storage: createWebStorage(KEY, area),
      fetch: core.fetch,
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
  const [a, b] = [tab(), tab()];
  await a.login("ana", "pw");
  for (const auth of [a, b]) auth.onAuthStateChange((c) => events.push(c.event));
  const stored = () => JSON.parse(area.getItem(KEY) ?? "null") as TokenSet | null;
  if (opts.idle) {
    core.expireAccess();
    area.setItem(KEY, JSON.stringify({ ...stored(), expiresAt: 0 }));
  }
  return { core, a, b, area, events, stored };
}

beforeEach(() => vi.stubGlobal("navigator", { locks: fakeLocks() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the lost answer of a refresh", () => {
  it.each([
    ["the connection drops", undefined, async () => { throw new TypeError("fetch failed"); }],
    ["the time limit runs out", 40, () => sleep(120)],
  ])("is asked for again when %s", async (_, timeoutMs, lose) => {
    const { core, a, events, stored } = await setup({ idle: true, grace: true, ...(timeoutMs ? { timeoutMs } : {}) });
    core.net.after = async () => {
      core.net.after = async () => {};
      await lose();
    };
    const token = await a.getAccessToken();
    expect(token).toBe(stored()?.accessToken);
    expect(core.count(REFRESH)).toBe(2);
    expect([...core.sessions.values()][0]).toMatchObject({ status: "active", current: stored()?.refreshToken });
    expect(events).not.toContain("session_expired");
  });

  it("is not asked for again when another tab renewed meanwhile", async () => {
    vi.stubGlobal("navigator", {});
    const { core, a, b, events, stored } = await setup({ idle: true });
    core.net.before = async () => {
      core.net.before = async () => {};
      await b.getAccessToken();
      throw new TypeError("fetch failed");
    };
    expect(await a.getAccessToken()).toBe(stored()?.accessToken);
    expect(core.count(REFRESH)).toBe(2);
    expect([...core.sessions.values()][0]).toMatchObject({ status: "active", current: stored()?.refreshToken });
    expect(events).not.toContain("session_expired");
  });

  it("says there is no session when another tab signed out meanwhile", async () => {
    const { core, a, area } = await setup({ idle: true });
    core.net.before = async () => {
      area.removeItem(KEY);
      throw new TypeError("fetch failed");
    };
    await expect(a.getAccessToken()).rejects.toMatchObject({ status: 401 });
    expect(core.count(REFRESH)).toBe(1);
  });

  it("is asked for again only once, and the session stays", async () => {
    const { core, a, events, stored } = await setup({ idle: true, grace: true });
    core.net.before = async () => { throw new TypeError("fetch failed"); };
    await expect(a.getAccessToken()).rejects.toMatchObject({ status: 0 });
    expect(core.count(REFRESH)).toBe(2);
    expect(stored()).not.toBeNull();
    expect(events).toEqual([]);
  });
});

describe("tabs sharing one session", () => {
  it("refresh once when they wake up together", async () => {
    const { core, a, b } = await setup({ idle: true });
    core.net.after = () => sleep(5);

    const tokens = await Promise.all([a.getAccessToken(), b.getAccessToken()]);

    expect(core.count(REFRESH)).toBe(1);
    expect(tokens[0]).toBe(tokens[1]);
    expect(core.sessions.get("s1")!.status).toBe("active");
  });

  it("without locks, the loser keeps the pair the winner stores", async () => {
    vi.stubGlobal("navigator", {});
    const { core, a, b, events, stored } = await setup({ idle: true });
    core.net.after = () => sleep(core.count(REFRESH) === 1 ? 50 : 0);

    const winner = a.getAccessToken();
    await sleep(5);

    expect(await b.getAccessToken()).toBe(await winner);
    expect(stored()!.refreshToken).toBe("r2");
    expect(events).toEqual(["token_refreshed"]);
  });

  it("stop waiting for a tab that never releases the lock", async () => {
    vi.useFakeTimers();
    const { core, a } = await setup({ idle: true });
    void navigator.locks.request(`gateward.refresh:${KEY}`, {}, () => new Promise(() => {}));

    const token = a.getAccessToken();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(core.count(REFRESH)).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await token).toContain(".");
  });

  it("does not bring back a session that ended during a refresh", async () => {
    const { core, a, stored } = await setup();
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    core.net.after = (path) => (path === REFRESH ? held : Promise.resolve());

    const refresh = a.refresh();
    const outcome = expect(refresh).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(core.count(REFRESH)).toBe(1));
    await a.logout();
    answer();

    await outcome;
    expect(stored()).toBeNull();
  });

  it("never replays a request as the user who signed in meanwhile", async () => {
    const { core, a, b } = await setup();
    core.expireAccess();
    core.net.after = async (path) => {
      core.net.after = async () => {};
      if (path === ME) await b.login("bob", "pw");
    };

    await expect(a.updateProfile({ name: "Ana" })).rejects.toMatchObject({ status: 401 });
    expect(core.count(ME)).toBe(1);
  });

  it("does not cache the previous user's late answer", async () => {
    const { core, a } = await setup();
    core.net.after = (path) => sleep(path === ME ? 20 : 0);

    const late = a.getUser();
    await a.login("bob", "pw");
    await late;

    expect((await a.getUser()).user_id).toBe("bob");
  });

  it("do not refresh on every call when the device clock runs fast", async () => {
    const { core, a } = await setup();
    const fast = Date.now() + 20 * 60_000;
    core.net.after = async () => vi.spyOn(Date, "now").mockReturnValue(fast);

    await a.login("ana", "pw");
    await a.getAccessToken();

    expect(core.count(REFRESH)).toBe(0);
  });
});

describe("logout", () => {
  it("ends the server session after the access token expired", async () => {
    const { core, a, events, stored } = await setup({ idle: true });
    const onRevokeError = vi.fn();

    await a.logout({ onRevokeError });

    expect(core.sessions.get("s1")!.status).toBe("revoked");
    expect(stored()).toBeNull();
    expect(events).toEqual(["token_refreshed", "signed_out"]);
    expect(onRevokeError).not.toHaveBeenCalled();
  });

  it("says so when the server could not be reached, and still signs out", async () => {
    const { core, a, stored } = await setup({ idle: true });
    core.net.before = () => Promise.reject(new Error("offline"));
    const onRevokeError = vi.fn();

    await a.logout({ onRevokeError });

    expect(onRevokeError).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }));
    expect(stored()).toBeNull();
  });

  it("reports nothing when the server had already ended the session", async () => {
    const { core, a, events } = await setup({ idle: true });
    core.sessions.get("s1")!.status = "revoked";
    const onRevokeError = vi.fn();

    await a.logout({ onRevokeError });

    expect(onRevokeError).not.toHaveBeenCalled();
    expect(events).toEqual(["signed_out"]);
  });

  it("leaves alone a session another tab opened meanwhile", async () => {
    const { core, a, b, stored } = await setup();
    core.net.after = async (path) => path === LOGOUT && b.login("bob", "pw");

    await a.logout();

    expect(core.sessions.get("s1")!.status).toBe("revoked");
    expect(stored()!.refreshToken).toBe("r2");
  });
});

describe("a renewed pair the browser could not store", () => {
  it("keeps the session alive, and is stored once there is room", async () => {
    const { core, a, area, events, stored } = await setup({ idle: true });
    const spent = stored()!.refreshToken;
    const full = vi.spyOn(area, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    const first = await a.getAccessToken();
    expect(await a.getAccessToken()).toBe(first);
    const second = (await a.refresh()).accessToken;
    expect(second).not.toBe(first);
    expect(stored()!.refreshToken).toBe(spent);
    expect([...core.sessions.values()][0]!.status).toBe("active");

    full.mockRestore();
    const { refreshToken } = await a.refresh();
    expect(stored()!.refreshToken).toBe(refreshToken);
    expect(events).not.toContain("session_expired");
  });

  it("gives way to what another tab stored", async () => {
    const { a, b, area } = await setup({ idle: true });
    const full = vi.spyOn(area, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await a.getAccessToken();
    full.mockRestore();

    const theirs = await b.login("bob", "pw");

    expect(await a.getAccessToken()).toBe(theirs.accessToken);
  });

  it("does not hide that a sign-in was not stored", async () => {
    const { a, area } = await setup();
    vi.spyOn(area, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(a.login("ana", "pw")).rejects.toMatchObject({ name: "QuotaExceededError" });
  });
});
