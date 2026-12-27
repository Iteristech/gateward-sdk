// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import {
  EmailCodeRequiredError,
  GatewardAuth,
  GatewardError,
  MemoryStorage,
  MfaRequiredError,
} from "../src/index.js";
import { GatewardProvider, useAuth, type GatewardContextValue } from "../src/react.js";
import { fakeAccessToken, stubFetch, type StubResponse } from "./helpers.js";

const signedIn: StubResponse = {
  json: {
    access_token: fakeAccessToken(Math.floor(Date.now() / 1000) + 900),
    refresh_token: "refresh-1",
    token_type: "Bearer",
    expires_in: 900,
  },
};
const me: StubResponse = { json: { user_id: "u1", email: "ana@app.com", metadata: {} } };
const mailed: StubResponse = {
  status: 403,
  json: { error: "email_code_required", confirm_token: "confirm-1" },
};
const owesFactor: StubResponse = {
  status: 403,
  json: { error: "mfa_required", mfa_token: "challenge-1", enrolled: false },
};
const wrongCode: StubResponse = { status: 400, json: { error: "invalid code" } };
const unauthorized: StubResponse = { status: 401, json: { error: "unauthorized" } };

function client(responses: StubResponse[]) {
  const { fetch, calls } = stubFetch(responses);
  const storage = new MemoryStorage();
  const auth = new GatewardAuth({ baseUrl: "https://core.test", appId: "app-123", storage, fetch });
  return { auth, calls };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => expect.unreachable("should have thrown"),
    (err: unknown) => err,
  );

describe("a sign-in that looks like someone else's", () => {
  it("throws its own error, without the token in its fields, and ends with the code", async () => {
    const { auth, calls } = client([mailed, wrongCode, signedIn]);

    const err = (await failure(auth.login("ana", "pw"))) as EmailCodeRequiredError;

    expect(err).toBeInstanceOf(EmailCodeRequiredError);
    expect(err).toBeInstanceOf(GatewardError);
    expect(err).not.toBeInstanceOf(MfaRequiredError);
    expect(JSON.stringify({ ...err })).not.toContain("confirm-1");

    expect(await failure(auth.confirmLogin(err.confirmToken, "000000"))).toMatchObject({ status: 400 });
    const tokens = await auth.confirmLogin(err.confirmToken, "123456");
    expect(tokens.refreshToken).toBe("refresh-1");
    expect(calls[2]).toMatchObject({
      url: "https://core.test/v1/auth/login/code",
      body: { confirm_token: "confirm-1", code: "123456" },
    });
  });
});

describe("GatewardProvider with an emailed code", () => {
  let ctx: GatewardContextValue;

  function App() {
    ctx = useAuth();
    const name = ctx.mfaChallenge
      ? "factor"
      : ctx.emailCodeChallenge
        ? "mailbox"
        : ctx.isAuthenticated
          ? "home"
          : ctx.status === "loading"
            ? "loading"
            : "password";
    return <span data-testid="screen">{name}</span>;
  }

  const shows = (name: string) =>
    waitFor(() => expect(screen.getByTestId("screen").textContent).toBe(name));
  const press = (action: () => Promise<unknown>) =>
    act(() => action().then(() => undefined, (err: { status?: number }) => err));

  async function askedForTheCode(rest: StubResponse[]) {
    const { auth } = client([mailed, ...rest]);
    render(<GatewardProvider auth={auth} children={<App />} />);
    await shows("password");
    await press(() => ctx.login("ana@app.com", "pw"));
    await shows("mailbox");
    expect(ctx.error).toBeNull();
  }

  afterEach(cleanup);

  it("goes from the password to the mailbox to signed in", async () => {
    await askedForTheCode([wrongCode, signedIn, me]);
    await press(() => ctx.confirmLogin("000000"));
    await shows("mailbox");
    expect(ctx.error?.message).toContain("invalid code");
    await press(() => ctx.confirmLogin("123456"));
    await shows("home");
    expect(ctx.emailCodeChallenge).toBeNull();
  });

  it("moves on to the second factor when the app also requires it", async () => {
    await askedForTheCode([owesFactor]);
    await press(() => ctx.confirmLogin("123456"));
    await shows("factor");
    expect(ctx.emailCodeChallenge).toBeNull();
  });

  it("goes back to the password when it expired or the person gives up", async () => {
    await askedForTheCode([unauthorized]);
    expect(await press(() => ctx.confirmLogin("123456"))).toMatchObject({ status: 401 });
    await shows("password");
    cleanup();

    await askedForTheCode([]);
    act(() => ctx.cancelMfa());
    await shows("password");
    expect(await press(() => ctx.confirmLogin("1"))).toMatchObject({
      message: expect.stringContaining("no sign-in"),
    });
  });
});
