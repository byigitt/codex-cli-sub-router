import assert from "node:assert/strict";
import test from "node:test";
import { accountCapacity, chooseAccount, urgencyScore } from "../src/router.js";

const now = new Date("2026-08-17T12:00:00Z");

function account(id, createdAt) {
  return {
    id,
    label: id.toUpperCase(),
    home: `/tmp/${id}`,
    enabled: true,
    managed: true,
    createdAt,
  };
}

function snapshot(id, { weeklyUsed = 0, shortUsed = 0, weeklyResetHours = 168, connected = true, error = null } = {}) {
  return {
    id,
    label: id.toUpperCase(),
    enabled: true,
    connected,
    error,
    identity: connected ? { type: "chatgpt", email: `${id}@example.com`, planType: "pro" } : null,
    limits: connected ? {
      rateLimits: {
        limitId: "codex",
        primary: {
          usedPercent: shortUsed,
          windowDurationMins: 300,
          resetsAt: Math.floor((now.getTime() + 5 * 3_600_000) / 1000),
        },
        secondary: {
          usedPercent: weeklyUsed,
          windowDurationMins: 10_080,
          resetsAt: Math.floor((now.getTime() + weeklyResetHours * 3_600_000) / 1000),
        },
      },
    } : null,
  };
}

function config(accounts, overrides = {}) {
  return {
    mode: "auto",
    manualAccount: accounts[0].id,
    reservePercent: 0,
    accounts,
    ...overrides,
  };
}

test("auto mode spends quota that expires at the highest hourly rate", () => {
  const accounts = [
    account("slow", "2026-01-01T00:00:00Z"),
    account("urgent", "2026-01-02T00:00:00Z"),
  ];
  const snapshots = [
    snapshot("slow", { weeklyUsed: 0, weeklyResetHours: 168 }),
    snapshot("urgent", { weeklyUsed: 50, weeklyResetHours: 12 }),
  ];

  const selected = chooseAccount(config(accounts), snapshots, now);
  assert.equal(selected.account.id, "urgent");
  assert.ok(urgencyScore(snapshots[1], now) > urgencyScore(snapshots[0], now));
});

test("depleted short windows and reserved weekly quota are excluded", () => {
  const accounts = [account("depleted", "2026-01-01T00:00:00Z"), account("ready", "2026-01-02T00:00:00Z")];
  const snapshots = [
    snapshot("depleted", { weeklyUsed: 10, shortUsed: 100 }),
    snapshot("ready", { weeklyUsed: 60, shortUsed: 20 }),
  ];
  assert.equal(accountCapacity(snapshots[0], 0).available, false);
  assert.equal(chooseAccount(config(accounts, { reservePercent: 30 }), snapshots, now).account.id, "ready");
  assert.equal(accountCapacity(snapshots[1], 50).available, false);
});

test("manual mode honors the selected connected account regardless of quota", () => {
  const accounts = [account("first", "2026-01-01T00:00:00Z"), account("second", "2026-01-02T00:00:00Z")];
  const snapshots = [snapshot("first"), snapshot("second", { weeklyUsed: 100, shortUsed: 100 })];
  const selected = chooseAccount(config(accounts, { mode: "manual", manualAccount: "second" }), snapshots, now);
  assert.equal(selected.account.id, "second");
  assert.equal(selected.reason, "manual selection");
});

test("known usage wins over unknown usage", () => {
  const accounts = [account("unknown", "2026-01-01T00:00:00Z"), account("known", "2026-01-02T00:00:00Z")];
  const unknown = snapshot("unknown");
  unknown.limits = { rateLimits: {} };
  const selected = chooseAccount(config(accounts), [unknown, snapshot("known", { weeklyUsed: 90 })], now);
  assert.equal(selected.account.id, "known");
});

test("reports every rejection when no account is usable", () => {
  const accounts = [account("empty", "2026-01-01T00:00:00Z"), account("offline", "2026-01-02T00:00:00Z")];
  assert.throws(
    () => chooseAccount(config(accounts), [snapshot("empty", { weeklyUsed: 100 }), snapshot("offline", { connected: false })], now),
    /EMPTY: quota window depleted.*OFFLINE: not signed in/,
  );
});
