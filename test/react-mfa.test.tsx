// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import {
  GatewardAuth,
  MemoryStorage,
  hasSessionMarker,
  withSessionMarker,
} from "../src/index.js";
import { GatewardProvider, useAuth, type GatewardContextValue } from "../src/react.js";
import { fakeAccessToken, stubFetch, type StubResponse } from "./helpers.js";

const CODES = ["AAAA-BBBB-CCCC-DDDD"];
const session = {
  access_token: fakeAccessToken(Math.floor(Date.now() / 1000) + 900),
  refresh_token: "refresh-1",
  token_type: "Bearer",
  expires_in: 900,
};
const signedIn: StubResponse = { json: session };
const me: StubResponse = { json: { user_id: "u1", email: "ana@app.com", metadata: {} } };
const wrongCode: StubResponse = { status: 400, json: { error: "invalid code" } };
const unauthorized: StubResponse = { status: 401, json: { error: "unauthorized" } };
const owed = (enrolled = true): StubResponse => ({
  status: 403,
  json: { error: "mfa_required", mfa_token: "challenge-1", enrolled },
});

let ctx: GatewardContextValue;
let screens: string[];

/** Gates its screens the way an app does, and remembers which ones it showed. */
function App() {
  ctx = useAuth();
  const name = ctx.recoveryCodes
    ? "codes"
    : ctx.mfaChallenge
      ? "code"
      : ctx.isAuthenticated
        ? "home"
        : ctx.status === "loading"
          ? "loading"
          : "password";
  if (screens.at(-1) !== name) screens.push(name);
  return <span data-testid="screen">{name}</span>;
}

async function mount(responses: StubResponse[]) {
  const { fetch, calls } = stubFetch(responses);
  const auth = new GatewardAuth({
    baseUrl: "https://core.test",
    appId: "app-123",
    storage: withSessionMarker(new MemoryStorage()),
    fetch,
  });
  render(<GatewardProvider auth={auth} children={<App />} />);
  await shows("password");
  return { auth, calls };
}

const shows = (name: string) =>
  waitFor(() => expect(screen.getByTestId("screen").textContent).toBe(name));

/** Runs a context action like an event handler, and returns its failure. */
const press = (action: () => Promise<unknown>) =>
  act(() => action().then(() => undefined, (err: { status?: number }) => err));

const login = () => press(() => ctx.login("ana@app.com", "pw"));
const verify = (code: string) => press(() => ctx.verifyMfa(code));

beforeEach(() => (screens = []));
afterEach(cleanup);

describe("GatewardProvider with a second factor", () => {
  it("goes from the password to the code to signed in", async () => {
    const { calls } = await mount([owed(), signedIn, me]);

    await login();
    await shows("code");
    expect(ctx.error).toBeNull();
    expect(ctx.status).toBe("unauthenticated");
    expect(hasSessionMarker(document.cookie)).toBe(false);

    await verify("123456");
    await shows("home");

    expect(screens).toEqual(["loading", "password", "code", "home"]);
    expect(ctx.user?.email).toBe("ana@app.com");
    expect(hasSessionMarker(document.cookie)).toBe(true);
    expect(calls.map((c) => c.url).join()).not.toContain("challenge-1");
  });

  it("asks again after a wrong code", async () => {
    const { calls } = await mount([owed(), wrongCode, signedIn, me]);
    await login();

    await verify("000000");
    await shows("code");
    expect(ctx.error?.message).toContain("invalid code");

    await verify("123456");
    await shows("home");
    expect(calls[2]!.body).toEqual({ mfa_token: "challenge-1", code: "123456" });
    expect(ctx.error).toBeNull();
  });

  it("goes back to the password when the challenge expired", async () => {
    await mount([owed(), unauthorized]);
    await login();

    expect(await verify("123456")).toMatchObject({ status: 401 });

    await shows("password");
    expect(ctx.error?.message).toContain("401");
  });

  it("goes back to the password when the person gives up", async () => {
    await mount([owed(), wrongCode]);
    await login();
    await verify("000000");

    act(() => ctx.cancelMfa());

    await shows("password");
    expect(ctx.error).toBeNull();
    expect(await verify("123456")).toMatchObject({ message: expect.stringContaining("no sign-in") });
  });

  it("does not leave the code form over a user that failed to load", async () => {
    await mount([owed(), signedIn, { status: 503 }, me]);
    await login();
    await verify("123456");

    await shows("loading");
    expect(ctx.sessionError?.message).toContain("503");

    await press(() => ctx.refreshUser());
    await shows("home");
  });

  it("enrolls on the way in and keeps the recovery codes on screen", async () => {
    const enrollment = { secret: "SECRET", otpauth_uri: "otpauth://totp/x" };
    const { auth } = await mount([
      owed(false),
      { json: enrollment },
      { json: { recovery_codes: CODES, session } },
      me,
      unauthorized,
    ]);
    await press(() => ctx.register("ana@app.com", "pw"));
    await shows("code");
    expect(ctx.mfaChallenge?.enrolled).toBe(false);

    let secret = "";
    await press(async () => (secret = (await ctx.enrollMfa()).secret));
    expect(secret).toBe("SECRET");
    await press(() => ctx.confirmMfa("123456"));
    await waitFor(() => expect(ctx.isAuthenticated).toBe(true));
    await shows("codes");
    expect(ctx.recoveryCodes).toEqual(CODES);

    await press(() => auth.refresh());
    expect(ctx.status).toBe("unauthenticated");
    await shows("codes");

    act(() => ctx.dismissRecoveryCodes());
    await shows("password");
  });

  it("does not leave recovery codes behind for whoever comes next", async () => {
    const { auth } = await mount([
      owed(false),
      { json: { recovery_codes: CODES, session } },
      me,
      { status: 204 },
    ]);
    await login();
    await press(() => ctx.confirmMfa("123456"));
    await shows("codes");

    await press(() => auth.logout());

    await shows("password");
    expect(ctx.recoveryCodes).toBeNull();
  });
});
