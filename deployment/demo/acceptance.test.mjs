import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAcceptance } from "./acceptance.mjs";

describe("acceptance runner", () => {
  it("fails fast without credentials and does not call the network", async () => {
    const report = await runAcceptance({ email: "", password: "" });
    assert.equal(report.ok, false);
    assert.equal(report.items[0].name, "login");
    assert.equal(report.items[0].status, "FAIL");
    assert.match(report.items[0].detail, /required/);
    assert.ok(report.items.slice(1).every((item) => item.status === "FAIL"));
  });
});
