import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildManagedConfig } from "./managed-config.js";

export const CONFIG_VERSION = 1;

export function stateRoot(env = process.env) {
  return path.resolve(env.CODEX_ROUTER_HOME || path.join(os.homedir(), ".codex-sub-router"));
}

export function primaryCodexHome(env = process.env) {
  return path.resolve(
    env.CODEX_ROUTER_PRIMARY_HOME || env.CODEX_HOME || path.join(os.homedir(), ".codex"),
  );
}

export function configPath(env = process.env) {
  return path.join(stateRoot(env), "config.json");
}

export async function loadConfig(env = process.env) {
  const root = stateRoot(env);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.chmod(root, 0o700);

  let config;
  try {
    config = JSON.parse(await fs.readFile(configPath(env), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`Cannot read router config: ${error.message}`);
    }
    config = defaultConfig(env);
    await saveConfig(config, env);
  }

  const migrated = normalizeConfig(config, env);
  validateConfig(migrated);
  if (JSON.stringify(migrated) !== JSON.stringify(config)) {
    await saveConfig(migrated, env);
  } else {
    await fs.chmod(configPath(env), 0o600);
  }
  return migrated;
}

export function defaultConfig(env = process.env) {
  const now = new Date().toISOString();
  return {
    version: CONFIG_VERSION,
    mode: "auto",
    manualAccount: "primary",
    reservePercent: 0,
    codexBinary: env.CODEX_ROUTER_CODEX || "codex",
    accounts: [
      {
        id: "primary",
        label: "Primary",
        home: primaryCodexHome(env),
        enabled: true,
        managed: false,
        createdAt: now,
      },
    ],
  };
}

function normalizeConfig(input, env) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Router config must be a JSON object");
  }
  const config = structuredClone(input);
  config.version ??= CONFIG_VERSION;
  config.mode ??= "auto";
  config.reservePercent ??= 0;
  config.codexBinary ??= env.CODEX_ROUTER_CODEX || "codex";
  config.accounts ??= [];

  if (!config.accounts.some((account) => account.id === "primary")) {
    config.accounts.unshift(defaultConfig(env).accounts[0]);
  }
  config.manualAccount ??= "primary";
  return config;
}

export function validateConfig(config) {
  if (config.version !== CONFIG_VERSION) {
    throw new Error(`Unsupported router config version: ${config.version}`);
  }
  if (!['auto', 'manual'].includes(config.mode)) {
    throw new Error('Router mode must be "auto" or "manual"');
  }
  if (!Number.isFinite(config.reservePercent) || config.reservePercent < 0 || config.reservePercent >= 100) {
    throw new Error("reservePercent must be between 0 and 99");
  }
  if (typeof config.codexBinary !== "string" || !config.codexBinary.trim()) {
    throw new Error("codexBinary must be a non-empty path or command");
  }
  if (!Array.isArray(config.accounts) || config.accounts.length === 0) {
    throw new Error("At least one Codex account is required");
  }

  const ids = new Set();
  const labels = new Set();
  for (const account of config.accounts) {
    if (!account || typeof account !== "object") throw new Error("Invalid account entry");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(account.id)) throw new Error(`Invalid account id: ${account.id}`);
    if (ids.has(account.id)) throw new Error(`Duplicate account id: ${account.id}`);
    ids.add(account.id);
    const folded = String(account.label || "").trim().toLocaleLowerCase("en-US");
    if (!folded) throw new Error(`Account ${account.id} has an empty label`);
    if (labels.has(folded)) throw new Error(`Duplicate account label: ${account.label}`);
    labels.add(folded);
    if (!path.isAbsolute(account.home)) throw new Error(`Account ${account.id} home must be absolute`);
    if (typeof account.enabled !== "boolean" || typeof account.managed !== "boolean") {
      throw new Error(`Account ${account.id} has invalid flags`);
    }
  }
  if (!ids.has(config.manualAccount)) {
    throw new Error(`Manual account does not exist: ${config.manualAccount}`);
  }
}

export async function saveConfig(config, env = process.env) {
  validateConfig(config);
  const root = stateRoot(env);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.chmod(root, 0o700);
  const target = configPath(env);
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const body = `${JSON.stringify(config, null, 2)}\n`;
  try {
    await fs.writeFile(temporary, body, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
    await fs.chmod(target, 0o600);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

export function findAccount(config, value) {
  const needle = String(value || "").trim().toLocaleLowerCase("en-US");
  const matches = config.accounts.filter(
    (account) => account.id.toLocaleLowerCase("en-US") === needle || account.label.toLocaleLowerCase("en-US") === needle,
  );
  if (matches.length !== 1) throw new Error(`Account not found: ${value}`);
  return matches[0];
}

export function createManagedAccount(config, label, env = process.env) {
  const cleanLabel = String(label || "").trim();
  if (!cleanLabel) throw new Error("Account label is required");
  if (config.accounts.some((account) => account.label.toLocaleLowerCase("en-US") === cleanLabel.toLocaleLowerCase("en-US"))) {
    throw new Error(`Account label already exists: ${cleanLabel}`);
  }
  const slug = cleanLabel
    .normalize("NFKD")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "account";
  let id;
  do {
    id = `${slug}-${crypto.randomBytes(3).toString("hex")}`;
  } while (config.accounts.some((account) => account.id === id));
  return {
    id,
    label: cleanLabel,
    home: path.join(stateRoot(env), "accounts", id, "codex-home"),
    enabled: true,
    managed: true,
    createdAt: new Date().toISOString(),
  };
}

export async function syncManagedConfig(account, config, env = process.env) {
  if (!account.managed) return;
  await fs.mkdir(account.home, { recursive: true, mode: 0o700 });
  await fs.chmod(account.home, 0o700);
  const primary = config.accounts.find((entry) => entry.id === "primary");
  let source = "";
  try {
    source = await fs.readFile(path.join(primary.home, "config.toml"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const target = path.join(account.home, "config.toml");
  let current = "";
  try {
    current = await fs.readFile(target, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const managed = buildManagedConfig(source, current);
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, managed, { mode: 0o600 });
  await fs.rename(temporary, target);
  await fs.chmod(target, 0o600);
}
