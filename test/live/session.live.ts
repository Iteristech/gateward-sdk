import { afterAll, beforeAll, expect, it } from "vitest";
import {
  GatewardAuth,
  GatewardError,
  MemoryStorage,
  MfaRequiredError,
} from "../../src/index.js";
import { GatewardServer } from "../../src/server.js";
import {
  CORE_URL,
  Mailbox,
  signInAsAdmin,
  totp,
  type Admin,
} from "./local-core.js";

const run = `sdk-live-${Date.now()}`;
const PASSWORD = `${run}-Aa1!`;
const mailbox = new Mailbox();
let admin: Admin;
let strict: string;
let open: string;
let nextDoor: string;
let apiKey: string;

const email = (who: string) => `${who}-${run}@example.com`;
const client = (appId: string, storage = new MemoryStorage()) =>
  new GatewardAuth({ baseUrl: CORE_URL, appId, storage });
const signedIn = (auth: GatewardAuth) =>
  auth.getUser({ force: true }).then(
    () => true,
    () => false,
  );
const statusOf = (call: Promise<unknown>) =>
  call.then(
    () => 200,
    (err: unknown) => (err instanceof GatewardError ? err.status : err),
  );

beforeAll(async () => {
  admin = await signInAsAdmin();
  const mailUrl = await mailbox.open();
  const { id: ecosystem_id } = await admin("POST", "/v1/ecosystems", { name: run });

  const pool = async (name: string, mode: string) => {
    const made = await admin("POST", "/v1/identity-pools", { ecosystem_id, name, mode });
    return { id: made.id as string, mode };
  };
  const app = async (
    name: string,
    require_email_verification: boolean,
    shared?: { id: string; mode: string },
  ) => {
    const { id: identity_pool_id, mode } = shared ?? (await pool(name, "isolated"));
    const { id } = await admin("POST", "/v1/apps", {
      ecosystem_id,
      identity_pool_id,
      name,
      identity_mode: mode,
      require_email_verification,
      mfa_policy: "optional",
    });
    await admin("PUT", `/v1/apps/${id}/email-provider`, {
      kind: "http",
      from_address: "noreply@example.com",
      http_url: mailUrl,
    });
    return { id: id as string, identity_pool_id };
  };
  const shared = await pool(`${run}-shared`, "ecosystem_shared");
  const first = await app(`${run}-strict`, true, shared);
  nextDoor = (await app(`${run}-next-door`, true, shared)).id;
  strict = first.id;
  open = (await app(`${run}-open`, false)).id;
  apiKey = (
    await admin("POST", "/v1/admin/api-keys", {
      ecosystem_id,
      identity_pool_id: first.identity_pool_id,
      app_id: strict,
      email: email("backend-key"),
      scopes: ["events:write", "events:read_app"],
    })
  ).key as string;
});

afterAll(() => mailbox.close());

it("holds the sign-in until the address is confirmed, and then lets it in", async () => {
  const auth = client(strict);
  const who = email("strict");
  await auth.register(who, PASSWORD);
  expect(await signedIn(auth)).toBe(false);

  const early = await auth.login(who, PASSWORD).catch((err: unknown) => err);
  expect(early).toMatchObject({ status: 403, body: { error: "email not verified" } });

  await auth.verifyEmail(await mailbox.token("verification", who), PASSWORD);
  await auth.login(who, PASSWORD);
  expect(await signedIn(auth)).toBe(true);
  expect(await auth.listSessions()).toHaveLength(1);
});

it("gives the address to who reads the mailbox, not to who registered it first", async () => {
  const who = email("squatted");
  const stranger = client(strict);
  await stranger.register(who, `${PASSWORD}-stranger`);

  const owner = client(strict);
  const code = await mailbox.token("verification", who);
  const refused = await owner.verifyEmail(code, PASSWORD).catch((err: unknown) => err);
  expect(refused).toMatchObject({ status: 401, code: "wrong_password" });

  await owner.forgotPassword(who);
  await owner.resetPassword(await mailbox.token("password_reset", who), PASSWORD);
  await owner.login(who, PASSWORD);
  expect((await owner.getUser()).email_verified).toBe(true);
  expect(await statusOf(stranger.login(who, `${PASSWORD}-stranger`))).toBe(401);
});

it("takes the account of one app to another of its pool", async () => {
  const who = email("both");
  const here = client(strict);
  await here.register(who, PASSWORD);
  await here.verifyEmail(await mailbox.token("verification", who), PASSWORD);

  const there = client(nextDoor);
  const answer = await there.register(who, `${PASSWORD}-other`, { metadata: { name: "Ana" } });
  expect(answer.access_token).toBeUndefined();
  expect(await statusOf(there.login(who, PASSWORD))).toBe(401);
  await there.verifyEmail(await mailbox.token("app_join", who));
  await there.login(who, PASSWORD);

  expect((await there.getUser()).metadata).toEqual({ name: "Ana" });
  const apps = await there.listMyApps();
  expect(apps.map((a) => [a.app_id, a.is_current])).toEqual([
    [strict, false],
    [nextDoor, true],
  ]);
});

it("signs in at once where the app does not ask for the address", async () => {
  const auth = client(open);
  await auth.register(email("open"), PASSWORD);
  expect(await signedIn(auth)).toBe(true);
});

it("renews the session, and a logout ends it at the Core", async () => {
  const storage = new MemoryStorage();
  const auth = client(open, storage);
  await auth.register(email("renew"), PASSWORD);
  const before = storage.get();
  await auth.refresh();
  const after = storage.get();
  expect(after?.refreshToken).not.toBe(before?.refreshToken);

  await auth.logout();
  expect(await signedIn(auth)).toBe(false);
  const stale = new MemoryStorage();
  stale.set(after!);
  expect(await statusOf(client(open, stale).refresh())).toBe(401);
});

it("resets a forgotten password and closes what was open", async () => {
  const who = email("forgot");
  const auth = client(open);
  await auth.register(who, PASSWORD);

  const other = client(open);
  await other.forgotPassword(who);
  await other.resetPassword(await mailbox.token("password_reset", who), `${PASSWORD}2`);
  expect(await statusOf(auth.refresh())).toBe(401);
  expect(await statusOf(other.login(who, PASSWORD))).toBe(401);
  await other.login(who, `${PASSWORD}2`);
  expect(await signedIn(other)).toBe(true);
});

it("asks for the second factor once it is on", async () => {
  const who = email("mfa");
  const auth = client(open);
  await auth.register(who, PASSWORD);
  const { secret } = await auth.enrollMfa({ password: PASSWORD });
  await auth.confirmMfa(totp(secret));

  const next = client(open);
  const asked = await next.login(who, PASSWORD).catch((err: unknown) => err);
  expect(asked).toBeInstanceOf(MfaRequiredError);
  expect(await signedIn(next)).toBe(false);
  await next.verifyMfa((asked as MfaRequiredError).mfaToken, totp(secret, 1));
  expect(await signedIn(next)).toBe(true);
});

it("lets a backend verify the token of its own app and no other", async () => {
  const storage = new MemoryStorage();
  await client(open, storage).register(email("backend"), PASSWORD);
  const token = storage.get()!.accessToken;

  const server = new GatewardServer({ baseUrl: CORE_URL, apiKey, appId: strict });
  expect((await server.verifyToken(token, open)).sub).toBeTruthy();
  await expect(server.verifyToken(token)).rejects.toThrow();

  await server.sendEvent({ eventType: "app.live.checked" });
  const events = await server.listEvents({ eventType: "app.live.checked" });
  expect(events).toHaveLength(1);
});
