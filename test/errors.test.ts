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
