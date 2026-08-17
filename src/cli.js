#!/usr/bin/env node

import fs from "node:fs/promises";

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createManagedAccount,
  findAccount,
  loadConfig,
  saveConfig,
  syncManagedConfig,
} from "./config.js";
import { probeAccount } from "./codex-server.js";
import { chooseAccount } from "./router.js";
import { resolveSessionOwner } from "./sessions.js";
import { managedAccountDeleteRoot } from "./safety.js";
import { renderAccounts, renderStatus, statusAsJson } from "./ui.js";

const argv = process.argv.slice(2);
const command = argv.shift() || "status";

try {
  switch (command) {
    case "status":
      await statusCommand(argv);
      break;
    case "dashboard":
      await statusCommand(["--watch", ...argv]);
      break;
    case "account":
    case "accounts":
      await accountCommand(argv);
      break;
    case "mode":
      await modeCommand(argv);
      break;
    case "reserve":
      await reserveCommand(argv);
      break;
    case "run":
      await runCommand(argv);
      break;
    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;
    case "version":
    case "--version":
    case "-V":
      console.log("codex-cli-sub-router 0.1.0");
      break;
    default:
      throw new Error(`Unknown command: ${command}. Run codex-router help.`);
  }
} catch (error) {
  console.error(`codex-router: ${error.message}`);
  process.exitCode = 1;
}

async function statusCommand(args) {
  let json = false;
  let watchSeconds = null;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (value === "--json") json = true;
    else if (value === "--watch") {
      const next = args[index + 1];
      if (next && !next.startsWith("-")) {
        watchSeconds = positiveNumber(next, "watch interval");
        index++;
      } else {
        watchSeconds = 30;
      }
    } else {
      throw new Error(`Unknown status option: ${value}`);
    }
  }
  if (json && watchSeconds !== null) throw new Error("--json and --watch cannot be combined");

  do {
    const config = await loadConfig();
    const snapshots = await probeAll(config);
    let selection = null;
    let routingError = null;
    try {
      selection = chooseAccount(config, snapshots);
    } catch (error) {
      routingError = error.message;
    }
    if (watchSeconds !== null && process.stdout.isTTY) process.stdout.write("\u001b[2J\u001b[H");
    if (json) {
      const body = JSON.parse(statusAsJson(config, snapshots, selection));
      body.routingError = routingError;
      console.log(JSON.stringify(body, null, 2));
    } else {
      console.log(renderStatus(config, snapshots, selection));
      if (routingError) console.log(`\nRouting unavailable: ${routingError}`);
      if (watchSeconds !== null) console.log(`\nRefreshing every ${watchSeconds}s · Ctrl-C to stop`);
    }
    if (watchSeconds === null) break;
    await delay(watchSeconds * 1000);
  } while (true);
}

async function accountCommand(args) {
  const action = args.shift() || "list";
  const config = await loadConfig();
  switch (action) {
    case "list":
      if (args.length) throw new Error("account list accepts no arguments");
      console.log(renderAccounts(config));
      return;
    case "add": {
      const label = args.shift();
      if (!label || args.length) throw new Error('Usage: codex-router account add "Label"');
      const account = createManagedAccount(config, label);
      config.accounts.push(account);
      await syncManagedConfig(account, config);
      await saveConfig(config);
      console.log(`Created ${account.label} (${account.id}). Starting ChatGPT device login...`);
      const exitCode = await runCodex(config, account, ["login", "--device-auth"]);
      if (exitCode !== 0) {
        throw new Error(`Login exited with code ${exitCode}; the account was kept for "account login ${account.id}"`);
      }
      const snapshot = await probePreparedAccount(config, account);
      if (!snapshot.connected) throw new Error(`Login completed but account check failed: ${snapshot.error || "not signed in"}`);
      console.log(`Connected ${account.label} as ${snapshot.identity?.email || snapshot.identity?.type}.`);
      return;
    }
    case "login": {
      const account = findOnlyAccount(config, args, "account login <account>");
      await syncManagedConfig(account, config);
      const exitCode = await runCodex(config, account, ["login", "--device-auth"]);
      if (exitCode !== 0) throw new Error(`Login exited with code ${exitCode}`);
      return;
    }
    case "enable":
    case "disable": {
      const account = findOnlyAccount(config, args, `account ${action} <account>`);
      account.enabled = action === "enable";
      if (!account.enabled && config.mode === "manual" && config.manualAccount === account.id) {
        throw new Error("Switch to auto mode or another manual account before disabling this account");
      }
      await saveConfig(config);
      console.log(`${account.label} ${account.enabled ? "enabled" : "disabled"}.`);
      return;
    }
    case "rename": {
      if (args.length !== 2) throw new Error('Usage: codex-router account rename <account> "New label"');
      const account = findAccount(config, args[0]);
      const label = args[1].trim();
      if (!label) throw new Error("New label cannot be empty");
      if (config.accounts.some((entry) => entry.id !== account.id && entry.label.toLocaleLowerCase("en-US") === label.toLocaleLowerCase("en-US"))) {
        throw new Error(`Account label already exists: ${label}`);
      }
      account.label = label;
      await saveConfig(config);
      console.log(`Renamed account to ${label}.`);
      return;
    }
    case "remove": {
      const yesIndex = args.indexOf("--yes");
      const confirmed = yesIndex !== -1;
      if (confirmed) args.splice(yesIndex, 1);
      const account = findOnlyAccount(config, args, "account remove <account> --yes");
      if (!account.managed) throw new Error("The primary account cannot be removed");
      if (!confirmed) throw new Error(`Refusing to delete ${account.home} without --yes`);
      if (config.mode === "manual" && config.manualAccount === account.id) {
        throw new Error("Switch to auto mode or another manual account before removing this account");
      }
      const deleteRoot = await managedAccountDeleteRoot(account);
            config.accounts = config.accounts.filter((entry) => entry.id !== account.id);
      await saveConfig(config);
      await fs.rm(deleteRoot, { recursive: true, force: true });
      console.log(`Removed ${account.label}.`);
      return;
    }
    default:
      throw new Error(`Unknown account command: ${action}`);
  }
}

async function modeCommand(args) {
  const mode = args.shift();
  const config = await loadConfig();
  if (mode === "auto") {
    if (args.length) throw new Error("Usage: codex-router mode auto");
    config.mode = "auto";
    await saveConfig(config);
    console.log("Automatic quota-aware switching enabled.");
    return;
  }
  if (mode === "manual") {
    const account = findOnlyAccount(config, args, "mode manual <account>");
    if (!account.enabled) throw new Error(`Account is disabled: ${account.label}`);
    config.mode = "manual";
    config.manualAccount = account.id;
    await saveConfig(config);
    console.log(`Manual mode: ${account.label}.`);
    return;
  }
  throw new Error("Usage: codex-router mode auto | mode manual <account>");
}

async function reserveCommand(args) {
  if (args.length !== 1) throw new Error("Usage: codex-router reserve <0-99>");
  const reservePercent = Number(args[0]);
  if (!Number.isFinite(reservePercent) || reservePercent < 0 || reservePercent >= 100) {
    throw new Error("Reserve must be between 0 and 99 percent");
  }
  const config = await loadConfig();
  config.reservePercent = reservePercent;
  await saveConfig(config);
  console.log(`Automatic routing reserve set to ${reservePercent}%.`);
}

async function runCommand(args) {
  let requestedAccount = null;
  let dryRun = false;
  let quiet = false;
  let codexArgs = [];
  let passthrough = false;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (passthrough) codexArgs.push(value);
    else if (value === "--") passthrough = true;
    else if (value === "--account") requestedAccount = requiredValue(args, ++index, "--account");
    else if (value === "--dry-run") dryRun = true;
    else if (value === "--quiet") quiet = true;
    else codexArgs.push(value);
  }

  const config = await loadConfig();
  const sessionRoute = await resolveSessionOwner(config, codexArgs);
    const requested = requestedAccount ? findAccount(config, requestedAccount) : null;
    if (requested && sessionRoute?.intent?.explicitId && sessionRoute.account?.id !== requested.id) {
      throw new Error(`Session ${sessionRoute.intent.explicitId} belongs to ${sessionRoute.account.label}, not ${requested.label}`);
    }
  if (!requested && sessionRoute && !sessionRoute.account) {
      const guidance = sessionRoute.intent.useLast
        ? "--last is account-local. Pass --account <account> so Codex can apply its cwd and source filters."
        : "Resume/fork pickers are account-local. Pass --account <account> or a session UUID.";
      throw new Error(guidance);
    }
  if (!requestedAccount && sessionRoute?.account && !sessionRoute.account.enabled) {
    throw new Error(`Session owner is disabled: ${sessionRoute.account.label}`);
  }
  if (!requestedAccount && sessionRoute?.args) codexArgs = sessionRoute.args;

  const snapshots = await probeAll(config);
  let selection;
  if (requestedAccount) {
    const account = requested;
    const snapshot = snapshots.find((entry) => entry.id === account.id);
    if (!account.enabled) throw new Error(`Account is disabled: ${account.label}`);
    if (!snapshot?.connected) throw new Error(`Account is unavailable: ${account.label}${snapshot?.error ? ` (${snapshot.error})` : ""}`);
    selection = { account, snapshot, reason: "one-run override", score: null };
  } else if (sessionRoute?.account) {
    const account = sessionRoute.account;
    const snapshot = snapshots.find((entry) => entry.id === account.id);
    if (!snapshot?.connected) throw new Error(`Session owner is unavailable: ${account.label}${snapshot?.error ? ` (${snapshot.error})` : ""}`);
    selection = { account, snapshot, reason: sessionRoute.reason, score: null };
  } else {
    selection = chooseAccount(config, snapshots);
  }
  await syncManagedConfig(selection.account, config);

  if (dryRun) {
    console.log(JSON.stringify({
      accountId: selection.account.id,
      label: selection.account.label,
      home: selection.account.home,
      reason: selection.reason,
      sessionId: sessionRoute?.session?.id ?? null,
      codexBinary: config.codexBinary,
      args: codexArgs,
    }, null, 2));
    return;
  }
  if (!quiet) console.error(`codex-router: ${selection.account.label} · ${selection.reason}`);
  const exitCode = await runCodex(config, selection.account, codexArgs);
  process.exitCode = exitCode;
}

async function probeAll(config) {
  await Promise.all(config.accounts.filter((account) => account.enabled).map((account) => syncManagedConfig(account, config)));
  return Promise.all(config.accounts.map((account) => {
    if (!account.enabled) {
      return {
        id: account.id,
        label: account.label,
        enabled: false,
        connected: false,
        identity: null,
        limits: null,
        error: null,
      };
    }
    return probeAccount(account, config.codexBinary);
  }));
}

async function probePreparedAccount(config, account) {
  await syncManagedConfig(account, config);
  return probeAccount(account, config.codexBinary);
}

function runCodex(config, account, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.codexBinary, args, {
      env: {
        ...process.env,
        CODEX_HOME: account.home,
        CODEX_SQLITE_HOME: account.home,
      },
      stdio: "inherit",
    });
    child.once("error", (error) => reject(new Error(`Cannot start Codex: ${error.message}`)));
    child.once("exit", (code, signal) => {
      if (signal) reject(new Error(`Codex terminated by ${signal}`));
      else resolve(code ?? 1);
    });
  });
}

function findOnlyAccount(config, args, usage) {
  if (args.length !== 1) throw new Error(`Usage: codex-router ${usage}`);
  return findAccount(config, args[0]);
}

function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} must be positive`);
  return number;
}

function requiredValue(args, index, option) {
  if (index >= args.length) throw new Error(`${option} requires a value`);
  return args[index];
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function printHelp() {
  console.log(`Codex Subscription Router

Usage:
  codex-router status [--json] [--watch [seconds]]
  codex-router dashboard [seconds]
  codex-router account list
  codex-router account add "Label"
  codex-router account login <account>
  codex-router account enable|disable <account>
  codex-router account rename <account> "New label"
  codex-router account remove <account> --yes
  codex-router mode auto
  codex-router mode manual <account>
  codex-router reserve <0-99>
  codex-router run [--account <account>] [--dry-run] [--quiet] [--] [codex args]

Behavior:
  Every run refreshes all enabled subscriptions through the official Codex
  app-server, then launches the official Codex CLI with the selected account's
  isolated CODEX_HOME. Manual mode and --account never copy or expose tokens.

Install this checkout:
  npm link

Examples:
  csr account add "Work Pro"
  csr status
  csr mode auto
  csr run -- --model gpt-5.3-codex
  csr mode manual "Work Pro"`);
}
