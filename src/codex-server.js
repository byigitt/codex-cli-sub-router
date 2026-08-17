import { spawn } from "node:child_process";
import readline from "node:readline";

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_STDERR = 8_192;

export class CodexAppServer {
  constructor({ codexBinary, codexHome, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.codexBinary = codexBinary;
    this.codexHome = codexHome;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.process = null;
    this.closed = false;
  }

  async start() {
    if (this.process) return;
    const child = spawn(this.codexBinary, ["app-server", "--stdio"], {
      env: {
        ...process.env,
        CODEX_HOME: this.codexHome,
        CODEX_SQLITE_HOME: this.codexHome,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = child;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-MAX_STDERR);
    });
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.#handleLine(line));
    child.once("error", (error) => this.#failAll(new Error(`Cannot start Codex: ${error.message}`)));
    child.once("exit", (code, signal) => {
      const detail = this.stderr.trim();
      const suffix = detail ? `: ${detail}` : "";
      this.#failAll(new Error(`Codex app-server exited (${signal || code})${suffix}`));
    });

    await this.request("initialize", {
      clientInfo: { name: "codex-cli-sub-router", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    this.notify("initialized");
  }

  request(method, params) {
    if (!this.process || this.closed) return Promise.reject(new Error("Codex app-server is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.#write(params === undefined ? { id, method } : { id, method, params });
    });
  }

  notify(method, params) {
    if (!this.process || this.closed) return;
    this.#write(params === undefined ? { method } : { method, params });
  }

  async close() {
    if (!this.process || this.closed) return;
    this.closed = true;
    const child = this.process;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGINT");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }

  #write(message) {
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id === undefined || message.method) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(new Error(`${pending.method}: ${message.error.message || "unknown app-server error"}`));
    } else {
      pending.resolve(message.result);
    }
  }

  #failAll(error) {
    if (this.closed && this.pending.size === 0) return;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export async function probeAccount(account, codexBinary, options = {}) {
  const server = new CodexAppServer({
    codexBinary,
    codexHome: account.home,
    timeoutMs: options.timeoutMs,
  });
  try {
    await server.start();
    const accountResult = await server.request("account/read", { refreshToken: false });
    const identity = accountResult?.account ?? null;
    let limits = null;
    let usageError = null;
    if (identity?.type === "chatgpt") {
      try {
        limits = await server.request("account/rateLimits/read");
      } catch (error) {
        usageError = error.message;
      }
    }
    return {
      id: account.id,
      label: account.label,
      enabled: account.enabled,
      connected: Boolean(identity),
      identity,
      limits,
      usageError,
      error: null,
    };
  } catch (error) {
    return {
      id: account.id,
      label: account.label,
      enabled: account.enabled,
      connected: false,
      identity: null,
      limits: null,
      usageError: null,
      error: error.message,
    };
  } finally {
    await server.close();
  }
}
