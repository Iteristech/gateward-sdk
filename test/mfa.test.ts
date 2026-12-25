import { describe, expect, it } from "vitest";
import {
  GatewardAuth,
  GatewardError,
  MfaRequiredError,
  createWebStorage,
  type AuthEvent,
} from "../src/index.js";
import { fakeAccessToken, memoryArea, stubFetch, type StubResponse } from "./helpers.js";

const BASE = "https://core.test";
const KEY = "gateward.tokens";
const MFA_TOKEN = "challenge-1";
const CODES = ["AAAA-BBBB-CCCC-DDDD", "EEEE-FFFF-GGGG-HHHH"];

const tokens = (sub = "ana", session_id = "s1") => ({
  access_token: fakeAccessToken(Math.floor(Date.now() / 1000) + 900, [], { sub, session_id }),
  refresh_token: `refresh-${session_id}`,
  token_type: "Bearer",
  expires_in: 900,
});
const signedIn = (sub?: string, session?: string): StubResponse => ({ json: tokens(sub, session) });
const owed = (enrolled = true): StubResponse => ({
  status: 403,
  json: { error: "mfa_required", mfa_token: MFA_TOKEN, enrolled },
});
const wrongCode: StubResponse = { status: 400, json: { error: "invalid code" } };
const unauthorized: StubResponse = { status: 401, json: { error: "unauthorized" } };

function setup(responses: StubResponse[]) {
  const { fetch, calls } = stubFetch(responses);
  const area = memoryArea();
  const events: AuthEvent[] = [];
  const auth = new GatewardAuth({
    baseUrl: BASE,
    appId: "app-123",
    storage: createWebStorage(KEY, area),
    fetch,
  });
  auth.onAuthStateChange((change) => events.push(change.event));
  const stored = () => JSON.parse(area.getItem(KEY) ?? "null");
  const sent = () => calls.map((c) => `${c.method} ${c.url.slice(BASE.length)}`);
  return { auth, calls, events, stored, sent };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => expect.unreachable("should have thrown"),
    (err: unknown) => err as MfaRequiredError,
  );

describe("a sign-in that owes a second factor", () => {
  it.each([
    ["login", (auth: GatewardAuth) => auth.login("ana", "pw"), true],
    ["register", (auth: GatewardAuth) => auth.register("ana", "pw"), false],
  ])("%s throws the challenge and stores nothing", async (_name, enter, enrolled) => {
    const { auth, events, stored } = setup([owed(enrolled)]);

    const err = await failure(enter(auth));

    expect(err).toBeInstanceOf(MfaRequiredError);
    expect(err).toBeInstanceOf(GatewardError);
    expect([err.mfaToken, err.enrolled, err.status]).toEqual([MFA_TOKEN, enrolled, 403]);
    expect(stored()).toBeNull();
    expect(events).toEqual([]);
  });

  it("is not confused with an unverified email", async () => {
    const { auth } = setup([{ status: 403, json: { error: "forbidden" } }]);

    const err = await failure(auth.login("ana", "pw"));

    expect(err).not.toBeInstanceOf(MfaRequiredError);
    expect(err.isForbidden).toBe(true);
  });

  it("leaves the session that was already open alone", async () => {
    const { auth, events, stored } = setup([signedIn(), owed()]);
    await auth.login("ana", "pw");
    const before = stored();

    await failure(auth.login("bob", "pw"));

    expect(stored()).toEqual(before);
    expect(events).toEqual(["signed_in"]);
  });

  it("keeps the challenge out of what an error reporter would send", async () => {
    const { auth } = setup([owed()]);

    const err = await failure(auth.login("ana", "pw"));

    expect(JSON.stringify([err, { ...err }, err.body, err.message, err.stack])).not.toContain(MFA_TOKEN);
  });
});

describe("finishing the sign-in", () => {
  const ways: [string, StubResponse, (auth: GatewardAuth) => Promise<unknown>][] = [
    ["verifyMfa", signedIn("bob", "s2"), (auth) => auth.verifyMfa(MFA_TOKEN, "123456")],
    [
      "confirmMfa",
      { json: { recovery_codes: CODES, session: tokens("bob", "s2") } },
      (auth) => auth.confirmMfa("123456", { mfaToken: MFA_TOKEN }),
    ],
  ];

  it.each(ways)("%s leaves everything as a login would", async (_name, answer, finish) => {
    const run = async (last: StubResponse, enter: (auth: GatewardAuth) => Promise<unknown>) => {
      const me = (user_id: string): StubResponse => ({ json: { user_id } });
      const { auth, events, stored } = setup([signedIn(), me("ana"), last, me("bob")]);
      await auth.login("ana", "pw");
      await auth.getUser();
      await enter(auth);
      const { refreshToken, expiresAt } = stored();
      expect(expiresAt).toBeGreaterThan(Date.now() / 1000 + 800);
      const { session_id } = await auth.getClaims();
      return { events, refreshToken, session_id, user: await auth.getUser() };
    };

    const viaLogin = await run(signedIn("bob", "s2"), (auth) => auth.login("bob", "pw"));

    expect(await run(answer, finish)).toEqual(viaLogin);
    expect(viaLogin).toMatchObject({ session_id: "s2", user: { user_id: "bob" } });
  });

  it("sends the challenge in the body, unsigned, and resolves like login", async () => {
    const { auth, calls, stored } = setup([owed(), signedIn()]);
    const { mfaToken } = await failure(auth.login("ana", "pw"));

    const set = await auth.verifyMfa(mfaToken, "123456");

    expect(set).toEqual(stored());
    expect(calls[1]).toMatchObject({ method: "POST", url: `${BASE}/v1/auth/mfa/verify` });
    expect(calls[1]!.body).toEqual({ mfa_token: MFA_TOKEN, code: "123456" });
    expect(calls[1]!.headers.authorization).toBeUndefined();
  });

  it("lets a wrong code be corrected with the same challenge", async () => {
    const { auth, events, stored } = setup([wrongCode, signedIn()]);

    await expect(auth.verifyMfa(MFA_TOKEN, "000000")).rejects.toMatchObject({ status: 400 });
    expect(stored()).toBeNull();
    expect(events).toEqual([]);

    await auth.verifyMfa(MFA_TOKEN, "123456");
    expect(events).toEqual(["signed_in"]);
  });

  it("reports an expired challenge without touching the open session", async () => {
    const { auth, events, sent, stored } = setup([signedIn(), unauthorized]);
    await auth.login("ana", "pw");

    await expect(auth.verifyMfa(MFA_TOKEN, "123456")).rejects.toMatchObject({ status: 401 });

    expect(sent()).toEqual(["POST /v1/auth/login", "POST /v1/auth/mfa/verify"]);
    expect(stored()).not.toBeNull();
    expect(events).toEqual(["signed_in"]);
  });

  it("enrolls in the middle of it when the account has no factor yet", async () => {
    const enrollment = { secret: "SECRET", otpauth_uri: "otpauth://totp/x" };
    const { auth, calls, events, stored } = setup([
      owed(false),
      { json: enrollment },
      wrongCode,
      { json: { recovery_codes: CODES, session: tokens() } },
    ]);
    const { mfaToken } = await failure(auth.login("ana", "pw"));

    expect(await auth.enrollMfa({ mfaToken })).toEqual(enrollment);
    await expect(auth.confirmMfa("000000", { mfaToken })).rejects.toMatchObject({ status: 400 });
    expect(stored()).toBeNull();

    expect(await auth.confirmMfa("123456", { mfaToken })).toEqual(CODES);
    expect(calls[1]!.body).toEqual({ mfa_token: MFA_TOKEN });
    expect(calls[3]!.body).toEqual({ mfa_token: MFA_TOKEN, code: "123456" });
    expect(calls.slice(1).map((c) => c.headers.authorization)).toEqual([undefined, undefined, undefined]);
    expect(events).toEqual(["signed_in"]);
  });
});

describe("managing the second factor with a session", () => {
  it("does not take a wrong password for an expired session", async () => {
    const { auth, calls, sent, stored } = setup([signedIn(), unauthorized]);
    await auth.login("ana", "pw");

    await expect(auth.enrollMfa({ password: "nope" })).rejects.toMatchObject({ status: 401 });

    expect(sent()).toEqual(["POST /v1/auth/login", "POST /v1/auth/mfa/enroll"]);
    expect(calls[1]!.body).toEqual({ password: "nope" });
    expect(calls[1]!.headers.authorization).toMatch(/^Bearer /);
    expect(stored()).not.toBeNull();
  });

  it("renews the token after confirming, so it says the factor was used", async () => {
    const renewed = { json: { ...tokens(), refresh_token: "rotated" } };
    const { auth, sent, stored } = setup([signedIn(), { json: { recovery_codes: CODES } }, renewed]);
    await auth.login("ana", "pw");

    expect(await auth.confirmMfa("123456")).toEqual(CODES);

    expect(sent().slice(1)).toEqual(["POST /v1/auth/mfa/confirm", "POST /v1/auth/refresh"]);
    expect(stored().refreshToken).toBe("rotated");
  });

  it("hands over the recovery codes even if that renewal fails", async () => {
    const { auth } = setup([signedIn(), { json: { recovery_codes: CODES } }, { status: 503 }]);
    await auth.login("ana", "pw");

    expect(await auth.confirmMfa("123456")).toEqual(CODES);
  });

  it("reads the status, replaces the codes and turns it off", async () => {
    const status = { enabled: true, enabled_at: null, recovery_codes_left: 3, policy: "optional" };
    const { auth, calls, sent } = setup([
      signedIn(),
      { json: status },
      { json: { recovery_codes: CODES } },
      { status: 204 },
    ]);
    await auth.login("ana", "pw");

    expect(await auth.getMfaStatus()).toEqual(status);
    expect(await auth.replaceRecoveryCodes("123456")).toEqual(CODES);
    expect(await auth.disableMfa(CODES[0]!)).toBeUndefined();

    expect(sent().slice(1)).toEqual([
      "GET /v1/auth/mfa",
      "POST /v1/auth/mfa/recovery-codes",
      "POST /v1/auth/mfa/disable",
    ]);
    expect(calls.slice(2).map((c) => c.body)).toEqual([{ code: "123456" }, { code: CODES[0] }]);
  });
});
