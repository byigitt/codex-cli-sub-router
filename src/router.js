const MIN_HORIZON_HOURS = 1 / 60;
const FALLBACK_HORIZON_HOURS = 7 * 24;

export function limitBuckets(snapshot) {
  const byId = snapshot?.limits?.rateLimitsByLimitId;
  if (byId && typeof byId === "object" && Object.keys(byId).length > 0) return byId;
  const legacy = snapshot?.limits?.rateLimits;
  return legacy ? { [legacy.limitId || "codex"]: legacy } : {};
}

export function mainLimit(snapshot) {
  const buckets = limitBuckets(snapshot);
  return buckets.codex || Object.values(buckets)[0] || null;
}

export function orderedWindows(limit) {
  return [limit?.primary, limit?.secondary]
    .filter(Boolean)
    .sort((left, right) => (left.windowDurationMins || 0) - (right.windowDurationMins || 0));
}

export function accountCapacity(snapshot, reservePercent = 0) {
  if (!snapshot?.enabled) return { available: false, reason: "disabled" };
  if (snapshot.error) return { available: false, reason: snapshot.error };
  if (!snapshot.connected) return { available: false, reason: "not signed in" };
  if (snapshot.identity?.type !== "chatgpt") return { available: false, reason: "not a ChatGPT subscription" };

  const limit = mainLimit(snapshot);
  if (!limit) return { available: true, unknown: true, reason: "usage unavailable" };
  if (limit.spendControlReached || limit.rateLimitReachedType) {
    return { available: false, reason: "quota depleted" };
  }
  const windows = orderedWindows(limit);
  const depleted = windows.find((window) => Number(window.usedPercent) >= 100);
  if (depleted) return { available: false, reason: "quota window depleted" };
  const weekly = windows.at(-1);
  const remaining = weekly ? remainingPercent(weekly) : null;
  if (remaining !== null && remaining <= reservePercent) {
    return { available: false, reason: `at ${reservePercent}% reserve` };
  }
  return { available: true, unknown: windows.length === 0, reason: "available" };
}

export function chooseAccount(config, snapshots, now = new Date()) {
  if (config.mode === "manual") {
    const account = config.accounts.find((entry) => entry.id === config.manualAccount);
    if (!account) throw new Error(`Manual account does not exist: ${config.manualAccount}`);
    if (!account.enabled) throw new Error(`Manual account is disabled: ${account.label}`);
    const snapshot = snapshots.find((entry) => entry.id === account.id);
    if (!snapshot?.connected) {
      throw new Error(`Manual account is unavailable: ${account.label}${snapshot?.error ? ` (${snapshot.error})` : ""}`);
    }
    return { account, snapshot, reason: "manual selection", score: null };
  }

  const candidates = [];
  const rejected = [];
  for (const account of config.accounts) {
    const snapshot = snapshots.find((entry) => entry.id === account.id);
    const capacity = accountCapacity(snapshot, config.reservePercent);
    if (!capacity.available) {
      rejected.push(`${account.label}: ${capacity.reason}`);
      continue;
    }
    const score = urgencyScore(snapshot, now);
    const limit = mainLimit(snapshot);
    const windows = orderedWindows(limit);
    candidates.push({
      account,
      snapshot,
      score,
      unknown: capacity.unknown,
      shortUsed: Number(windows[0]?.usedPercent ?? 0),
      weeklyUsed: Number(windows.at(-1)?.usedPercent ?? 0),
    });
  }

  if (candidates.length === 0) {
    const detail = rejected.length ? ` (${rejected.join("; ")})` : "";
    throw new Error(`No enabled subscription has usable quota${detail}`);
  }
  candidates.sort((left, right) => {
    if (left.unknown !== right.unknown) return left.unknown ? 1 : -1;
    if (Math.abs(left.score - right.score) > 1e-9) return right.score - left.score;
    if (left.shortUsed !== right.shortUsed) return left.shortUsed - right.shortUsed;
    if (left.weeklyUsed !== right.weeklyUsed) return left.weeklyUsed - right.weeklyUsed;
    return Date.parse(left.account.createdAt) - Date.parse(right.account.createdAt);
  });
  const selected = candidates[0];
  return {
    account: selected.account,
    snapshot: selected.snapshot,
    score: selected.score,
    reason: selected.unknown ? "only account with unknown usage" : "quota expiring soonest",
  };
}

export function urgencyScore(snapshot, now = new Date()) {
  const windows = orderedWindows(mainLimit(snapshot));
  const weekly = windows.at(-1);
  if (!weekly) return -1;
  const remaining = remainingPercent(weekly);
  let horizon = Number(weekly.windowDurationMins) > 0
    ? Number(weekly.windowDurationMins) / 60
    : FALLBACK_HORIZON_HOURS;
  if (Number(weekly.resetsAt) > 0) {
    const untilReset = (Number(weekly.resetsAt) * 1000 - now.getTime()) / 3_600_000;
    if (untilReset > 0) horizon = untilReset;
  }
  return remaining / Math.max(horizon, MIN_HORIZON_HOURS);
}

export function remainingPercent(window) {
  return Math.max(0, Math.min(100, 100 - Number(window?.usedPercent || 0)));
}
