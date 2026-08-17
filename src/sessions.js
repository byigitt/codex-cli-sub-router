import fs from "node:fs/promises";
import path from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOP_LEVEL_COMMANDS = new Set([
  "exec", "e", "review", "login", "logout", "mcp", "plugin", "mcp-server",
  "app-server", "remote-control", "app", "completion", "update", "doctor", "sandbox",
  "debug", "apply", "a", "resume", "archive", "delete", "unarchive", "fork", "cloud",
  "exec-server", "features", "help",
]);
const EXEC_COMMANDS = new Set(["resume", "review", "help"]);
const GLOBAL_VALUE_OPTIONS = new Set([
  "-c", "--config", "--enable", "--disable", "--remote", "--remote-auth-token-env",
  "-m", "--model", "--local-provider", "-p", "--profile", "-s", "--sandbox",
  "-C", "--cd", "--add-dir", "-a", "--ask-for-approval",
]);
const EXEC_VALUE_OPTIONS = new Set([
  ...GLOBAL_VALUE_OPTIONS, "--output-schema", "--color", "-o", "--output-last-message",
]);
const VARIADIC_VALUE_OPTIONS = new Set(["-i", "--image"]);
const ROLLOUT_ID = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export function sessionIntent(codexArgs) {
  const topLevel = findCommand(codexArgs, 0, GLOBAL_VALUE_OPTIONS, TOP_LEVEL_COMMANDS);
  if (!topLevel) return null;

  let command = topLevel.command;
  let commandIndex = topLevel.index;
  if (command === "exec" || command === "e") {
    const nested = findCommand(codexArgs, commandIndex + 1, EXEC_VALUE_OPTIONS, EXEC_COMMANDS);
    if (!nested || nested.command !== "resume") return null;
    command = "resume";
    commandIndex = nested.index;
  } else if (command !== "resume" && command !== "fork") {
    return null;
  }

  const rawTail = codexArgs.slice(commandIndex + 1);
  const terminator = rawTail.indexOf("--");
  const tail = terminator === -1 ? rawTail : rawTail.slice(0, terminator);
  const explicitId = tail.find((value) => UUID.test(value));
  return {
    command,
    commandIndex,
    explicitId: explicitId || null,
    useLast: tail.includes("--last"),
    picker: !explicitId && !tail.includes("--last"),
  };
}

function findCommand(args, start, valueOptions, commands) {
  for (let index = start; index < args.length;) {
    const value = args[index];
    if (value === "--") return null;
    if (!value.startsWith("-") || value === "-") {
      return { command: value, index };
    }
    const option = value.split("=", 1)[0];
    if (value.includes("=")) {
      index++;
    } else if (VARIADIC_VALUE_OPTIONS.has(option)) {
      index++;
      while (index < args.length && !args[index].startsWith("-") && !commands.has(args[index])) index++;
    } else if (valueOptions.has(option)) {
      index += 2;
    } else {
      index++;
    }
  }
  return null;
}

export async function resolveSessionOwner(config, codexArgs) {
  const intent = sessionIntent(codexArgs);
  if (!intent) return null;
  if (intent.picker || intent.useLast) {
    return {
      intent,
      account: null,
      session: null,
      reason: intent.useLast
        ? "last selection requires an account-local Codex index"
        : "session picker has no known account owner",
      args: codexArgs,
    };
  }

  const sessions = (await Promise.all(config.accounts.map(scanAccountSessions))).flat();
  const matches = sessions.filter((entry) => entry.id.toLocaleLowerCase("en-US") === intent.explicitId.toLocaleLowerCase("en-US"));
  if (matches.length > 1) throw new Error(`Session ${intent.explicitId} exists in multiple account homes`);
  const session = matches[0];
  if (!session) throw new Error(`Session ${intent.explicitId} was not found in any account home`);
  const account = config.accounts.find((entry) => entry.id === session.accountId);
  if (!account) throw new Error(`Session owner no longer exists: ${session.accountId}`);

  return {
    intent,
    account,
    session,
    reason: "session owner",
    args: codexArgs,
  };
}

export async function scanAccountSessions(account) {
  const root = path.join(account.home, "sessions");
  const sessions = [];
  await walk(root, async (_file, entry) => {
    if (!entry.isFile()) return;
    const match = ROLLOUT_ID.exec(entry.name);
    if (!match) return;
    sessions.push({
      accountId: account.id,
      id: match[1],
    });
  });
  return sessions;
}

async function walk(directory, visit) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  await Promise.all(entries.map(async (entry) => {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(child, visit);
    else await visit(child, entry);
  }));
}
