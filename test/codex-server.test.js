import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { probeAccount } from "../src/codex-server.js";

async function fakeCodex(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-router-server-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const executable = path.join(root, "codex");
  await fs.writeFile(executable, `#!/usr/bin/env node
const readline = require("node:readline");
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result;
  if (request.method === "initialize") result = { codexHome: process.env.CODEX_HOME };
  else if (request.method === "account/read") result = { account: { type: "chatgpt", email: "test@example.com", planType: "plus" }, requiresOpenaiAuth: true };
  else if (request.method === "account/rateLimits/read") result = { rateLimits: { limitId: "codex", primary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: 2000000000 } } };
  process.stdout.write(JSON.stringify({ id: request.id, result }) + "\\n");
});
`, { mode: 0o700 });
  return { executable, root };
}

test("reads identity and quota through official app-server messages", async (t) => {
  const fake = await fakeCodex(t);
  const snapshot = await probeAccount(
    { id: "work", label: "Work", enabled: true, home: path.join(fake.root, "home") },
    fake.executable,
    { timeoutMs: 2_000 },
  );
  assert.equal(snapshot.connected, true);
  assert.equal(snapshot.identity.email, "test@example.com");
  assert.equal(snapshot.limits.rateLimits.primary.usedPercent, 25);
  assert.equal(snapshot.error, null);
});

test("missing Codex binary becomes an account error", async () => {
  const snapshot = await probeAccount(
    { id: "bad", label: "Bad", enabled: true, home: "/tmp/bad" },
    "/definitely/missing/codex",
    { timeoutMs: 100 },
  );
  assert.equal(snapshot.connected, false);
  assert.match(snapshot.error, /Cannot start Codex|exited/);
});
