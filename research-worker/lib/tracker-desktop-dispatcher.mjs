import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { AppError } from "./errors.mjs";
import { isRetryableResearchFailure } from "./research-retry.mjs";
import { atomicWriteFile, isRetryableAtomicReplaceError, readJsonFile } from "./atomic-file-store.mjs";

const DEFAULT_MODEL = "gpt-6.1-sol";
const DEFAULT_EFFORT = "xhigh";
const WORKFLOW_MODELS = Object.freeze({ research: Object.freeze({ model: "gpt-6.1-sol", reasoningEffort: "xhigh" }) });
const WEB_SEARCH_MODE = "live";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_TURN_TIMEOUT_MS = 16 * 60 * 1000;
const STATUS_CACHE_MS = 15_000;
const REHYDRATE_INTERVAL_MS = 15_000;
const NO_TURN_CONFIRMATION_MS = 5_000;
const LEDGER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const REQUIRED_BUILDER_TOOLS = Object.freeze(["complete_job_capture"]);
const DISABLED_CODEX_FEATURES = Object.freeze([
  "apps",
  "artifact",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "computer_use",
  "hooks",
  "image_generation",
  "in_app_browser",
  "multi_agent",
  "multi_agent_v2",
  "network_proxy",
  "plugins",
  "remote_plugin",
  "shell_tool",
  "skill_search",
  "sleep_tool",
  "tool_suggest",
  "unified_exec",
  "view_image",
  "workspace_dependencies"
]);
const IMAGE_TYPES = Object.freeze({
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp"
});
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_BUFFERED_TURN_NOTIFICATIONS = 100;
const OPERATION_ID = /^[A-Za-z0-9:_-]{8,200}$/u;
const APPROVAL_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const TERMINAL_TURN_STATUSES = new Set(["completed", "failed", "interrupted"]);
const TERMINAL_OPERATION_PHASES = new Set(["completed", "failed", "terminated"]);

function cleanMessage(value, fallback) {
  const text = String(value || "").replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  return (text || fallback).slice(0, 500);
}

function desktopError(message, code, details = {}, status = 503) {
  return new AppError(message, { status, code, details });
}

function deliveryAmbiguous(message, details = {}) {
  return desktopError(message, "CHATGPT_DELIVERY_AMBIGUOUS", {
    deliveryAmbiguous: true,
    phase: "submitted",
    ...details
  });
}

function preSubmitError(error, phase = "before_submit") {
  if (error instanceof AppError) {
    error.details = {
      deliveryAmbiguous: false,
      phase,
      ...(error.details || {})
    };
    return error;
  }
  return Object.assign(desktopError(
    cleanMessage(error?.message, "The Codex desktop task could not be prepared."),
    "CHATGPT_DESKTOP_PREPARE_FAILED",
    { deliveryAmbiguous: false, phase }
  ), { cause: error });
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function safeTitle(value) {
  return String(value || "Job tracker prompt")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 120) || "Job tracker prompt";
}

function trustedBuilderMcpUrl(value) {
  let url;
  try { url = new URL(String(value || "")); }
  catch { url = null; }
  if (!url || url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !["/mcp", "/mcp/"].includes(url.pathname) || url.username || url.password ||
    url.search || url.hash) {
    throw new TypeError("Desktop Codex requires a plain loopback Resume Builder /mcp URL.");
  }
  url.pathname = "/mcp";
  return url.href;
}

function appServerError(error, fallback, details = {}) {
  const message = cleanMessage(error?.message || error?.data?.message, fallback);
  return desktopError(message, "CHATGPT_DESKTOP_PROTOCOL_ERROR", {
    deliveryAmbiguous: false,
    phase: "app_server",
    ...details
  });
}

export async function newestBundledCodex(localAppData) {
  if (!localAppData) return null;
  const binRoot = path.join(localAppData, "OpenAI", "Codex", "bin");
  let entries;
  try { entries = await fs.readdir(binRoot, { withFileTypes: true }); }
  catch { return null; }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const executable = path.join(binRoot, entry.name, process.platform === "win32" ? "codex.exe" : "codex");
    try {
      const stat = await fs.stat(executable);
      // Desktop updates can leave codex.exe behind after removing its helpers.
      // Such a process can accept turns but cannot execute any Builder tools.
      const host = await fs.stat(path.join(path.dirname(executable),
        process.platform === "win32" ? "codex-code-mode-host.exe" : "codex-code-mode-host"));
      if (stat.isFile() && host.isFile()) candidates.push({ executable, modified: stat.mtimeMs });
    } catch { /* another desktop release directory */ }
  }
  candidates.sort((left, right) => right.modified - left.modified);
  return candidates[0]?.executable || null;
}

async function configuredMcpServerNames(executable, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    let timer = null;
    const finish = (names = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(names);
    };
    let child;
    try {
      child = spawn(executable, ["mcp", "list", "--json"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"]
      });
    } catch {
      finish(null);
      return;
    }
    child.stdout?.on("data", (chunk) => {
      if (output.length <= 1024 * 1024) output += chunk.toString("utf8");
    });
    child.on("error", () => finish(null));
    child.on("exit", (code) => {
      if (code !== 0 || output.length > 1024 * 1024) return finish(null);
      try {
        const parsed = JSON.parse(output);
        if (!Array.isArray(parsed)) return finish(null);
        const names = parsed.map((item) => String(item?.name || ""));
        finish(names.every((name) => /^[A-Za-z0-9_-]+$/u.test(name)) ? names : null);
      } catch { finish(null); }
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already stopped */ }
      finish(null);
    }, Math.max(1, Number(timeoutMs) || 10_000));
    timer.unref?.();
  });
}

export async function findDesktopCodexExecutable(explicitPath = "") {
  const configured = String(explicitPath || process.env.JOB_RESEARCH_CODEX_PATH || "").trim();
  if (configured) {
    const resolved = path.resolve(configured);
    try {
      if ((await fs.stat(resolved)).isFile()) return resolved;
    } catch { /* use the actionable error below */ }
    throw desktopError("The configured Codex desktop runtime was not found. Check JOB_RESEARCH_CODEX_PATH.",
      "CHATGPT_DESKTOP_RUNTIME_MISSING", { deliveryAmbiguous: false, phase: "startup" });
  }
  const bundled = await newestBundledCodex(process.env.LOCALAPPDATA);
  if (bundled) return bundled;
  throw desktopError("A complete Codex Desktop runtime was not found. Update or reinstall Codex Desktop, then restart Job tracker.",
    "CHATGPT_DESKTOP_RUNTIME_MISSING", { deliveryAmbiguous: false, phase: "startup" });
}

export class CodexAppServerClient {
  constructor({ executable, args = [], cwd, spawnImpl = spawn,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
    this.executable = executable;
    this.args = args;
    this.cwd = cwd;
    this.spawnImpl = spawnImpl;
    this.requestTimeoutMs = requestTimeoutMs;
    this.child = null;
    this.starting = null;
    this.sequence = 0;
    this.pending = new Map();
    this.turnWaiters = new Map();
    this.turnNotifications = new Map();
    this.partialTurns = new Map();
    this.stderr = "";
    this.closing = false;
  }

  get connected() {
    return Boolean(this.child && this.child.exitCode == null && !this.child.killed);
  }

  async start() {
    if (this.connected) return;
    if (this.starting) return this.starting;
    this.closing = false;
    this.starting = this.startNow().finally(() => { this.starting = null; });
    return this.starting;
  }

  async startNow() {
    const child = this.spawnImpl(this.executable, this.args, {
      cwd: this.cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.child = child;
    this.stderr = "";
    child.stderr?.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-8192);
    });
    child.stdin?.on("error", (error) => this.failProcess(error, child));
    child.on("error", (error) => this.failProcess(error, child));
    child.on("exit", (code, signal) => this.failProcess(new Error(
      `Codex app-server stopped${code == null ? "" : ` with code ${code}`}${signal ? ` (${signal})` : ""}.`
    ), child));
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => this.receive(line));
    lines.on("error", (error) => this.failProcess(error, child));
    try {
      await this.request("initialize", {
        clientInfo: { name: "job-tracker-research", title: "Job tracker", version: "1.0.0" },
        capabilities: { experimentalApi: true }
      });
      this.notify("initialized", {});
    } catch (error) {
      if (this.child === child) this.child = null;
      try { child.stdin?.end(); } catch { /* startup already failed */ }
      if (child.exitCode == null && !child.killed) child.kill();
      throw error;
    }
  }

  send(frame) {
    if (!this.connected || !this.child.stdin?.writable) {
      throw desktopError("The Codex desktop runtime is not connected.",
        "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "app_server" });
    }
    this.child.stdin.write(`${JSON.stringify(frame)}\n`, "utf8");
  }

  notify(method, params = {}) {
    this.send({ method, params });
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(desktopError(`Codex app-server did not answer ${method} in time.`,
          "CHATGPT_DESKTOP_PROTOCOL_TIMEOUT", { deliveryAmbiguous: false, phase: method }));
      }, Math.max(1, Number(timeoutMs) || this.requestTimeoutMs));
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.send({ id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  receive(line) {
    let frame;
    try { frame = JSON.parse(line); }
    catch { return; }
    if (Object.hasOwn(frame, "id") && !frame.method) {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(frame.id);
      if (frame.error) pending.reject(appServerError(frame.error,
        `Codex app-server rejected ${pending.method}.`, { rpcCode: frame.error.code }));
      else pending.resolve(frame.result);
      return;
    }
    if (Object.hasOwn(frame, "id") && frame.method) {
      // Job tracker runs non-interactively. Any unexpected approval, elicitation,
      // or user-input request must fail the turn rather than hang invisibly.
      try {
        this.send({ id: frame.id, error: { code: -32601, message: "Job tracker cannot answer interactive requests." } });
      } catch { /* the runtime may have closed while the request was in flight */ }
      return;
    }
    if (frame.method === "item/started" || frame.method === "item/agentMessage/delta" ||
      frame.method === "item/completed") {
      this.handlePartialItem(frame);
    }
    const threadId = frame.params?.threadId;
    const turn = frame.params?.turn;
    if (frame.method === "turn/completed" && threadId && turn?.id) {
      this.captureTurn(threadId, turn);
    }
  }

  turnKey(threadId, turnId) {
    return `${threadId}:${turnId}`;
  }

  ensurePartialTurn(key) {
    let state = this.partialTurns.get(key);
    if (!state) {
      state = { items: new Map(), listeners: new Set() };
      this.partialTurns.set(key, state);
    }
    return state;
  }

  visiblePartialText(state) {
    const parts = [];
    for (const entry of state.items.values()) {
      if (entry.phase === "commentary") continue;
      if (entry.phase === "final_answer" || entry.phase == null) {
        if (entry.text) parts.push(entry.text);
      }
    }
    return parts.join("\n\n");
  }

  emitPartial(threadId, turnId, state) {
    const text = this.visiblePartialText(state);
    const payload = { text, threadId, turnId };
    for (const listener of [...state.listeners]) {
      try { listener(payload); }
      catch { /* a bad listener must not break app-server IO */ }
    }
  }

  handlePartialItem(frame) {
    const params = frame.params || {};
    const threadId = params.threadId;
    const turnId = params.turnId;
    if (!threadId || !turnId) return;
    const key = this.turnKey(threadId, turnId);
    const state = this.ensurePartialTurn(key);
    let changed = false;

    if (frame.method === "item/started") {
      const item = params.item;
      if (item?.type !== "agentMessage" || !item.id) return;
      state.items.set(item.id, {
        phase: item.phase == null ? null : item.phase,
        text: typeof item.text === "string" ? item.text : ""
      });
      changed = true;
    } else if (frame.method === "item/agentMessage/delta") {
      const itemId = params.itemId;
      if (!itemId) return;
      const entry = state.items.get(itemId) || { phase: null, text: "" };
      entry.text += String(params.delta || "");
      state.items.set(itemId, entry);
      changed = true;
    } else if (frame.method === "item/completed") {
      const item = params.item;
      if (item?.type !== "agentMessage" || !item.id) return;
      const previous = state.items.get(item.id);
      state.items.set(item.id, {
        phase: item.phase == null ? null : item.phase,
        text: typeof item.text === "string" ? item.text : (previous?.text || "")
      });
      changed = true;
    }

    if (changed) this.emitPartial(threadId, turnId, state);
  }

  captureTurn(threadId, turn) {
    const key = this.turnKey(threadId, turn.id);
    const waiters = this.turnWaiters.get(key) || [];
    this.turnWaiters.delete(key);
    this.partialTurns.delete(key);
    if (!waiters.length) {
      this.turnNotifications.set(key, turn);
      while (this.turnNotifications.size > MAX_BUFFERED_TURN_NOTIFICATIONS) {
        this.turnNotifications.delete(this.turnNotifications.keys().next().value);
      }
    }
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(turn);
    }
  }

  waitForTurn(threadId, turnId, timeoutMs = DEFAULT_TURN_TIMEOUT_MS, { onPartial } = {}) {
    const key = this.turnKey(threadId, turnId);
    const existing = this.turnNotifications.get(key);
    if (existing) {
      this.turnNotifications.delete(key);
      return Promise.resolve(existing);
    }
    const partial = this.ensurePartialTurn(key);
    if (typeof onPartial === "function") {
      partial.listeners.add(onPartial);
      const text = this.visiblePartialText(partial);
      if (text) {
        try { onPartial({ text, threadId, turnId }); }
        catch { /* ignore listener errors */ }
      }
    }
    return new Promise((resolve, reject) => {
      const settle = (fn, value) => {
        if (typeof onPartial === "function") partial.listeners.delete(onPartial);
        fn(value);
      };
      const timer = setTimeout(() => {
        const remaining = (this.turnWaiters.get(key) || []).filter((item) => item.resolve !== resolveSettled);
        if (remaining.length) this.turnWaiters.set(key, remaining);
        else this.turnWaiters.delete(key);
        settle(reject, desktopError("The Codex desktop task is still running.",
          "CHATGPT_DESKTOP_TURN_TIMEOUT", { deliveryAmbiguous: true, phase: "submitted", threadId, turnId }));
      }, Math.max(1, Number(timeoutMs) || DEFAULT_TURN_TIMEOUT_MS));
      timer.unref?.();
      const resolveSettled = (turn) => settle(resolve, turn);
      const rejectSettled = (error) => settle(reject, error);
      const waiters = this.turnWaiters.get(key) || [];
      waiters.push({ resolve: resolveSettled, reject: rejectSettled, timer });
      this.turnWaiters.set(key, waiters);
    });
  }

  failProcess(error, sourceChild = null) {
    if (sourceChild && this.child !== sourceChild) return;
    const child = this.child;
    this.child = null;
    if (this.closing) return;
    const issue = desktopError(
      cleanMessage(error?.message, "The Codex desktop runtime stopped unexpectedly."),
      "CHATGPT_DESKTOP_UNAVAILABLE",
      { deliveryAmbiguous: false, phase: "app_server" }
    );
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(issue);
    }
    this.pending.clear();
    for (const waiters of this.turnWaiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(issue);
      }
    }
    this.turnWaiters.clear();
    this.partialTurns.clear();
    if (child?.stdout?.destroy) child.stdout.destroy();
  }

  async close() {
    this.closing = true;
    const child = this.child;
    this.child = null;
    const issue = desktopError("The Codex desktop runtime was closed.",
      "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "app_server" });
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(issue);
    }
    this.pending.clear();
    for (const waiters of this.turnWaiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(issue);
      }
    }
    this.turnWaiters.clear();
    this.turnNotifications.clear();
    this.partialTurns.clear();
    if (!child) return;
    let finishExit;
    const exited = new Promise((resolve) => { finishExit = resolve; });
    const onExit = () => finishExit();
    child.once("exit", onExit);
    try { child.stdin?.end(); } catch { /* already closed */ }
    if (child.exitCode != null) finishExit();
    let graceTimer;
    await Promise.race([
      exited,
      new Promise((resolve) => { graceTimer = setTimeout(resolve, 250); })
    ]);
    clearTimeout(graceTimer);
    if (child.exitCode == null && !child.killed) child.kill();
    let timer;
    await Promise.race([
      exited,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 2_000);
      })
    ]);
    clearTimeout(timer);
    child.off("exit", onExit);
  }
}

function statusTools(entry) {
  if (!entry || typeof entry.tools !== "object" || Array.isArray(entry.tools)) return [];
  return Object.keys(entry.tools).sort();
}

function mcpStatusExplicitlyDisabled(entry) {
  if (entry?.enabled === false) return true;
  const status = typeof entry?.status === "string"
    ? entry.status
    : typeof entry?.status?.state === "string"
      ? entry.status.state
      : "";
  return status.trim().toLowerCase() === "disabled";
}

function turnOperationId(turn) {
  const direct = String(turn?.clientUserMessageId || turn?.client_user_message_id || "").trim();
  if (direct) return direct;
  const ids = (Array.isArray(turn?.items) ? turn.items : [])
    .filter((item) => item?.type === "userMessage")
    .map((item) => String(item?.clientId || "").trim())
    .filter(Boolean);
  return ids.length === 1 ? ids[0] : "";
}

function operationTurns(turns, operationId) {
  return turns.filter((turn) => turnOperationId(turn) === operationId);
}

function sameInterruptedApproval(left, right) {
  return !!left && ["requestId", "threadId", "turnId", "approvalId", "approvedAt"].every(key => left[key] === right?.[key]);
}
function approvedPreviousInterruptedTurn(record, turn) {
  if (turn.status === "interrupted" && (record.interviewPreviousTurnIds || []).includes(turn.id)) return true;
  return turn.status === "interrupted" && (record.previousInterruptedTurnIds || []).includes(turn.id) &&
    record.interruptedRecovery?.turnId === turn.id && record.interruptedRecovery?.threadId === record.threadId;
}

function listData(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.models)) return value.models;
  return [];
}

function safeImageName(value, type, index) {
  const extension = IMAGE_TYPES[type];
  let name = path.basename(String(value || ""))
    .replace(/[\p{C}<>:"|?*]/gu, "")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/gu, "");
  if (!name) return `question-${index + 1}${extension}`;
  const hasMatchingExtension = type === "image/jpeg"
    ? /\.jpe?g$/iu.test(name)
    : name.toLowerCase().endsWith(extension);
  if (!hasMatchingExtension) name = name.replace(/\.[^.]*$/u, "") + extension;
  return `${String(index + 1).padStart(2, "0")}-${name}`;
}

export class DesktopCodexDispatcher {
  constructor({ runtimeDir, builderMcpUrl = "http://127.0.0.1:8787/mcp",
    codexExecutable = "", model = DEFAULT_MODEL, reasoningEffort = DEFAULT_EFFORT,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    onStatus = null, onOperation = null, clientFactory = null, clock = () => Date.now(), writeAtomic = atomicWriteFile } = {}) {
    if (!runtimeDir) throw new TypeError("DesktopCodexDispatcher requires runtimeDir.");
    this.runtimeDir = path.resolve(runtimeDir);
    this.mode = "desktop-codex";
    this.workDir = path.join(this.runtimeDir, "codex-desktop-workspace");
    this.imageRoot = path.join(this.workDir, "images");
    this.ledgerPath = path.join(this.runtimeDir, "desktop-dispatch-ledger.json");
    this.builderMcpUrl = trustedBuilderMcpUrl(builderMcpUrl);
    this.codexExecutable = codexExecutable;
    this.model = String(model || DEFAULT_MODEL).trim();
    this.reasoningEffort = String(reasoningEffort || DEFAULT_EFFORT).trim();
    this.requestTimeoutMs = requestTimeoutMs;
    this.turnTimeoutMs = turnTimeoutMs;
    this.onStatus = typeof onStatus === "function" ? onStatus : null;
    this.onOperation = typeof onOperation === "function" ? onOperation : null;
    this.clientFactory = clientFactory;
    this.clock = clock;
    this.writeAtomic = writeAtomic;
    this.client = null;
    this.starting = null;
    this.closing = false;
    this.lastStatusAt = 0;
    this.lastStatus = {
      mode: "desktop-codex", connected: false, ready: false, authState: "unknown",
      authRequired: false, authIssue: "Checking Codex Desktop…", builderReady: false,
      model: this.model, reasoningEffort: this.reasoningEffort, workflowModels: WORKFLOW_MODELS,
      capabilities: { images: true, mcp: true, persistentSessions: true }
    };
    this.ledger = null;
    this.ledgerTail = Promise.resolve();
    this.operationQueues = new Map();
    this.turnObservers = new Map();
    this.disabledMcpServers = [];
    this.rehydrating = null;
    this.lastRehydratedAt = 0;
  }

  timestamp(ms = this.clock()) { return new Date(ms).toISOString(); }

  clientArgs() {
    const builder = "mcp_servers.tracker_resume_builder";
    const disabledServers = [...new Set(["node_repl", "cua_repl", ...this.disabledMcpServers])]
      .filter((name) => /^[A-Za-z0-9_-]+$/u.test(name) && name !== "tracker_resume_builder");
    return [
      "app-server", "--stdio",
      ...DISABLED_CODEX_FEATURES.flatMap((feature) => ["--disable", feature]),
      "-c", `${builder}.url=${tomlString(this.builderMcpUrl)}`,
      "-c", `${builder}.required=true`,
      "-c", `${builder}.enabled=true`,
      "-c", `${builder}.enabled_tools=[${REQUIRED_BUILDER_TOOLS.map(tomlString).join(",")}]`,
      // The thread itself remains non-interactive (`approvalPolicy: "never"`).
      // Pre-approve only the exact Builder write actions that Job tracker owns;
      // an unexpected tool still falls back to prompt mode and is rejected.
      "-c", `${builder}.default_tools_approval_mode=\"prompt\"`,
      ...REQUIRED_BUILDER_TOOLS.flatMap((tool) => [
        "-c", `${builder}.tools.${tool}.approval_mode=\"approve\"`
      ]),
      "-c", `${builder}.tool_timeout_sec=300`,
      // A desktop plugin can leave user-owned settings (such as an env table)
      // under an MCP entry after plugin features are disabled. Codex still
      // validates that entry's transport before honoring enabled=false. Give
      // every blocked server a harmless complete transport so config reloads
      // cannot fail before the isolated Builder is discovered.
      ...disabledServers.flatMap((name) => [
        "-c", `mcp_servers.${name}.command=${tomlString(process.execPath)}`,
        "-c", `mcp_servers.${name}.args=["-e","process.exit(0)"]`,
        "-c", `mcp_servers.${name}.enabled=false`
      ]),
      "-c", `web_search=${tomlString(WEB_SEARCH_MODE)}`
    ];
  }

  async createClient() {
    await fs.mkdir(this.workDir, { recursive: true, mode: 0o700 });
    const executable = await findDesktopCodexExecutable(this.codexExecutable);
    if (!this.clientFactory) {
      const configuredServers = await configuredMcpServerNames(executable, this.requestTimeoutMs);
      if (!configuredServers) {
        throw desktopError("Job tracker could not verify Codex Desktop's configured MCP servers, so prompting was blocked.",
          "CHATGPT_DESKTOP_MCP_DISCOVERY_FAILED", {
            deliveryAmbiguous: false,
            phase: "startup"
          });
      }
      this.disabledMcpServers = configuredServers;
    }
    return this.clientFactory
      ? await this.clientFactory({ executable, args: this.clientArgs(), cwd: this.workDir })
      : new CodexAppServerClient({ executable, args: this.clientArgs(), cwd: this.workDir,
        requestTimeoutMs: this.requestTimeoutMs });
  }

  async ensureClient() {
    if (this.closing) {
      throw desktopError("The Codex desktop dispatcher is shutting down.",
        "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "shutdown" });
    }
    if (this.client?.connected) return this.client;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const client = await this.createClient();
      if (this.closing) {
        await client.close?.();
        throw desktopError("The Codex desktop dispatcher stopped during startup.",
          "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "shutdown" });
      }
      await client.start();
      if (this.closing) {
        await client.close?.();
        throw desktopError("The Codex desktop dispatcher stopped during startup.",
          "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "shutdown" });
      }
      this.turnObservers.clear();
      this.lastRehydratedAt = 0;
      this.client = client;
      return client;
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  publishStatus(status) {
    this.lastStatus = Object.freeze({ ...status });
    this.lastStatusAt = this.clock();
    try { this.onStatus?.(this.lastStatus); } catch { /* dashboard event is best-effort */ }
    return this.lastStatus;
  }

  publishOperation(operation) {
    if (!operation?.operationId) return;
    try {
      this.onOperation?.({
        operationId: operation.operationId,
        state: operation.state || operation.phase || "unknown",
        generationState: operation.generationState || null,
        threadId: operation.threadId || null,
        turnId: operation.turnId || null,
        completedAt: operation.completedAt || operation.failedAt || operation.terminationCompletedAt || null
      });
    } catch {
      // Automation reconciliation also reads the durable ledger, so a
      // presentation/wake callback must never affect task ownership.
    }
  }

  async refreshStatus() {
    try {
      const client = await this.ensureClient();
      const [accountResult, modelResult, mcpResult] = await Promise.all([
        client.request("account/read", { refreshToken: false }, this.requestTimeoutMs),
        client.request("model/list", {}, this.requestTimeoutMs),
        client.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly" }, this.requestTimeoutMs)
      ]);
      const signedIn = Boolean(accountResult?.account);
      const model = listData(modelResult).find((item) => item?.id === this.model || item?.model === this.model);
      const efforts = (model?.supportedReasoningEfforts || []).map((item) => item?.reasoningEffort || item);
      const modelReady = Object.values(WORKFLOW_MODELS).every((profile) => {
        const available = listData(modelResult).find((item) => item?.id === profile.model || item?.model === profile.model);
        return available && (available.supportedReasoningEfforts || []).some((item) => (item?.reasoningEffort || item) === profile.reasoningEffort);
      }) && Boolean(model && efforts.includes(this.reasoningEffort) &&
        (!Array.isArray(model.inputModalities) || ["text", "image"].every((item) => model.inputModalities.includes(item))));
      const mcpServers = listData(mcpResult);
      const builder = mcpServers.find((item) => item?.name === "tracker_resume_builder");
      const tools = statusTools(builder);
      const explicitlyDisabledServers = new Set([
        "node_repl", "cua_repl", ...this.disabledMcpServers
      ]);
      const unexpectedToolServers = mcpServers.filter((item) => item?.name !== "tracker_resume_builder" &&
        !mcpStatusExplicitlyDisabled(item) &&
        !(explicitlyDisabledServers.has(String(item?.name || "")) && statusTools(item).length === 0))
        .map((item) => String(item?.name || "unknown")).slice(0, 10);
      const builderReady = Boolean(builder && tools.length === REQUIRED_BUILDER_TOOLS.length &&
        REQUIRED_BUILDER_TOOLS.every((tool) => tools.includes(tool)) &&
        unexpectedToolServers.length === 0);
      const ready = signedIn && modelReady && builderReady;
      const authIssue = !signedIn
        ? "Sign in to Codex Desktop with the ChatGPT account used for Job tracker."
        : !modelReady
          ? "A configured workflow model or reasoning level is unavailable for this desktop account."
          : unexpectedToolServers.length
            ? "Codex Desktop exposed an unapproved MCP server. Job tracker blocked prompting."
            : !builderReady
            ? "The local Resume Builder is unavailable or missing a required tool."
            : null;
      return this.publishStatus({
        mode: "desktop-codex", connected: true, ready,
        authState: signedIn ? "signed_in" : "signed_out",
        authRequired: !signedIn, authIssue, builderReady, modelReady,
        builderName: builder?.serverInfo?.name || null,
        builderVersion: builder?.serverInfo?.version || null,
        restrictedMcp: unexpectedToolServers.length === 0,
        model: this.model, reasoningEffort: this.reasoningEffort, workflowModels: WORKFLOW_MODELS,
        capabilities: { images: true, mcp: true, persistentSessions: true }
      });
    } catch (error) {
      return this.publishStatus({
        mode: "desktop-codex", connected: Boolean(this.client?.connected), ready: false,
        authState: "unknown", authRequired: false,
        authIssue: cleanMessage(error?.message, "Codex Desktop is unavailable."),
        builderReady: false, model: this.model, reasoningEffort: this.reasoningEffort, workflowModels: WORKFLOW_MODELS,
        capabilities: { images: true, mcp: true, persistentSessions: true }
      });
    }
  }

  async start() {
    this.closing = false;
    const status = await this.refreshStatus();
    if (status.ready) await this.ensureRehydration({ force: true });
    return status;
  }

  async status({ refresh = false } = {}) {
    const status = !refresh && this.lastStatusAt &&
      this.clock() - this.lastStatusAt < STATUS_CACHE_MS && this.client?.connected
      ? this.lastStatus
      : await this.refreshStatus();
    if (status.ready) await this.ensureRehydration();
    return status;
  }

  prepare() { return this.status({ refresh: true }); }
  probe() { return this.status({ refresh: true }); }

  async getModels() {
    const client = await this.ensureClient();
    const account = await client.request("account/read", { refreshToken: false }, this.requestTimeoutMs);
    if (!account?.account) throw desktopError("Sign in to Codex Desktop to load your session's models.",
      "CHATGPT_DESKTOP_SIGN_IN_REQUIRED", { deliveryAmbiguous: false }, 401);
    const models = new Map();
    const seenCursors = new Set();
    let cursor;
    do {
      const page = await client.request("model/list", cursor ? { cursor } : {}, this.requestTimeoutMs);
      for (const item of listData(page)) {
        if (!item || item.hidden === true || ["hide", "hidden"].includes(item.visibility) ||
          (Array.isArray(item.inputModalities) && !item.inputModalities.includes("text"))) continue;
        const id = item.model || item.id || item.slug;
        if (typeof id !== "string" || !id || id.length > 200 || /[\s\u0000-\u001f\u007f]/u.test(id)) continue;
        const efforts = (item.supportedReasoningEfforts || []).map(value => value?.reasoningEffort || value)
          .filter(value => typeof value === "string" && value.length < 30);
        models.set(id, { id, name: cleanMessage(item.displayName || item.display_name || id, id),
          ...(item.description ? { description: cleanMessage(item.description, "") } : {}),
          reasoningEfforts: [...new Set(efforts)], defaultReasoningEffort: item.defaultReasoningEffort || efforts[0] || "none" });
      }
      cursor = page?.nextCursor || null;
      if (cursor && seenCursors.has(cursor)) throw desktopError("The session model catalog could not be paged safely.",
        "CHATGPT_DESKTOP_MODELS_UNAVAILABLE", { deliveryAmbiguous: false });
      if (cursor) seenCursors.add(cursor);
    } while (cursor);
    return { models: [...models.values()], defaultModel: WORKFLOW_MODELS.research.model,
      defaultReasoningEffort: WORKFLOW_MODELS.research.reasoningEffort };
  }

  async resolveResearchModel(model, reasoningEffort) {
    const defaultModel = model === undefined || model === "";
    const defaultEffort = reasoningEffort === undefined || reasoningEffort === "";
    if (!defaultModel && (typeof model !== "string" || model.length > 200)) throw desktopError("Choose a model from the signed-in session's list.",
      "CHATGPT_DESKTOP_MODEL_INVALID", { deliveryAmbiguous: false }, 400);
    if (!defaultEffort && (typeof reasoningEffort !== "string" || reasoningEffort.length >= 30)) throw desktopError("Choose a reasoning level from the selected model's list.",
      "CHATGPT_DESKTOP_REASONING_INVALID", { deliveryAmbiguous: false }, 400);
    if (defaultModel && defaultEffort) return { ...WORKFLOW_MODELS.research };
    const selectedModel = defaultModel ? WORKFLOW_MODELS.research.model : model;
    const available = (await this.getModels()).models.find(item => item.id === selectedModel);
    if (!available) throw desktopError("The selected AI model is unavailable in the signed-in session.",
      "CHATGPT_DESKTOP_MODEL_UNAVAILABLE", { deliveryAmbiguous: false }, 422);
    const efforts = available.reasoningEfforts;
    const effort = defaultEffort ? (efforts.includes(WORKFLOW_MODELS.research.reasoningEffort)
      ? WORKFLOW_MODELS.research.reasoningEffort : available.defaultReasoningEffort)
      : reasoningEffort;
    if ((!defaultEffort || efforts.length) && !efforts.includes(effort)) throw desktopError("The selected reasoning level is unavailable for its AI model.",
      "CHATGPT_DESKTOP_REASONING_UNAVAILABLE", { deliveryAmbiguous: false }, 422);
    return { model: selectedModel, reasoningEffort: effort };
  }

  assertReady(status) {
    if (status.ready) return;
    if (status.authState === "signed_out") {
      throw desktopError(status.authIssue || "Codex Desktop sign-in is required.",
        "CHATGPT_DESKTOP_SIGN_IN_REQUIRED", { deliveryAmbiguous: false, phase: "before_submit" });
    }
    if (status.modelReady === false && status.authState === "signed_in") {
      throw desktopError(status.authIssue || "The configured workflow model is unavailable.",
        "CHATGPT_DESKTOP_MODEL_UNAVAILABLE", { deliveryAmbiguous: false, phase: "before_submit" });
    }
    if (status.restrictedMcp === false) {
      throw desktopError(status.authIssue || "Codex Desktop exposed an unapproved MCP server.",
        "CHATGPT_DESKTOP_MCP_FORBIDDEN", { deliveryAmbiguous: false, phase: "before_submit" });
    }
    if (!status.builderReady) {
      throw desktopError(status.authIssue || "The local Resume Builder is unavailable.",
        "CHATGPT_DESKTOP_BUILDER_UNAVAILABLE", { deliveryAmbiguous: false, phase: "before_submit" });
    }
    throw desktopError(status.authIssue || "Codex Desktop is not ready.",
      "CHATGPT_DESKTOP_UNAVAILABLE", { deliveryAmbiguous: false, phase: "before_submit" });
  }

  withLedger(operation) {
    const pending = this.ledgerTail.catch(() => {}).then(operation);
    this.ledgerTail = pending.catch(() => {});
    return pending;
  }

  async loadLedger() {
    if (this.ledger) return this.ledger;
    try {
      const parsed = await readJsonFile(this.ledgerPath, { writeAtomic: this.writeAtomic,
        validate: value => value?.version === 1 && value.operations !== null && typeof value.operations === "object" && !Array.isArray(value.operations) });
      if (!parsed || parsed.version !== 1 || parsed.operations === null || typeof parsed.operations !== "object" || Array.isArray(parsed.operations)) {
        throw new Error("invalid ledger");
      }
      this.ledger = parsed;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        if (isRetryableAtomicReplaceError(error)) {
          throw Object.assign(desktopError("Job tracker's desktop prompt ledger recovery is waiting for storage. No new prompt was submitted.",
            "CHATGPT_DESKTOP_LEDGER_RECOVERY_PENDING", { deliveryAmbiguous: true, phase: "ledger" }, 503), { cause: error });
        }
        throw Object.assign(desktopError("Job tracker's desktop prompt ledger needs repair before prompts can continue.",
          "CHATGPT_DESKTOP_LEDGER_INVALID", { deliveryAmbiguous: false, phase: "ledger" }, 503), { cause: error });
      }
      this.ledger = { version: 1, operations: {} };
    }
    return this.ledger;
  }

  async saveLedger() {
    await this.writeAtomic(this.ledgerPath, () => `${JSON.stringify(this.ledger, null, 2)}\n`, {
      validate: value => value?.version === 1 && value.operations !== null && typeof value.operations === "object" && !Array.isArray(value.operations)
    });
  }

  async operation(operationId) {
    return this.withLedger(async () => {
      const ledger = await this.loadLedger();
      return ledger.operations[operationId] ? { ...ledger.operations[operationId] } : null;
    });
  }

  async hasUnsettledSubmissions({ excludeOperationIds = [] } = {}) {
    const excluded = new Set((Array.isArray(excludeOperationIds) ? excludeOperationIds : [])
      .map((value) => String(value || "").trim())
      .filter((value) => OPERATION_ID.test(value)));
    return this.withLedger(async () => {
      const ledger = await this.loadLedger();
      return Object.values(ledger.operations).some((record) => (
        record?.operationId &&
        !excluded.has(record.operationId) &&
        !TERMINAL_OPERATION_PHASES.has(record.phase) &&
        (record.phase === "turn_starting" || record.phase === "turn_started" ||
          Boolean(record.turnId || record.submissionAttemptedAt || record.submittedAt))
      ));
    });
  }

  async updateOperation(operationId, patch, { expectedTurnId } = {}) {
    return this.withLedger(async () => {
      const previous = await this.loadLedger();
      const ledger = { ...previous, operations: { ...previous.operations } };
      const now = this.timestamp();
      const current = ledger.operations[operationId] || { operationId, createdAt: now };
      if (expectedTurnId !== undefined && (current.turnId !== expectedTurnId ||
        (current.previousFailedTurnIds || []).includes(expectedTurnId) || (current.previousInterruptedTurnIds || []).includes(expectedTurnId))) return null;
      ledger.operations[operationId] = { ...current, ...patch, updatedAt: now };
      const cutoff = this.clock() - LEDGER_RETENTION_MS;
      for (const [id, item] of Object.entries(ledger.operations)) {
        if (id === operationId || !["completed", "failed", "terminated"].includes(item.phase)) continue;
        if ((Date.parse(item.updatedAt || item.createdAt || "") || this.clock()) < cutoff) delete ledger.operations[id];
      }
      this.ledger = ledger;
      try { await this.saveLedger(); }
      catch (error) { this.ledger = previous; throw error; }
      return { ...ledger.operations[operationId] };
    });
  }

  async authorizeInterruptedRecovery(operationId, approval) {
    const refused = () => desktopError("The exact interrupted operation is not eligible for this operator-approved recovery.",
      "CHATGPT_DESKTOP_RECOVERY_REFUSED", { deliveryAmbiguous: false, phase: "operator_recovery" }, 409);
    if (!approval || ![approval.requestId, approval.threadId, approval.turnId, approval.approvalId].every(value => typeof value === "string" && APPROVAL_ID.test(value)) ||
      !operationId.startsWith(`research:${approval.requestId}:`) || !Number.isFinite(Date.parse(approval.approvedAt))) throw refused();
    return this.withLedger(async () => {
      const previous = await this.loadLedger(), current = previous.operations[operationId];
      if (current?.terminationRequestedAt || current?.terminationCompletedAt || current?.terminationReason) throw refused();
      if (current?.interruptedRecovery) {
        if (!sameInterruptedApproval(current.interruptedRecovery, approval)) throw refused();
        return { ...current };
      }
      if (current?.phase !== "failed" || current.turnStatus !== "interrupted" || current.threadId !== approval.threadId || current.turnId !== approval.turnId ||
        current.terminationRequestedAt || current.terminationCompletedAt || current.terminationReason) throw refused();
      const candidate = { ...current, interruptedRecovery: { ...approval }, updatedAt: this.timestamp() };
      this.ledger = { ...previous, operations: { ...previous.operations, [operationId]: candidate } };
      try { await this.saveLedger(); }
      catch (error) { this.ledger = previous; throw error; }
      return { ...candidate };
    });
  }

  async ensureRehydration({ force = false } = {}) {
    if (this.closing) return;
    if (this.rehydrating) return this.rehydrating;
    if (!force && this.lastRehydratedAt &&
      this.clock() - this.lastRehydratedAt < REHYDRATE_INTERVAL_MS) return;
    this.rehydrating = (async () => {
      const client = await this.ensureClient();
      await this.rehydrateTurnObservers(client);
      this.lastRehydratedAt = this.clock();
    })().finally(() => { this.rehydrating = null; });
    return this.rehydrating;
  }

  async rehydrateTurnObservers(client = null) {
    client ||= await this.ensureClient();
    const operations = await this.withLedger(async () => {
      const ledger = await this.loadLedger();
      return Object.values(ledger.operations)
        .filter((record) => record?.terminationRequestedAt || record?.imageDirectory ||
          (record?.phase === "turn_started" && record.threadId && record.turnId) ||
          (record?.phase === "turn_starting" && record.threadId && record.submissionAttemptedAt))
        .map((record) => ({ ...record }));
    });
    await Promise.allSettled(operations.map(async (record) => {
      if (this.operationQueues.has(record.operationId)) return;
      if (record.terminationRequestedAt) {
        await this.terminateOperation(client, record);
        return;
      }
      if (record.imageDirectory && !["turn_starting", "turn_started"].includes(record.phase)) {
        await this.removeImages(record.imageDirectory);
        await this.updateOperation(record.operationId, { imageDirectory: null });
        return;
      }
      if (record.phase === "turn_starting" && record.threadId && record.submissionAttemptedAt) {
        const view = await this.resumeThread(client, record.threadId, record);
        const turns = await this.fullTurns(client, record.threadId);
        const matchingTurns = operationTurns(turns, record.turnMessageId || record.operationId);
        if (matchingTurns.length !== 1) {
          if (matchingTurns.length > 1 || turns.length) return;
          const attemptedAt = Date.parse(record.submissionAttemptedAt) || this.clock();
          if (this.clock() - attemptedAt < NO_TURN_CONFIRMATION_MS) return;
          // The dispatch recovery path reports confirmed capacity rejection to
          // the job queue before allowing another submission.
          if (record.submissionError?.retryableResearch || record.submissionError?.definiteRejection) return;
          await this.removeImages(record.imageDirectory);
          await this.updateOperation(record.operationId, {
            phase: "thread_created",
            submissionAttemptedAt: null,
            imageDirectory: null
          });
          return;
        }
        const turn = matchingTurns[0];
        record = await this.updateOperation(record.operationId, {
          phase: "turn_started",
          turnId: turn.id,
          submittedAt: record.submittedAt || this.timestamp(),
          submissionAttemptedAt: null
        });
        if (TERMINAL_TURN_STATUSES.has(turn.status)) {
          await this.completeTurn(client, record.operationId, record, turn);
        } else if (view.subscribed) {
          this.observeTurn(client, record.operationId, record);
        }
        return;
      }
      if (record.phase !== "turn_started" || !record.threadId || !record.turnId) return;
      const view = await this.resumeThread(client, record.threadId, record);
      const turn = (view.thread?.turns || []).find((item) => item.id === record.turnId);
      if (!turn) return;
      if (TERMINAL_TURN_STATUSES.has(turn.status)) {
        await this.completeTurn(client, record.operationId, record, turn);
        return;
      }
      if (view.subscribed) this.observeTurn(client, record.operationId, record);
    }));
  }

  async finishTermination(client, record, turn = null) {
    const operationId = record.operationId;
    const threadId = record.threadId || null;
    const turnId = turn?.id || record.turnId || null;
    const completedAt = this.timestamp();
    await this.removeImages(record.imageDirectory);
    const updated = await this.updateOperation(operationId, {
      phase: "terminated",
      threadId,
      turnId,
      terminationRequestedAt: null,
      terminationCompletedAt: completedAt,
      imageDirectory: null
    });
    this.publishOperation({ ...updated, state: "terminated", generationState: "stopped" });
    if (threadId) {
      await client?.request?.("thread/unsubscribe", { threadId }, this.requestTimeoutMs).catch(() => {});
    }
    return {
      ok: true,
      deliveryState: "terminated",
      generationState: "stopped",
      threadId,
      turnId,
      completedAt,
      reason: updated.terminationReason || null
    };
  }

  async readTurn(client, threadId, turnId) {
    try {
      const read = await client.request("thread/read", {
        threadId,
        includeTurns: true
      }, this.requestTimeoutMs);
      if (read?.thread?.id !== threadId || !Array.isArray(read.thread.turns)) return null;
      return read.thread.turns.find((item) => item.id === turnId) || null;
    } catch { return null; }
  }

  async terminateOperation(client, initialRecord) {
    let record = await this.operation(initialRecord.operationId) || initialRecord;
    if (!record.terminationRequestedAt) return null;
    if (!record.threadId) {
      if (record.submissionAttemptedAt || record.turnId) {
        throw deliveryAmbiguous("Job tracker cannot yet identify the Codex task that must be stopped. It will retry this termination without resubmitting.", {
          turnId: record.turnId || undefined
        });
      }
      return this.finishTermination(client, record);
    }

    const view = await this.resumeThread(client, record.threadId, record);
    let turns = view.thread.turns;
    if (!record.turnId && (record.submissionAttemptedAt || turns.length)) {
      turns = await this.fullTurns(client, record.threadId);
    }
    const matchingTurns = record.turnId ? [] : operationTurns(turns, record.turnMessageId || record.operationId);
    if (matchingTurns.length > 1) {
      throw deliveryAmbiguous("The saved Codex task contains multiple turns for this operation. Job tracker will not guess which one to stop.", {
        threadId: record.threadId
      });
    }
    let turn = record.turnId
      ? turns.find((item) => item.id === record.turnId) || null
      : matchingTurns[0] || null;
    if (record.turnId && !turn) {
      throw deliveryAmbiguous("The Codex turn that must be stopped is temporarily unavailable. Job tracker will inspect this same task again.", {
        threadId: record.threadId,
        turnId: record.turnId
      });
    }
    if (!record.turnId && !turn && turns.length) {
      throw deliveryAmbiguous("The saved Codex task contains a turn that cannot be proven to belong to this operation. Job tracker will not stop or replace it automatically.", {
        threadId: record.threadId
      });
    }
    if (!turn && record.submissionAttemptedAt) {
      const attemptedAt = Date.parse(record.submissionAttemptedAt) || this.clock();
      if (this.clock() - attemptedAt < NO_TURN_CONFIRMATION_MS) {
        throw deliveryAmbiguous("Codex Desktop has not exposed the attempted turn yet. Job tracker will retry stopping this same task.", {
          threadId: record.threadId
        });
      }
    }
    if (!turn) return this.finishTermination(client, record);
    if (!record.turnId) {
      record = await this.updateOperation(record.operationId, {
        phase: "turn_started",
        turnId: turn.id,
        submittedAt: record.submittedAt || this.timestamp()
      });
    }
    if (TERMINAL_TURN_STATUSES.has(turn.status)) return this.finishTermination(client, record, turn);

    let stopped = null;
    try {
      const interrupted = await client.request("turn/interrupt", {
        threadId: record.threadId,
        turnId: turn.id
      }, this.requestTimeoutMs);
      if (interrupted?.turn?.id === turn.id) stopped = interrupted.turn;
    } catch (error) {
      stopped = await this.readTurn(client, record.threadId, turn.id);
      if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
        throw deliveryAmbiguous("The Codex task could not be stopped safely. Job tracker will retry this termination without resubmitting.", {
          threadId: record.threadId,
          turnId: turn.id,
          causeCode: error?.code
        });
      }
    }
    if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
      if (view.subscribed) {
        try {
          stopped = await client.waitForTurn(record.threadId, turn.id,
            Math.min(this.requestTimeoutMs, 30_000));
        } catch { /* verify with a read below */ }
      }
      if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
        stopped = await this.readTurn(client, record.threadId, turn.id);
      }
    }
    if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
      throw deliveryAmbiguous("The Codex task has not confirmed that it stopped yet. Job tracker will inspect this same task again.", {
        threadId: record.threadId,
        turnId: turn.id
      });
    }
    return this.finishTermination(client, record, stopped);
  }

  terminate(operationId, reason = "cancelled") {
    const id = String(operationId || "").trim();
    if (!OPERATION_ID.test(id)) return Promise.resolve(null);
    const previous = this.operationQueues.get(id) || Promise.resolve();
    const requested = (async () => {
      const existing = await this.operation(id);
      if (!existing || (existing.phase === "terminated" && !existing.imageDirectory)) return existing;
      return this.updateOperation(id, {
        terminationRequestedAt: existing.terminationRequestedAt || this.timestamp(),
        terminationReason: cleanMessage(reason, "cancelled")
      });
    })();
    const operation = previous.catch(() => {}).then(async () => {
      let record = await requested;
      record ||= await this.operation(id);
      if (!record) return null;
      if (record.phase === "terminated" && !record.imageDirectory) {
        return {
          ok: true, deliveryState: "terminated", generationState: "stopped",
          threadId: record.threadId || null, turnId: record.turnId || null,
          completedAt: record.terminationCompletedAt || null,
          reason: record.terminationReason || null
        };
      }
      if (!record.terminationRequestedAt) {
        record = await this.updateOperation(id, {
          terminationRequestedAt: this.timestamp(),
          terminationReason: cleanMessage(reason, "cancelled")
        });
      }
      const client = await this.ensureClient();
      return this.terminateOperation(client, record);
    });
    this.operationQueues.set(id, operation);
    operation.finally(() => {
      if (this.operationQueues.get(id) === operation) this.operationQueues.delete(id);
    }).catch(() => {});
    return operation;
  }

  async acknowledge(operationId) {
    const id = String(operationId || "").trim();
    if (!OPERATION_ID.test(id)) return;
    const record = await this.operation(id);
    if (!record) return;
    await this.removeImages(record.imageDirectory);
    await this.updateOperation(id, {
      phase: "completed",
      completedAt: record.completedAt || this.timestamp(),
      terminationRequestedAt: null,
      imageDirectory: null
    });
    if (record.threadId && this.client?.connected) {
      await this.client.request("thread/unsubscribe", {
        threadId: record.threadId
      }, this.requestTimeoutMs).catch(() => {});
    }
  }

  async operationStatus(operationId) {
    const id = String(operationId || "").trim();
    if (!OPERATION_ID.test(id)) return { state: "missing", generationState: "unknown" };
    const record = await this.operation(id);
    if (!record) return { state: "missing", generationState: "unknown" };
    if (record.phase === "failed") {
      return {
        state: "failed",
        generationState: "failed",
        threadId: record.threadId || null,
        turnId: record.turnId || null,
        turnStatus: record.turnStatus || "failed",
        error: record.turnError || null,
        retryableResearch: record.retryableResearch === true,
        newOperationRequired: true
      };
    }
    if (record.phase === "terminated") {
      return {
        state: "terminated",
        generationState: "stopped",
        threadId: record.threadId || null,
        turnId: record.turnId || null,
        newOperationRequired: true
      };
    }
    if (record.phase === "completed") {
      return {
        state: "completed",
        generationState: "completed",
        threadId: record.threadId || null,
        turnId: record.turnId || null,
        completedAt: record.completedAt || null
      };
    }
    return {
      state: record.phase || "queued",
      generationState: record.turnId || record.submissionAttemptedAt ? "generating" : "queued",
      threadId: record.threadId || null,
      turnId: record.turnId || null
    };
  }

  async finalOutput(operationId) {
    const record = await this.operation(operationId);
    if (record?.phase !== "completed" || !record.threadId || !record.turnId || record.terminationRequestedAt) return null;
    const client = await this.ensureClient();
    const turns = await this.fullTurns(client, record.threadId);
    const turn = turns.find((entry) => entry.id === record.turnId);
    if (turn?.status !== "completed") return null;
    const messages = (turn.items || []).filter((item) => item.type === "agentMessage" &&
      item.phase === "final_answer" && typeof item.text === "string" && item.text.trim());
    // Only final user-visible text may leave the session. Never send reasoning,
    // progress commentary, tool calls, tool results, or another turn's output.
    return messages.map((item) => item.text).join("\n\n") || null;
  }

  async submitFinalOutput(requestRef, output) {
    throw new Error("Research sessions must call complete_job_capture; final text is never treated as verification.");
  }

  async materializeImages(operationId, images) {
    if (!Array.isArray(images) || !images.length) return { inputs: [], directory: null };
    const directory = this.operationImageDirectory(operationId);
    const resolvedRoot = path.resolve(this.imageRoot);
    const resolvedDirectory = path.resolve(directory);
    if (!resolvedDirectory.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw desktopError("The answer screenshots could not be prepared safely.",
        "CHATGPT_DESKTOP_IMAGE_INVALID", { deliveryAmbiguous: false, phase: "before_submit" }, 400);
    }
    await this.removeImages(resolvedDirectory);
    await fs.mkdir(resolvedDirectory, { recursive: true, mode: 0o700 });
    try {
      let total = 0;
      const inputs = [];
      for (let index = 0; index < images.length; index += 1) {
        const image = images[index];
        if (!image || !IMAGE_TYPES[image.type] || typeof image.dataBase64 !== "string" ||
          !/^[A-Za-z0-9+/]*={0,2}$/u.test(image.dataBase64)) {
          throw desktopError("An answer screenshot is invalid.", "CHATGPT_DESKTOP_IMAGE_INVALID",
            { deliveryAmbiguous: false, phase: "before_submit" }, 400);
        }
        const bytes = Buffer.from(image.dataBase64, "base64");
        total += bytes.length;
        if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || total > MAX_IMAGE_TOTAL_BYTES) {
          throw desktopError("The answer screenshots are too large.", "CHATGPT_DESKTOP_IMAGE_INVALID",
            { deliveryAmbiguous: false, phase: "before_submit" }, 413);
        }
        const filePath = path.join(resolvedDirectory, safeImageName(image.name, image.type, index));
        await fs.writeFile(filePath, bytes, { mode: 0o600 });
        inputs.push({ type: "localImage", path: filePath });
      }
      return { inputs, directory: resolvedDirectory };
    } catch (error) {
      await this.removeImages(resolvedDirectory).catch(() => {});
      throw error;
    }
  }

  operationImageDirectory(operationId) {
    const digest = crypto.createHash("sha256").update(operationId).digest("hex");
    return path.join(this.imageRoot, digest);
  }

  async removeImages(directory) {
    if (!directory) return;
    const resolvedRoot = path.resolve(this.imageRoot);
    const target = path.resolve(directory);
    if (!target.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw desktopError("A persisted screenshot path is outside Job tracker's private image folder.",
        "CHATGPT_DESKTOP_IMAGE_CLEANUP_FAILED", { deliveryAmbiguous: false, phase: "cleanup" }, 500);
    }
    try {
      await fs.rm(target, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100
      });
    } catch (error) {
      throw desktopError("Job tracker could not remove temporary answer screenshots yet.",
        "CHATGPT_DESKTOP_IMAGE_CLEANUP_FAILED", {
          deliveryAmbiguous: false,
          phase: "cleanup",
          causeCode: cleanMessage(error?.code, "filesystem_error")
        }, 503);
    }
  }

  threadParams({ model = this.model, reasoningEffort = this.reasoningEffort, operationId } = {}) {
    return {
      model,
      cwd: this.workDir,
      runtimeWorkspaceRoots: [this.workDir],
      approvalPolicy: "never",
      sandbox: "read-only",
      serviceName: "job_tracker_research",
      threadSource: "job-tracker-research",
      historyMode: "legacy",
      ephemeral: false,
      // Use the local runtime's normal instructions; the workflow belongs only
      // in the exact user prompt, not a second workflow-specific instruction layer.
      config: { model_reasoning_effort: reasoningEffort, web_search: WEB_SEARCH_MODE,
          ...(operationId ? { "mcp_servers.tracker_resume_builder.http_headers": { "X-Kai-Workflow-Operation": operationId } } : {}) }
    };
  }

  async resumeThread(client, threadId, { model = this.model, reasoningEffort = this.reasoningEffort, operationId } = {}) {
    try {
      const resumed = await client.request("thread/resume", {
        threadId, model, cwd: this.workDir,
        approvalPolicy: "never", sandbox: "read-only",
        config: { model_reasoning_effort: reasoningEffort, web_search: WEB_SEARCH_MODE,
          ...(operationId ? { "mcp_servers.tracker_resume_builder.http_headers": { "X-Kai-Workflow-Operation": operationId } } : {}) }
      }, this.requestTimeoutMs);
      if (resumed?.thread?.id === threadId && Array.isArray(resumed.thread.turns)) {
        return { thread: resumed.thread, subscribed: true };
      }
    } catch { /* verify through thread/read below */ }
    try {
      const read = await client.request("thread/read", { threadId, includeTurns: true }, this.requestTimeoutMs);
      if (read?.thread?.id === threadId && Array.isArray(read.thread.turns)) {
        return { thread: read.thread, subscribed: false };
      }
    } catch { /* the task identity remains the only safe retry target */ }
    throw deliveryAmbiguous("Codex Desktop did not return a complete view of the saved task. Job tracker will inspect this same task again without resubmitting.", {
      threadId
    });
  }

  async fullTurns(client, threadId) {
    let result;
    try {
      result = await client.request("thread/turns/list", {
        threadId,
        limit: 100,
        sortDirection: "desc",
        itemsView: "full"
      }, this.requestTimeoutMs);
    } catch (error) {
      throw deliveryAmbiguous("Codex Desktop could not load full turn identities for this saved task. Job tracker will not submit, stop, or replace a turn until it can verify ownership.", {
        threadId,
        causeCode: error?.code
      });
    }
    const turns = Array.isArray(result?.data)
      ? result.data
      : Array.isArray(result?.turns)
        ? result.turns
        : null;
    if (!turns) {
      throw deliveryAmbiguous("Codex Desktop returned an incomplete turn-identity view. Job tracker will not guess which operation owns the task.", {
        threadId
      });
    }
    return turns;
  }

  async completeTurn(client, operationId, record, turn, imageDirectory = record.imageDirectory) {
    const latest = await this.operation(operationId);
    if (turn?.id && latest && ((latest.turnId && latest.turnId !== turn.id) ||
      (latest.previousFailedTurnIds || []).includes(turn.id) || (latest.previousInterruptedTurnIds || []).includes(turn.id))) {
      return { ok: true, deliveryState: "superseded", threadId: latest.threadId, turnId: latest.turnId || null };
    }
    if (latest?.phase === "terminated") {
      return {
        ok: true, deliveryState: "terminated", generationState: "stopped",
        threadId: latest.threadId || null, turnId: latest.turnId || turn?.id || null,
        completedAt: latest.terminationCompletedAt || null,
        reason: latest.terminationReason || null
      };
    }
    if (latest?.phase === "completed") {
      return {
        ok: true, deliveryState: "completed", generationState: "completed",
        threadId: latest.threadId || null, turnId: latest.turnId || turn?.id || null,
        submittedAt: latest.submittedAt || null, completedAt: latest.completedAt || null
      };
    }
    if (latest?.phase === "failed") {
      throw desktopError(latest.turnError || "The Codex desktop task already ended before the Builder workflow completed.",
        "CHATGPT_DESKTOP_TURN_FAILED", {
          deliveryAmbiguous: false, phase: "completed",
          threadId: latest.threadId || null, turnId: latest.turnId || turn?.id || null,
          turnStatus: latest.turnStatus || "failed", retryableResearch: latest.retryableResearch === true, newOperationRequired: true
        });
    }
    if (latest?.terminationRequestedAt) {
      return this.finishTermination(client, latest, turn);
    }
    if (latest) {
      record = latest;
      imageDirectory = latest.imageDirectory;
    }
    const threadId = record.threadId;
    const turnId = turn?.id || record.turnId;
    if (turn?.status === "completed") {
      const completedAt = this.timestamp();
      await this.removeImages(imageDirectory);
      const completed = await this.updateOperation(operationId, {
        phase: "completed", threadId, turnId, completedAt, imageDirectory: null
      }, { expectedTurnId: turnId });
      if (!completed) return { ok: true, deliveryState: "superseded" };
      this.publishOperation({ ...completed, state: "completed", generationState: "completed" });
      await client.request("thread/unsubscribe", { threadId }, this.requestTimeoutMs).catch(() => {});
      return {
        ok: true, deliveryState: "completed", generationState: "completed",
        threadId, turnId, submittedAt: record.submittedAt || null, completedAt
      };
    }
    const status = turn?.status || "failed";
    const turnError = {
      message: cleanMessage(turn?.error?.message, "The Codex desktop task ended before the Builder workflow completed."),
      ...(turn?.error?.codexErrorInfo ? { codexErrorInfo: turn.error.codexErrorInfo } : {})
    };
    const retryableResearch = status === "failed" && isRetryableResearchFailure(turnError);
    await this.removeImages(imageDirectory);
    const failed = await this.updateOperation(operationId, {
      phase: "failed", threadId, turnId, failedAt: this.timestamp(),
      turnStatus: status, turnError: turnError.message, retryableResearch, imageDirectory: null
    }, { expectedTurnId: turnId });
    if (!failed) return { ok: true, deliveryState: "superseded" };
    this.publishOperation({ ...failed, state: "failed", generationState: "failed" });
    await client.request("thread/unsubscribe", { threadId }, this.requestTimeoutMs).catch(() => {});
    throw desktopError(turnError.message,
      "CHATGPT_DESKTOP_TURN_FAILED", {
        deliveryAmbiguous: false, phase: "completed", threadId, turnId,
        turnStatus: status, retryableResearch, newOperationRequired: true
      });
  }

  submittedResult(record, { recovered = false } = {}) {
    return {
      ok: true,
      deliveryState: "submitted",
      generationState: "generating",
      threadId: record.threadId,
      turnId: record.turnId,
      submittedAt: record.submittedAt || null,
      recovered
    };
  }

  observeTurn(client, operationId, record, { onPartial } = {}) {
    const key = `${operationId}:${record.turnId}`;
    if (this.turnObservers.has(key)) return;
    const observation = client.waitForTurn(record.threadId, record.turnId, this.turnTimeoutMs, { onPartial })
      .then((turn) => this.completeTurn(client, operationId, record, turn))
      // A stopped app-server does not prove that the persistent task stopped.
      // Leave its ledger identity intact for deterministic recovery on restart.
      .catch(() => {})
      .finally(() => {
        if (this.turnObservers.get(key) === observation) this.turnObservers.delete(key);
      });
    this.turnObservers.set(key, observation);
  }

  async interruptExpiredTurn(client, operationId, record, turn, { subscribed = true } = {}) {
    try {
      await client.request("turn/interrupt", {
        threadId: record.threadId,
        turnId: turn.id
      }, this.requestTimeoutMs);
    } catch (error) {
      throw deliveryAmbiguous("The expired Codex task could not be interrupted safely. Job tracker will inspect the same task again.", {
        threadId: record.threadId, turnId: turn.id, causeCode: error?.code
      });
    }

    let stopped = null;
    try {
      if (subscribed) {
        stopped = await client.waitForTurn(record.threadId, turn.id,
          Math.min(this.requestTimeoutMs, 30_000));
      }
    } catch { /* verify with a read below */ }
    if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
      try {
        const read = await client.request("thread/read", {
          threadId: record.threadId,
          includeTurns: true
        }, this.requestTimeoutMs);
        stopped = (read?.thread?.turns || []).find((item) => item.id === turn.id) || null;
      } catch { /* the same task remains the only safe retry target */ }
    }
    if (!stopped || !TERMINAL_TURN_STATUSES.has(stopped.status)) {
      throw deliveryAmbiguous("The expired Codex task has not stopped yet. Job tracker will inspect the same task again.", {
        threadId: record.threadId, turnId: turn.id
      });
    }
    return this.completeTurn(client, operationId, record, stopped);
  }

  dispatch(prompt, options = {}) {
    const operationId = String(options.operationId || options.requestId || "").trim();
    if (!OPERATION_ID.test(operationId)) {
      return Promise.reject(desktopError("A durable prompt operation ID is required.",
        "CHATGPT_DESKTOP_OPERATION_INVALID", { deliveryAmbiguous: false, phase: "before_submit" }, 400));
    }
    const previous = this.operationQueues.get(operationId) || Promise.resolve();
    const operation = previous.catch(() => {}).then(() => this.dispatchNow(prompt, { ...options, operationId }));
    this.operationQueues.set(operationId, operation);
    operation.finally(() => {
      if (this.operationQueues.get(operationId) === operation) this.operationQueues.delete(operationId);
    }).catch(() => {});
    return operation;
  }

  async dispatchNow(prompt, { operationId, sessionId, images = [], title,
    beforeSubmit, onSession, onSubmitted, expireRunning = false,
    recoveryOnly = false, dryRun = false, workflow, onPartial, retryFailed = false,
    model: requestedModel, reasoningEffort: requestedEffort } = {}) {
    let { model, reasoningEffort } = WORKFLOW_MODELS[workflow] || this;
    if ((!recoveryOnly && (typeof prompt !== "string" || !prompt.trim())) ||
      (recoveryOnly && typeof prompt !== "string")) {
      throw desktopError("The workflow prompt is empty.", "CHATGPT_DESKTOP_PROMPT_INVALID",
        { deliveryAmbiguous: false, phase: "before_submit" }, 400);
    }
    if (dryRun) return { ok: true, dryRun: true, deliveryState: "not_submitted" };
    let record = await this.operation(operationId);
    model = record?.model || model;
    reasoningEffort = record?.reasoningEffort || reasoningEffort;
    const selectedResearchOptions = workflow === "research" && Boolean(record?.model || record?.reasoningEffort ||
      (requestedModel !== undefined && requestedModel !== "") || (requestedEffort !== undefined && requestedEffort !== ""));
    const inspectBeforeModelValidation = selectedResearchOptions && record?.threadId &&
      (record.turnId || record.submissionAttemptedAt) && !["failed", "terminated"].includes(record.phase);
    if (selectedResearchOptions && !inspectBeforeModelValidation) {
      ({ model, reasoningEffort } = await this.resolveResearchModel(record?.model || requestedModel,
        record?.reasoningEffort || (record?.model ? undefined : requestedEffort)));
    }
    const status = await this.status({ refresh: true });
    this.assertReady(selectedResearchOptions ? { ...status, modelReady: true,
      ready: status.authState === "signed_in" && status.builderReady && status.restrictedMcp !== false,
      authIssue: status.authState !== "signed_in" ? status.authIssue : status.restrictedMcp === false
        ? "Codex Desktop exposed an unapproved MCP server. Job tracker blocked prompting."
        : !status.builderReady ? "The local Resume Builder is unavailable." : null } : status);
    const client = await this.ensureClient();
    const approvedInterruption = record?.interruptedRecovery?.turnId === record?.turnId &&
      record?.interruptedRecovery?.threadId === record?.threadId && record?.turnStatus === "interrupted" &&
      !record.interruptedRecoveryUsedAt && !record.terminationRequestedAt && !record.terminationCompletedAt && !record.terminationReason;
    if (record?.phase === "failed" && retryFailed && (record.retryableResearch === true || approvedInterruption) && workflow === "research") {
      if (approvedInterruption) {
        await this.resumeThread(client, record.threadId, record);
        const turns = await this.fullTurns(client, record.threadId);
        const old = turns.filter(turn => turn.id === record.turnId);
        const previousFailed = new Set(record.previousFailedTurnIds || []);
        if (old.length !== 1 || old[0].status !== "interrupted" || turnOperationId(old[0]) !== (record.turnMessageId || operationId) ||
          turns.some(turn => turn.id !== record.turnId && !(previousFailed.has(turn.id) && turn.status === "failed")))
          throw deliveryAmbiguous("The approved interrupted turn is no longer the only eligible terminal turn in this saved task. No new prompt was submitted.", { threadId: record.threadId, turnId: record.turnId });
      }
      // Only a confirmed terminal model failure permits another turn. Keep the
      // same session and persist a distinct delivery identity before submission.
      const retryCount = (Number(record.retryCount) || 0) + 1;
      record = await this.updateOperation(operationId, {
        phase: "thread_created", retryCount,
        ...(approvedInterruption ? { previousInterruptedTurnIds: [...(record.previousInterruptedTurnIds || []), record.turnId],
          interruptedRecoveryUsedAt: this.timestamp() } : { previousFailedTurnIds: [...(record.previousFailedTurnIds || []), record.turnId] }),
        turnMessageId: approvedInterruption ? `${operationId}:operator:${record.interruptedRecovery.approvalId}` : `${operationId}:retry:${retryCount}`,
        turnId: null, submittedAt: null, submissionAttemptedAt: null,
        turnStatus: null, turnError: null, retryableResearch: false, failedAt: null
      });
    }
    if (record?.phase === "terminated") {
      throw desktopError("This Codex desktop operation was cancelled or expired. Start a fresh operation to prompt again.",
        "CHATGPT_DESKTOP_OPERATION_TERMINATED", {
          deliveryAmbiguous: false,
          phase: "completed",
          threadId: record.threadId || null,
          turnId: record.turnId || null,
          newOperationRequired: true
        }, 409);
    }
    if (record?.phase === "failed") {
      throw desktopError(record.turnError || "This Codex desktop attempt already failed; start a fresh queued attempt.",
        "CHATGPT_DESKTOP_TURN_FAILED", {
          deliveryAmbiguous: false, phase: "completed", threadId: record.threadId,
          turnId: record.turnId, retryableResearch: record.retryableResearch === true, newOperationRequired: true
        });
    }
    if (record?.threadId && sessionId && record.threadId !== sessionId) {
      throw desktopError("The saved Codex task does not match this queued operation.",
        "CHATGPT_DESKTOP_OPERATION_CONFLICT", { deliveryAmbiguous: false, phase: "ledger" }, 409);
    }
    if (!record && recoveryOnly) {
      throw desktopError("The saved Codex operation has no submitted task to recover.",
        "CHATGPT_RECOVERY_NOT_SUBMITTED", {
          deliveryAmbiguous: false, phase: "recovery", newOperationRequired: false
        }, 409);
    }
    if (!record && sessionId) {
      record = await this.updateOperation(operationId, {
        phase: "thread_created", threadId: String(sessionId), title: safeTitle(title)
      });
    }
    let thread;
    let subscribed = false;
    if (record?.threadId) {
      const view = await this.resumeThread(client, record.threadId, record);
      thread = view.thread;
      subscribed = view.subscribed;
      let turns = Array.isArray(thread?.turns) ? thread.turns : [];
      if (!record.turnId && (record.submissionAttemptedAt || turns.length)) {
        turns = await this.fullTurns(client, record.threadId);
      }
      let turn = record.turnId ? turns.find((item) => item.id === record.turnId) : null;
      if (!turn && !record.turnId) {
        const matchingTurns = operationTurns(turns, record.turnMessageId || operationId);
        if (matchingTurns.length > 1) {
          throw deliveryAmbiguous("The saved Codex task contains multiple turns for this operation. Job tracker will not guess which turn is authoritative.", {
            threadId: record.threadId
          });
        }
        turn = matchingTurns[0] || null;
      }
      if (record.turnId && !turn) {
        throw deliveryAmbiguous("The saved Codex turn is temporarily unavailable. Job tracker will inspect this same task again without resubmitting.", {
          threadId: record.threadId, turnId: record.turnId
        });
      }
      if (turn) {
        if (!record.turnId) {
          try {
            record = await this.updateOperation(operationId, {
              phase: "turn_started", turnId: turn.id,
              submittedAt: record.submittedAt || this.timestamp()
            });
          } catch (error) {
            throw Object.assign(deliveryAmbiguous("The saved Codex turn was found, but Job tracker could not persist its ledger confirmation.", {
              threadId: record.threadId, turnId: turn.id, causeCode: error?.code
            }), { cause: error });
          }
        }
        try {
          await onSubmitted?.({ operationId, threadId: record.threadId, turnId: turn.id,
            submittedAt: record.submittedAt, recovered: true });
        } catch (error) {
          throw Object.assign(deliveryAmbiguous("The Codex task was recovered, but Job tracker could not save its turn confirmation.", {
            threadId: record.threadId, turnId: turn.id, causeCode: error?.code
          }), { cause: error });
        }
        if (TERMINAL_TURN_STATUSES.has(turn.status)) {
          return this.completeTurn(client, operationId, record, turn);
        }
        if (expireRunning) return this.interruptExpiredTurn(client, operationId, record, turn, { subscribed });
        if (subscribed) this.observeTurn(client, operationId, record, { onPartial });
        return this.submittedResult(record, { recovered: true });
      }
      const previousFailed = new Set(record.previousFailedTurnIds || []);
      if (turns.some((item) => !(previousFailed.has(item.id) && item.status === "failed") && !approvedPreviousInterruptedTurn(record, item))) {
        throw deliveryAmbiguous("The saved Codex task contains a turn that cannot be proven to belong to this operation. Job tracker will not submit another prompt into it.", {
          threadId: record.threadId
        });
      }
      if (record.submissionAttemptedAt) {
        const attemptedAt = Date.parse(record.submissionAttemptedAt) || this.clock();
        if (this.clock() - attemptedAt < NO_TURN_CONFIRMATION_MS) {
          throw deliveryAmbiguous("Codex Desktop has not exposed the attempted turn yet. Job tracker will inspect this same task again without resubmitting.", {
            threadId: record.threadId
          });
        }
        // The persistent task is still empty after the ambiguity window. The
        // app-server task itself is the delivery authority, so this proves the
        // previous turn/start did not become durable and may be retried once.
        await this.removeImages(record.imageDirectory);
        const submissionError = record.submissionError;
        record = await this.updateOperation(operationId, {
          phase: "thread_created", submissionAttemptedAt: null,
          imageDirectory: null, submissionError: null
        });
        if (submissionError?.retryableResearch || submissionError?.definiteRejection) {
          throw desktopError(submissionError.message, submissionError.retryableResearch
            ? "CHATGPT_DESKTOP_SUBMISSION_RETRY" : "CHATGPT_DESKTOP_SUBMISSION_REJECTED", {
            deliveryAmbiguous: false, phase: "before_submit", threadId: record.threadId,
            retryableResearch: submissionError.retryableResearch, newOperationRequired: false
          });
        }
      }
      if (!subscribed) {
        throw deliveryAmbiguous("Codex Desktop could inspect this saved task but could not resume it. Job tracker will not submit another turn until the same task is subscribed again.", {
          threadId: record.threadId
        });
      }
      await onSession?.({ operationId, threadId: record.threadId, title: record.title,
        createdAt: record.createdAt, recovered: true });
      if (recoveryOnly) {
        throw desktopError("The saved Codex task has no submitted turn to recover.",
          "CHATGPT_RECOVERY_NOT_SUBMITTED", {
            deliveryAmbiguous: false, phase: "recovery",
            threadId: record.threadId, newOperationRequired: false
          }, 409);
      }
    } else {
      if (recoveryOnly) {
        throw desktopError("The saved Codex operation has no submitted task to recover.",
          "CHATGPT_RECOVERY_NOT_SUBMITTED", {
            deliveryAmbiguous: false, phase: "recovery", newOperationRequired: false
          }, 409);
      }
      let started;
      try { started = await client.request("thread/start", this.threadParams({ model, reasoningEffort, operationId }), this.requestTimeoutMs); }
      catch (error) { throw preSubmitError(error, "thread_start"); }
      const threadId = started?.thread?.id;
      if (!threadId) throw desktopError("Codex Desktop did not return a persistent task ID.",
        "CHATGPT_DESKTOP_PROTOCOL_ERROR", { deliveryAmbiguous: false, phase: "thread_start" });
      if (started.model && started.model !== model) {
        throw desktopError(`Codex Desktop selected ${started.model} instead of ${model}.`,
          "CHATGPT_DESKTOP_MODEL_UNAVAILABLE", { deliveryAmbiguous: false, phase: "thread_start", threadId });
      }
      if (started.reasoningEffort && started.reasoningEffort !== reasoningEffort) {
        throw desktopError(`Codex Desktop selected ${started.reasoningEffort} reasoning instead of ${reasoningEffort}.`,
          "CHATGPT_DESKTOP_MODEL_UNAVAILABLE", { deliveryAmbiguous: false, phase: "thread_start", threadId });
      }
      record = await this.updateOperation(operationId, {
        phase: "thread_created", threadId, title: safeTitle(title), model: model,
        reasoningEffort: reasoningEffort
      });
      await onSession?.({ operationId, threadId, title: record.title, createdAt: record.createdAt, recovered: false });
      await client.request("thread/name/set", { threadId, name: record.title }, this.requestTimeoutMs).catch(() => {});
    }

    // Catalog changes cannot invalidate an already accepted turn. Resolve a
    // deferred choice only after inspection proves another inference is needed.
    if (inspectBeforeModelValidation) {
      ({ model, reasoningEffort } = await this.resolveResearchModel(record?.model || model, record?.reasoningEffort || reasoningEffort));
    }
    try { await beforeSubmit?.(); }
    catch (error) { throw preSubmitError(error); }
    let latest = await this.operation(operationId);
    if (latest?.terminationRequestedAt) {
      throw desktopError("This Codex desktop operation was stopped before prompt submission.",
        "CHATGPT_DESKTOP_OPERATION_TERMINATED", {
          deliveryAmbiguous: false,
          phase: "before_submit",
          threadId: record.threadId
        }, 409);
    }

    const plannedImageDirectory = Array.isArray(images) && images.length
      ? this.operationImageDirectory(operationId)
      : null;
    if (plannedImageDirectory) {
      record = await this.updateOperation(operationId, {
        phase: "image_preparing",
        imageDirectory: plannedImageDirectory
      });
    }
    let preparedImages;
    try {
      preparedImages = await this.materializeImages(operationId, images);
    } catch (error) {
      try {
        await this.removeImages(plannedImageDirectory);
        if (plannedImageDirectory) {
          record = await this.updateOperation(operationId, {
            phase: "thread_created",
            imageDirectory: null
          });
        }
      } catch { /* keep the ledger pointer so startup can retry private cleanup */ }
      throw error;
    }
    latest = await this.operation(operationId);
    if (latest?.terminationRequestedAt) {
      await this.removeImages(preparedImages.directory);
      await this.updateOperation(operationId, {
        imageDirectory: null
      });
      throw desktopError("This Codex desktop operation was stopped before prompt submission.",
        "CHATGPT_DESKTOP_OPERATION_TERMINATED", {
          deliveryAmbiguous: false,
          phase: "before_submit",
          threadId: record.threadId
        }, 409);
    }
    const input = [{ type: "text", text: prompt }, ...preparedImages.inputs];
    try {
      record = await this.updateOperation(operationId, {
        phase: "turn_starting",
        submissionAttemptedAt: this.timestamp(),
        imageDirectory: preparedImages.directory
      });
    } catch (error) {
      await this.removeImages(preparedImages.directory);
      throw preSubmitError(error, "ledger_before_turn");
    }
    latest = await this.operation(operationId);
    if (latest?.terminationRequestedAt) {
      throw desktopError("This Codex desktop operation was stopped before prompt submission.",
        "CHATGPT_DESKTOP_OPERATION_TERMINATED", {
          deliveryAmbiguous: false,
          phase: "before_submit",
          threadId: record.threadId
        }, 409);
    }
    let startedTurn;
    try {
      startedTurn = await client.request("turn/start", {
        threadId: record.threadId,
        input,
        clientUserMessageId: record.turnMessageId || operationId,
        model: model,
        effort: reasoningEffort,
        cwd: this.workDir,
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        turnTrigger: "job-tracker-research"
      }, this.requestTimeoutMs);
    } catch (error) {
      // The request may have reached app-server before the connection failed.
      // Never create another turn until recovery inspects this one-task thread.
      await this.updateOperation(operationId, { submissionError: {
        message: cleanMessage(error?.message, "The model request failed."),
        retryableResearch: isRetryableResearchFailure(error),
        definiteRejection: error?.code === "CHATGPT_DESKTOP_PROTOCOL_ERROR" && Number.isInteger(error?.details?.rpcCode)
      } });
      throw deliveryAmbiguous("Codex Desktop may have accepted the workflow prompt. Job tracker will inspect this same task before any retry.", {
        threadId: record.threadId, causeCode: error?.code
      });
    }
    const turnId = startedTurn?.turn?.id;
    if (!turnId) {
      throw deliveryAmbiguous("Codex Desktop accepted the task but did not return a turn ID. Job tracker will inspect this same task before any retry.", {
        threadId: record.threadId
      });
    }
    const submittedAt = this.timestamp();
    try {
      record = await this.updateOperation(operationId, {
        phase: "turn_started", turnId, submittedAt,
        submissionAttemptedAt: null, submissionError: null, imageDirectory: preparedImages.directory
      });
    } catch (error) {
      throw Object.assign(deliveryAmbiguous("Codex Desktop accepted the prompt, but Job tracker could not save its ledger confirmation.", {
        threadId: record.threadId, turnId, causeCode: error?.code
      }), { cause: error });
    }
    try {
      await onSubmitted?.({ operationId, threadId: record.threadId, turnId, submittedAt, recovered: false });
    } catch (error) {
      throw Object.assign(deliveryAmbiguous("Codex Desktop accepted the prompt, but Job tracker could not save its turn confirmation.", {
        threadId: record.threadId, turnId, causeCode: error?.code
      }), { cause: error });
    }
    if (TERMINAL_TURN_STATUSES.has(startedTurn.turn.status)) {
      return this.completeTurn(client, operationId, record, startedTurn.turn, preparedImages.directory);
    }
    this.observeTurn(client, operationId, record, { onPartial });
    return this.submittedResult(record);
  }

  async close() {
    this.closing = true;
    const starting = this.starting;
    const current = this.client;
    await current?.close?.();
    await starting?.catch(() => {});
    if (this.client && this.client !== current) await this.client.close?.();
    this.client = null;
    this.turnObservers.clear();
    this.lastRehydratedAt = 0;
    this.lastStatusAt = 0;
  }
}

export default DesktopCodexDispatcher;
