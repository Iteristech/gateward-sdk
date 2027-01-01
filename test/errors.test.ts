import { expect, it, vi } from "vitest";

const load = () => import("../src/core/errors.js");

it("recognizes an error made by another copy of the SDK", async () => {
  const here = await load();
  vi.resetModules();
  const there = await load();
  expect(there.GatewardError).not.toBe(here.GatewardError);

  const plain = new there.GatewardError("no", 400);
  const mfa = new there.MfaRequiredError("token", true);
  expect(plain instanceof here.GatewardError).toBe(true);
  expect(plain instanceof here.MfaRequiredError).toBe(false);
  expect(mfa instanceof here.GatewardError).toBe(true);
  expect(mfa instanceof here.MfaRequiredError).toBe(true);
  expect(JSON.stringify(mfa)).not.toContain("token");
});

it("does not take anything else for one, nor a parent for its subclass", async () => {
  const { GatewardError } = await load();
  class Own extends GatewardError {}
  for (const other of [null, undefined, "GatewardError", {}, new Error("x")]) {
    expect(other instanceof GatewardError).toBe(false);
  }
  expect(new GatewardError("no", 400) instanceof Own).toBe(false);
  expect(new Own("no", 400) instanceof Own).toBe(true);
  expect(new Own("no", 400) instanceof GatewardError).toBe(true);
});

it("tells apart errors that share a status", async () => {
  const { GatewardError } = await load();
  const wrong = new GatewardError("no", 401, { error: "Unauthorized", code: "wrong_password" });
  expect(wrong.code).toBe("wrong_password");
  expect(wrong.needsNewPassword).toBe(false);
  for (const body of [undefined, "text", { code: 7 }]) expect(new GatewardError("no", 401, body).code).toBeUndefined();

  const weak = { error: "password_change_required" };
  expect(new GatewardError("no", 403, weak).needsNewPassword).toBe(true);
  expect(new GatewardError("no", 400, weak).needsNewPassword).toBe(false);
});

it("quotes the start of a page that is not the Core's, and keeps it whole in the body", async () => {
  const { HttpClient } = await import("../src/core/http.js");
  const { GatewardError } = await load();
  const page = `<html>\n  <h1>502 Bad Gateway</h1>${"<p>proxy</p>".repeat(500)}</html>`;
  const fetch = async () => new Response(page, { status: 502 });
  const err = await new HttpClient({ baseUrl: "https://core.test", fetch }).request("GET", "/x").catch((e) => e);
  if (!(err instanceof GatewardError)) throw new Error("expected a GatewardError");
  expect(err.message).toMatch(/^Gateward 502: <html> <h1>502 Bad Gateway<\/h1>.*…$/);
  expect(err.message.length).toBeLessThan(220);
  expect(err.body).toBe(page);
});
