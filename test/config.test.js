import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  configPath,
  createManagedAccount,
  loadConfig,
  saveConfig,
  syncManagedConfig,
} from "../src/config.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-router-config-"));
  const primary = path.join(root, "primary");
  await fs.mkdir(primary, { recursive: true });
  return {
    root,
    primary,
    env: {
      ...process.env,
      CODEX_ROUTER_HOME: path.join(root, "router"),
      CODEX_ROUTER_PRIMARY_HOME: primary,
      CODEX_ROUTER_CODEX: "/test/codex",
    },
  };
}

test("initializes private config with a primary account", async (t) => {
  const setup = await fixture();
  t.after(() => fs.rm(setup.root, { recursive: true, force: true }));
  const config = await loadConfig(setup.env);

  assert.equal(config.mode, "auto");
  assert.equal(config.accounts[0].id, "primary");
  assert.equal(config.accounts[0].home, setup.primary);
  assert.equal(config.codexBinary, "/test/codex");
  assert.equal((await fs.stat(configPath(setup.env))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(configPath(setup.env)))).mode & 0o777, 0o700);
});

test("managed account ids are unique and config writes are atomic", async (t) => {
  const setup = await fixture();
  t.after(() => fs.rm(setup.root, { recursive: true, force: true }));
  const config = await loadConfig(setup.env);
  const first = createManagedAccount(config, "Work Pro", setup.env);
  config.accounts.push(first);
  const second = createManagedAccount(config, "Second", setup.env);
  config.accounts.push(second);
  await saveConfig(config, setup.env);

  const reloaded = await loadConfig(setup.env);
  assert.notEqual(first.id, second.id);
  assert.equal(reloaded.accounts.length, 3);
  assert.ok(first.home.startsWith(path.join(setup.root, "router", "accounts")));
});

test("managed homes share global settings, isolate credentials, and preserve project trust", async (t) => {
  const setup = await fixture();
  t.after(() => fs.rm(setup.root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(setup.primary, "config.toml"),
    'model = "gpt-5"\ncli_auth_credentials_store = "keyring"\nmcp_oauth_credentials_store = "keyring"\n\n[projects."/primary/work"]\ntrust_level = "trusted"\n\n[mcp_servers.shared]\ncommand = "shared-mcp"\n',
  );
  const config = await loadConfig(setup.env);
  const account = createManagedAccount(config, "Secondary", setup.env);
  config.accounts.push(account);
  await fs.mkdir(account.home, { recursive: true });
  await fs.writeFile(
    path.join(account.home, "config.toml"),
    '[projects."/secondary/work"]\ntrust_level = "trusted"\n',
  );
  await syncManagedConfig(account, config, setup.env);

  const managed = await fs.readFile(path.join(account.home, "config.toml"), "utf8");
  assert.match(managed, /^cli_auth_credentials_store = "file"\nmcp_oauth_credentials_store = "file"/);
  assert.match(managed, /model = "gpt-5"/);
  assert.match(managed, /\[mcp_servers\.shared\]/);
  assert.match(managed, /\[projects\."\/secondary\/work"\]/);
  assert.doesNotMatch(managed, /projects\."\/primary\/work"/);
  assert.doesNotMatch(managed, /keyring/);
  assert.equal((await fs.stat(path.join(account.home, "config.toml"))).mode & 0o777, 0o600);
});
