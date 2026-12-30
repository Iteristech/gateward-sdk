// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptchaRequiredError, GatewardAuth, GatewardError, type OnCaptcha } from "../src/index.js";
import { stubFetch } from "./helpers.js";

const challenge = { provider: "turnstile" as const, site_key: "0xSITE", rejected: false };
const asked = (over = {}) => ({
  status: 403,
  json: { error: "captcha_required", captcha: { ...challenge, ...over } },
});
const done = { status: 202, json: { message: "ok" } };

function client(answers: Parameters<typeof stubFetch>[0], onCaptcha?: OnCaptcha) {
  const { fetch, calls } = stubFetch(answers);
  const auth = new GatewardAuth({
    baseUrl: "https://core.test",
    appId: "app",
    fetch,
    ...(onCaptcha ? { onCaptcha } : {}),
  });
  const bodies = () => calls.map((c) => c.body as Record<string, unknown>);
  return { auth, bodies };
}

describe("an app that asks for a challenge", () => {
  it("says so with an error that carries what to draw", async () => {
    const { auth } = client([asked()]);
    const error = await auth.forgotPassword("ana@example.com").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CaptchaRequiredError);
    expect(error).toBeInstanceOf(GatewardError);
    expect((error as CaptchaRequiredError).captcha).toEqual(challenge);
  });

  it("gets the same request again with the token, only once", async () => {
    const onCaptcha = vi.fn<OnCaptcha>().mockResolvedValue("solved");
    const { auth, bodies } = client([asked(), done], onCaptcha);
    await auth.register("ana@example.com", "correct horse", { metadata: { name: "Ana" } });
    expect(onCaptcha).toHaveBeenCalledExactlyOnceWith(challenge);
    const sent = { email: "ana@example.com", password: "correct horse", metadata: { name: "Ana" } };
    expect(bodies()).toEqual([sent, { ...sent, captcha_token: "solved" }]);

    const refused = client([asked(), asked({ rejected: true })], onCaptcha);
    const error = await refused.auth.login("ana@example.com", "x").catch((e: unknown) => e);
    expect((error as CaptchaRequiredError).captcha.rejected).toBe(true);
    expect(refused.bodies()).toHaveLength(2);
  });

  it("is not bothered by another 403, and giving up rejects the call", async () => {
    const onCaptcha = vi.fn<OnCaptcha>().mockRejectedValue(new Error("closed"));
    const other = client([{ status: 403, json: { error: "registration is closed" } }], onCaptcha);
    await expect(other.auth.register("a@example.com", "x")).rejects.toThrow("registration is closed");
    expect(onCaptcha).not.toHaveBeenCalled();
    await expect(client([asked()], onCaptcha).auth.login("a@example.com", "x")).rejects.toThrow("closed");
  });

  it("takes a token drawn with the form in every call that may need it", async () => {
    const { auth, bodies } = client([done, done, done, done, done]);
    const opts = { captchaToken: "drawn" };
    await auth.register("a@example.com", "x", opts);
    await auth.forgotPassword("a@example.com", opts);
    await auth.joinWaitlist("a@example.com", opts);
    await auth.subscribeToList("news", "a@example.com", opts);
    await auth.submitForm("contact", {}, { ...opts, anonymous: true });
    await auth.login("a@example.com", "x", opts).catch(() => {});
    expect(bodies().every((b) => b.captcha_token === "drawn")).toBe(true);
    expect(bodies()).toHaveLength(6);
  });
});

describe("turnstile()", () => {
  type Params = Record<string, unknown> & { callback(token: string): void; "error-callback"(code: string): boolean };
  let drawn: { box: HTMLElement; params: Params }[];
  const api = {
    render: (box: HTMLElement, params: Params) => String(drawn.push({ box, params })),
    remove: vi.fn(),
  };
  const page = globalThis as { turnstile?: typeof api };
  const scripts = () => Array.from(document.querySelectorAll("script"));
  let turnstile: (typeof import("../src/index.js"))["turnstile"];

  beforeEach(async () => {
    drawn = [];
    api.remove.mockClear();
    document.head.innerHTML = "";
    document.body.innerHTML = `<div id="captcha"></div>`;
    vi.resetModules();
    ({ turnstile } = await import("../src/index.js"));
  });
  afterEach(() => void delete page.turnstile);

  const arrive = async () => {
    await vi.waitFor(() => expect(scripts()).toHaveLength(1));
    page.turnstile = api;
    scripts()[0]!.dispatchEvent(new Event("load"));
  };

  it("loads the script once, draws, and clears the page when it is solved", async () => {
    const ask = turnstile("#captcha", { theme: "dark", sitekey: "not this one" });
    const both = [ask(challenge), ask(challenge)];
    await arrive();
    await vi.waitFor(() => expect(drawn).toHaveLength(2));
    expect(scripts()).toHaveLength(1);
    expect(drawn[0]!.params).toMatchObject({ theme: "dark", sitekey: "0xSITE" });
    expect(document.querySelectorAll("#captcha > div")).toHaveLength(2);
    drawn[0]!.params.callback("one");
    drawn[1]!.params.callback("two");
    expect(await Promise.all(both)).toEqual(["one", "two"]);
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(document.querySelector("#captcha")!.childElementCount).toBe(0);
  });

  it("uses the script the app already loaded, and reports a failed challenge", async () => {
    page.turnstile = api;
    const result = turnstile(() => document.querySelector("#captcha"))(challenge);
    await vi.waitFor(() => expect(drawn).toHaveLength(1));
    expect(scripts()).toHaveLength(0);
    drawn[0]!.params["error-callback"]("300010");
    await expect(result).rejects.toThrow("300010");
    expect(document.querySelector("#captcha")!.childElementCount).toBe(0);
  });

  it("does not wait for ever for someone who left, nor keeps an answer that expired", async () => {
    page.turnstile = api;
    for (const callback of ["timeout-callback", "expired-callback"]) {
      drawn = [];
      const result = turnstile("#captcha")(challenge);
      await vi.waitFor(() => expect(drawn).toHaveLength(1));
      (drawn[0]!.params[callback] as () => void)();
      await expect(result).rejects.toThrow("Turnstile failed");
      expect(document.querySelector("#captcha")!.childElementCount).toBe(0);
    }
  });

  it("tries again after a script that loaded without bringing anything", async () => {
    const ask = turnstile("#captcha");
    const emptied = ask(challenge);
    await vi.waitFor(() => expect(scripts()).toHaveLength(1));
    scripts()[0]!.dispatchEvent(new Event("load"));
    await expect(emptied).rejects.toThrow("could not load Turnstile");
    const again = ask(challenge);
    await arrive();
    await vi.waitFor(() => expect(drawn).toHaveLength(1));
    drawn[0]!.params.callback("solved");
    expect(await again).toBe("solved");
  });

  it("says what is missing: the container, or the script; and tries the script again", async () => {
    await expect(turnstile("#other")(challenge)).rejects.toThrow("no container");
    const ask = turnstile("#captcha");
    const blocked = ask(challenge);
    await vi.waitFor(() => expect(scripts()).toHaveLength(1));
    scripts()[0]!.dispatchEvent(new Event("error"));
    await expect(blocked).rejects.toThrow("Content-Security-Policy");
    expect(scripts()).toHaveLength(0);
    const again = ask(challenge);
    await arrive();
    await vi.waitFor(() => expect(drawn).toHaveLength(1));
    drawn[0]!.params.callback("solved");
    expect(await again).toBe("solved");
  });
});
