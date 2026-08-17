import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { managedAccountDeleteRoot } from "../src/safety.js";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-router-safety-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  await fs.mkdir(path.join(state, "accounts"), { recursive: true });
  return { root, state, env: { ...process.env, CODEX_ROUTER_HOME: state } };
}

test("accepts only the exact managed account tree", async (t) => {
  const setup = await fixture(t);
  const parent = path.join(setup.state, "accounts", "work-123");
  const home = path.join(parent, "codex-home");
  await fs.mkdir(home, { recursive: true });

  const target = await managedAccountDeleteRoot(
    { id: "work-123", managed: true, home },
    setup.env,
  );
  assert.equal(target, parent);
});

test("rejects a hand-edited home outside router state", async (t) => {
  const setup = await fixture(t);
  const outside = path.join(setup.root, "important", "codex-home");
  await fs.mkdir(outside, { recursive: true });

  await assert.rejects(
    managedAccountDeleteRoot({ id: "work-123", managed: true, home: outside }, setup.env),
    /Refusing unsafe account path/,
  );
  assert.ok(await fs.stat(outside));
});

test("rejects a managed parent symlinked outside router state", async (t) => {
  const setup = await fixture(t);
  const outsideParent = path.join(setup.root, "important");
  await fs.mkdir(path.join(outsideParent, "codex-home"), { recursive: true });
  const linkedParent = path.join(setup.state, "accounts", "work-123");
  await fs.symlink(outsideParent, linkedParent);

  await assert.rejects(
    managedAccountDeleteRoot(
      { id: "work-123", managed: true, home: path.join(linkedParent, "codex-home") },
      setup.env,
    ),
    /outside router state/,
  );
  assert.ok(await fs.stat(path.join(outsideParent, "codex-home")));
});
