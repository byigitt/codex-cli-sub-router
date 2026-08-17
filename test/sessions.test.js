import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveSessionOwner, sessionIntent } from "../src/sessions.js";

const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-router-sessions-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const accounts = [
    { id: "first", label: "First", home: path.join(root, "first"), enabled: true },
    { id: "second", label: "Second", home: path.join(root, "second"), enabled: true },
  ];
  await createRollout(accounts[0].home, firstId, new Date("2026-01-01T00:00:00Z"));
  await createRollout(accounts[1].home, secondId, new Date("2026-02-01T00:00:00Z"));
  return { accounts };
}

async function createRollout(home, id, modified) {
  const directory = path.join(home, "sessions", "2026", "01", "01");
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
  await fs.writeFile(file, "{}\n");
  await fs.utimes(file, modified, modified);
}

test("recognizes resume intents after global and exec options", () => {
  assert.deepEqual(sessionIntent(["resume"]), {
    command: "resume",
    commandIndex: 0,
    explicitId: null,
    useLast: false,
    picker: true,
  });
  assert.equal(sessionIntent(["--model", "gpt-5", "resume", firstId]).explicitId, firstId);
  assert.equal(sessionIntent(["exec", "--json", "resume", firstId]).explicitId, firstId);
  assert.equal(sessionIntent(["exec", "--output-schema", "schema.json", "resume", firstId]).explicitId, firstId);
  assert.equal(sessionIntent(["fork", "--last"]).useLast, true);
  assert.equal(sessionIntent(["exec", "write resume in a file"]), null);
  assert.equal(sessionIntent(["--", "resume", firstId]), null);
  assert.equal(sessionIntent(["exec", "--", "resume", firstId]), null);
});

test("routes an explicit session UUID to its owning home", async (t) => {
  const config = await fixture(t);
  const route = await resolveSessionOwner(config, ["resume", firstId]);
  assert.equal(route.account.id, "first");
  assert.equal(route.session.id, firstId);
  assert.equal(route.reason, "session owner");
});

test("--last stays unresolved so Codex applies account-local cwd and source filters", async (t) => {
  const config = await fixture(t);
  const calls = [
    ["resume", "--last"],
    ["resume", "--last", "--all"],
    ["resume", "--last", "--include-non-interactive"],
  ];
  for (const args of calls) {
    const route = await resolveSessionOwner(config, args);
    assert.equal(route.account, null);
    assert.equal(route.session, null);
    assert.deepEqual(route.args, args);
    assert.match(route.reason, /account-local Codex index/);
  }
});

test("picker remains unresolved so the CLI can demand --account", async (t) => {
  const config = await fixture(t);
  const route = await resolveSessionOwner(config, ["resume"]);
  assert.equal(route.intent.picker, true);
  assert.equal(route.account, null);
});

test("unknown UUID fails instead of selecting a fresh account", async (t) => {
  const config = await fixture(t);
  await assert.rejects(
    resolveSessionOwner(config, ["resume", "33333333-3333-4333-8333-333333333333"]),
    /was not found in any account home/,
  );
});
