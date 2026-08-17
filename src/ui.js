import { limitBuckets, mainLimit, orderedWindows, remainingPercent } from "./router.js";

const colorEnabled = process.stdout.isTTY && !process.env.NO_COLOR;
const ansi = {
  bold: (value) => style("1", value),
  dim: (value) => style("2", value),
  green: (value) => style("32", value),
  yellow: (value) => style("33", value),
  red: (value) => style("31", value),
  cyan: (value) => style("36", value),
};

function style(code, value) {
  return colorEnabled ? `\u001b[${code}m${value}\u001b[0m` : String(value);
}

export function renderStatus(config, snapshots, selection = null, now = new Date()) {
  const lines = [];
  const mode = config.mode === "auto"
    ? `AUTO · ${config.reservePercent}% reserve`
    : `MANUAL · ${config.accounts.find((account) => account.id === config.manualAccount)?.label || "unknown"}`;
  lines.push(`${ansi.bold("Codex Subscription Router")}  ${ansi.cyan(mode)}`);
  lines.push(ansi.dim("─".repeat(72)));

  for (const account of config.accounts) {
    const snapshot = snapshots.find((entry) => entry.id === account.id);
    const selected = selection?.account.id === account.id;
    const marker = selected ? ansi.green("●") : "○";
    const enabled = account.enabled ? "" : ansi.dim(" · disabled");
    const identity = snapshot?.identity;
    const accountMeta = identity?.email
      ? `${maskEmail(identity.email)} · ${planLabel(identity.planType)}`
      : snapshot?.error || "not signed in";
    lines.push(`${marker} ${ansi.bold(account.label)}${enabled}  ${ansi.dim(accountMeta)}`);

    if (!account.enabled) continue;
    if (snapshot?.error) {
      lines.push(`  ${ansi.red("Unavailable")}  ${snapshot.error}`);
      continue;
    }
    if (!snapshot?.connected) {
      lines.push(`  ${ansi.yellow("Not signed in")}`);
      continue;
    }
    const limit = mainLimit(snapshot);
    const windows = orderedWindows(limit);
    if (windows.length === 0) {
      lines.push(`  ${ansi.yellow("Usage unavailable")}${snapshot?.usageError ? `  ${snapshot.usageError}` : ""}`);
    } else {
      for (const window of windows) {
        const remaining = remainingPercent(window);
        const label = windowLabel(window);
        lines.push(`  ${label.padEnd(8)} ${bar(remaining)}  ${formatPercent(remaining)} left  ${formatReset(window.resetsAt, now)}`);
      }
    }
    const extras = Object.entries(limitBuckets(snapshot)).filter(([id]) => id !== (limit?.limitId || "codex"));
    for (const [, extra] of extras) {
      const window = orderedWindows(extra).at(-1);
      if (!window) continue;
      lines.push(`  ${String(extra.limitName || extra.limitId).slice(0, 8).padEnd(8)} ${bar(remainingPercent(window))}  ${formatPercent(remainingPercent(window))} left`);
    }
  }

  if (selection) {
    lines.push(ansi.dim("─".repeat(72)));
    lines.push(`${ansi.green("Selected")} ${ansi.bold(selection.account.label)} · ${selection.reason}`);
  }
  return lines.join("\n");
}

export function renderAccounts(config) {
  return config.accounts
    .map((account) => {
      const mode = account.id === config.manualAccount && config.mode === "manual" ? "manual" : account.enabled ? "enabled" : "disabled";
      return `${account.id.padEnd(40)} ${account.label.padEnd(20)} ${mode.padEnd(8)} ${account.home}`;
    })
    .join("\n");
}

export function statusAsJson(config, snapshots, selection) {
  return JSON.stringify({
    mode: config.mode,
    reservePercent: config.reservePercent,
    selectedAccountId: selection?.account.id ?? null,
    selectionReason: selection?.reason ?? null,
    accounts: config.accounts.map((account) => {
      const snapshot = snapshots.find((entry) => entry.id === account.id);
      const windows = orderedWindows(mainLimit(snapshot));
      const longest = windows.at(-1);
      const weekly = Number(longest?.windowDurationMins || 0) >= 6 * 24 * 60 ? longest : null;
      const shortest = windows[0];
      const short = windows.length > 1 || (shortest && shortest !== weekly) ? shortest : null;
      return {
        id: account.id,
        label: account.label,
        enabled: account.enabled,
        connected: Boolean(snapshot?.connected),
        email: snapshot?.identity?.email ?? null,
        planType: snapshot?.identity?.planType ?? null,
        shortRemainingPercent: short ? remainingPercent(short) : null,
        weeklyRemainingPercent: weekly ? remainingPercent(weekly) : null,
        rateLimits: snapshot?.limits ?? null,
        usageError: snapshot?.usageError ?? null,
        error: snapshot?.error ?? null,
      };
    }),
  }, null, 2);
}

function bar(percent, width = 20) {
  const filled = Math.round((percent / 100) * width);
  const raw = `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
  if (percent <= 10) return ansi.red(raw);
  if (percent <= 30) return ansi.yellow(raw);
  return ansi.green(raw);
}

function formatPercent(value) {
  return `${Math.round(value).toString().padStart(3)}%`;
}

function windowLabel(window) {
  const minutes = Number(window.windowDurationMins || 0);
  if (minutes >= 6 * 24 * 60) return "Weekly";
  if (minutes >= 60) return `${Math.round(minutes / 60)} hour`;
  return `${minutes} min`;
}

function formatReset(timestamp, now) {
  if (!timestamp) return "reset unknown";
  const milliseconds = Number(timestamp) * 1000 - now.getTime();
  if (milliseconds <= 0) return "reset due";
  const totalMinutes = Math.ceil(milliseconds / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `resets in ${days}d ${hours}h`;
  if (hours > 0) return `resets in ${hours}h ${minutes}m`;
  return `resets in ${minutes}m`;
}

function maskEmail(email) {
  const [local, domain] = String(email).split("@");
  if (!domain) return "signed in";
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"•".repeat(Math.max(2, Math.min(6, local.length - visible.length)))}@${domain}`;
}

function planLabel(plan) {
  const labels = {
    free: "Free",
    go: "Go",
    plus: "Plus",
    prolite: "Pro 5x",
    pro: "Pro 20x",
    team: "Team",
    business: "Business",
    edu: "Edu",
    enterprise: "Enterprise",
  };
  return labels[plan] || plan || "ChatGPT";
}
