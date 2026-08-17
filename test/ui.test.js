import assert from "node:assert/strict";
import test from "node:test";
import { statusAsJson } from "../src/ui.js";

const account = {
  id: "primary",
  label: "Primary",
  enabled: true,
};

function output(rateLimits) {
  return JSON.parse(statusAsJson(
    { mode: "auto", reservePercent: 0, accounts: [account] },
    [{
      ...account,
      connected: true,
      identity: { type: "chatgpt", planType: "pro" },
      limits: { rateLimits },
      error: null,
    }],
    null,
  )).accounts[0];
}

test("does not duplicate one weekly window as short usage", () => {
  const result = output({
    limitId: "codex",
    primary: { usedPercent: 20, windowDurationMins: 10_080 },
  });
  assert.equal(result.shortRemainingPercent, null);
  assert.equal(result.weeklyRemainingPercent, 80);
});

test("reports short and weekly windows independently", () => {
  const result = output({
    limitId: "codex",
    primary: { usedPercent: 30, windowDurationMins: 300 },
    secondary: { usedPercent: 60, windowDurationMins: 10_080 },
  });
  assert.equal(result.shortRemainingPercent, 70);
  assert.equal(result.weeklyRemainingPercent, 40);
});
