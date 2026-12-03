"use strict";

// An explicit, resumable operator replay. Browser storage and historical reports
// are read-only; research and saves run through the extension's actual clients.
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto, randomUUID } = require("node:crypto");
const EXTENSION_ID = "lomiekljcjnlhfpklnjmmhomknfigofn";
const ROOT = path.resolve(__dirname, "..");
const RESEARCH_KEY = "jobTrackerResearchV1";
const BANNED_KEY = "kaiFlowBannedCompaniesV1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
function safeReason(value) {
  return String(value ?? "")
    .replace(/\b[a-f0-9]{64}\b/giu, "[redacted]")
    .replace(/\bsk-(?:proj-|svcacct-)?[a-z0-9_-]{12,}\b/giu, "[redacted]")
    .replace(/\b(Bearer\s+)[a-z0-9._~-]+/giu, "$1[redacted]")
    .replace(/((?:captureRef|access_token|refresh_token|api[_-]?key|client[_-]?nonce)\s*[:=]\s*["']?)[^\s,"'}&]+/giu, "$1[redacted]")
    .slice(0, 2000);
}
const errorText = error => safeReason(error?.message ?? error);

async function readJson(file) { return JSON.parse(await fs.readFile(file, "utf8")); }
async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const content = JSON.stringify(value, null, 2) + "\n";
  let handle;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    await handle.writeFile(content); await handle.sync(); await handle.close(); handle = null;
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, file); break; }
      catch (error) {
        if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 20) throw error;
        await sleep(100);
      }
    }
    if (await fs.readFile(file, "utf8") !== content) throw new Error("Replay state could not be verified after writing.");
  } finally {
    await handle?.close().catch(() => {});
    await fs.unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}

function missing(error) { if (error.code === "ENOENT") error.name = "NotFoundError"; throw error; }
function childPath(directory, name) {
  if (typeof name !== "string" || !name || name === "." || name === ".." || /[\\/]/u.test(name)) throw new Error("Invalid replay filesystem entry.");
  return path.join(directory, name);
}
function directoryHandle(directory) {
  return { kind: "directory", name: path.basename(directory), queryPermission: async () => "granted",
    async getDirectoryHandle(name, { create = false } = {}) {
      const target = childPath(directory, name);
      if (create) await fs.mkdir(target).catch(error => { if (error.code !== "EEXIST") throw error; });
      const stat = await fs.stat(target).catch(missing);
      if (!stat.isDirectory()) throw Object.assign(new Error("Expected a directory."), { name: "TypeMismatchError" });
      return directoryHandle(target);
    },
    async getFileHandle(name, { create = false } = {}) {
      const target = childPath(directory, name);
      if (create) await fs.writeFile(target, "", { flag: "wx" }).catch(error => { if (error.code !== "EEXIST") throw error; });
      const stat = await fs.stat(target).catch(missing);
      if (!stat.isFile()) throw Object.assign(new Error("Expected a file."), { name: "TypeMismatchError" });
      return { kind: "file", getFile: async () => ({ text: () => fs.readFile(target, "utf8") }),
        async createWritable() {
          let content, closed = false;
          return { async write(value) { if (closed) throw new Error("Writer is closed."); content = String(value); },
            async abort() { closed = true; }, async close() {
              if (closed) throw new Error("Writer is closed.");
              closed = true;
              await writeJson(target, JSON.parse(content));
            } };
        } };
    },
    async *entries() { for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isFile()) yield [entry.name, await this.getFileHandle(entry.name)];
    } }
  };
}

async function readExtensionStorage(port, storageArea, keys) {
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) throw new Error("A valid existing browser debug port is required.");
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("The original browser profile is unavailable.");
  const pages = await response.json();
  const page = pages.find(item => item.type === "page" && item.webSocketDebuggerUrl);
  if (!page) throw new Error("The original browser profile has no inspectable page.");
  const endpoint = new URL(page.webSocketDebuggerUrl);
  if (endpoint.protocol !== "ws:" || !["127.0.0.1", "localhost"].includes(endpoint.hostname) || Number(endpoint.port) !== Number(port)) throw new Error("Unexpected browser debugging endpoint.");
  const ws = new WebSocket(endpoint);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Browser storage connection timed out.")), 5000);
      ws.onopen = resolve; ws.onerror = () => reject(new Error("Browser storage connection failed."));
    });
    clearTimeout(timer);
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Browser storage read timed out.")), 5000);
      ws.onmessage = event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.id !== 1) return;
        if (message.error) reject(new Error(`Cannot read the original extension settings: ${message.error.message}`));
        else if (!message.result?.data || typeof message.result.data !== "object") reject(new Error("The extension storage response is invalid."));
        else resolve(message.result.data);
      };
      ws.onerror = () => reject(new Error("Browser storage read failed."));
      ws.send(JSON.stringify({ id: 1, method: "Extensions.getStorageItems", params: { id: EXTENSION_ID, storageArea, keys } }));
    });
  } finally { clearTimeout(timer); ws.close(); }
}

function jsonStorage(file, { write = writeJson } = {}) {
  let values, tail = Promise.resolve();
  const load = async () => values ||= await readJson(file).catch(error => { if (error.code === "ENOENT") return {}; throw error; });
  const serial = operation => { const result = tail.then(operation, operation); tail = result.catch(() => {}); return result; };
  return {
    get: keys => serial(async () => { await load(); return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])); }),
    set: update => serial(async () => {
      await load();
      const candidate = Object.assign(structuredClone(values), structuredClone(update));
      await write(file, candidate);
      values = candidate;
    }),
    remove: keys => serial(async () => {
      await load();
      const candidate = structuredClone(values);
      for (const key of Array.isArray(keys) ? keys : [keys]) delete candidate[key];
      await write(file, candidate);
      values = candidate;
    })
  };
}

async function createRuntime({ workspace, runDirectory, browserPort, fetchImpl = fetch, readBrowser = readExtensionStorage, state, saveState, storageWrite = writeJson }) {
  const storage = jsonStorage(path.join(runDirectory, "extension-storage.json"), { write: storageWrite });
  const alarms = { async create() {}, async clear() {} };
  const context = vm.createContext({ URL, AbortSignal, Uint8Array, TextEncoder, Date, structuredClone, fetch: fetchImpl, crypto: webcrypto,
    navigator: {}, chrome: { storage: { local: storage }, alarms, runtime: { id: EXTENSION_ID } } });
  for (const name of ["folder-access", "kai-local-store-client", "failure-reports", "banned-companies", "capture-policy", "profile-routing", "research-client"])
    vm.runInContext(await fs.readFile(path.join(ROOT, "src", `${name}.js`), "utf8"), context);
  const folder = directoryHandle(workspace);
  const folderAccess = { read: async () => folder, resolve: context.ApplicantAllyFolder.resolve, readJson: context.ApplicantAllyFolder.readJson };
  const fileClient = context.KaiLocalStoreClient.create({ folderAccess, cryptoImpl: webcrypto, storage, locks: null });
  const status = await fileClient.getStatus();
  if (!status.configured || status.connection !== "connected" || status.sheetUrl !== state.destination) throw new Error("The original ApplicantAlly destination is unavailable or changed.");
  const browserSettings = await readBrowser(browserPort, "local", ["applicantAllyFolderIdentity"]);
  if (browserSettings.applicantAllyFolderIdentity !== state.destination) throw new Error("The original browser now selects a different ApplicantAlly destination.");
  // A single fresh positive duplicate snapshot avoids rereading thousands of
  // files for each historical card failure. New candidates and every actual
  // save still use the client's current filesystem duplicate checks.
  const initialCompanies = new Set((await fileClient.getCompanies()).companies.map(context.KaiFlowBannedCompanies.key));
  const [criteriaMajor, criteriaMinor] = state.criteriaVersion.split('.').map(Number);
  const legacyCriteria = criteriaMajor < 2 || criteriaMajor === 2 && criteriaMinor < 4;
  let admission = null;
  const client = context.JobResearchClient.create({ storage, fetchImpl, cryptoImpl: {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID: () => {
      if (!admission || !UUID.test(admission.requestId)) throw new Error("Replay admission has no durable identity.");
      return admission.requestId;
    } }, alarms, extensionId: EXTENSION_ID, nativeMessaging: undefined,
    sheetClient: { ...fileClient, async getStatus() {
      const browser = await readBrowser(browserPort, "local", ["applicantAllyFolderIdentity"]);
      const current = await fileClient.getStatus();
      return browser.applicantAllyFolderIdentity === state.destination ? current : { ...current, configured: false };
    }, async getOptions() {
      const options = await fileClient.getOptions();
      const frozen = legacyCriteria ? admission?.profileRouting : null;
      if (!frozen) return options;
      const ids = Object.values(frozen.profiles || {});
      if (ids.some(id => !options.profiles.includes(id))) throw Object.assign(new Error("An original capture profile is no longer enabled."), { code: "PROFILE_NOT_FOUND" });
      return { ...options, profiles: ids };
    } },
    bannedCompanies: { async has(company) {
      const settings = await readBrowser(browserPort, "sync", [BANNED_KEY]);
      const names = settings[BANNED_KEY];
      if (names !== undefined && !Array.isArray(names)) throw new Error("The current banned-company settings are invalid.");
      return context.KaiFlowBannedCompanies.sanitize(names || []).some(name => context.KaiFlowBannedCompanies.key(name) === context.KaiFlowBannedCompanies.key(company));
    } },
    onNotSaved: async (record, details) => {
      const entry = state.entries.find(item => item.requestId === record.requestId);
      if (!entry) return;
      entry.latest = { status: details.status, stage: details.stage, reason: safeReason(details.reason), willRetry: details.willRetry === true,
        ...(details.error?.code ? { errorCode: safeReason(details.error.code) } : {}) };
      await saveState();
    },
    onOutcome: async (record, message, result) => {
      const entry = state.entries.find(item => item.requestId === record.requestId);
      if (!entry) return;
      entry.status = result ? "saved" : record.state;
      entry.stage = result ? "saved" : record.notSaved?.stage || "research";
      entry.reason = safeReason(message);
      entry.profile = record.profile;
      entry.completedAt = new Date().toISOString();
      if (result) entry.savedCaptureFile = path.join(workspace, "job-primary", "applicantally-1", "jobs", `capture-${record.requestId}.json`);
      await saveState();
    }
  });
  let preflightBans = null, bansReadAt = 0;
  const bans = async company => {
    if (!preflightBans || Date.now() - bansReadAt > 2000) {
      const settings = await readBrowser(browserPort, "sync", [BANNED_KEY]);
      const names = settings[BANNED_KEY];
      if (names !== undefined && !Array.isArray(names)) throw new Error("The current banned-company settings are invalid.");
      preflightBans = context.KaiFlowBannedCompanies.sanitize(names || []).map(context.KaiFlowBannedCompanies.key);
      bansReadAt = Date.now();
    }
    return preflightBans.includes(context.KaiFlowBannedCompanies.key(company));
  };
  return { storage, fileClient, client, context, bans, initialCompanies,
    async admit(entry) {
      admission = entry;
      try {
        if (legacyCriteria) {
          // Explicit historical operator runs retain their captured version-1
          // routing. Never call current browser admission or synthesize new
          // automatic profile facts for those already frozen criteria.
          const routing = entry.profileRouting;
          if (context.JobProfileRouting.jobRegion(entry.job) && (!routing || routing.version !== 1))
            throw new Error('Historical replay requires the original frozen version-1 profile-routing snapshot. Use current criteria for a fresh profile assessment.');
          if (routing) {
            const enabled = (await fileClient.getOptions()).profiles;
            if (Object.values(routing.profiles || {}).some(id => !enabled.includes(id)))
              throw Object.assign(new Error('An original capture profile is no longer enabled.'), { code: 'PROFILE_NOT_FOUND' });
          }
          const records = (await storage.get(RESEARCH_KEY))[RESEARCH_KEY] || [];
          if (!Array.isArray(records) || records.some(record => record.requestId === entry.requestId))
            throw new Error('Historical replay admission already has a durable request. Reconcile it instead of admitting it again.');
          const record = { requestId: entry.requestId,
            identity: JSON.stringify(['operator-replay', state.criteriaVersion, entry.identity, entry.requestId, state.destination]),
            job: { ...structuredClone(entry.job), profileRoutingVersion: 1 },
            ...(routing ? { profileRouting: structuredClone(routing) } : {}),
            profile: routing ? '' : entry.originalProfile || '', model: entry.model, reasoningEffort: entry.reasoningEffort,
            sheetUrl: entry.destination, createdAt: Date.now(), state: 'requesting' };
          await storage.set({ jobTrackerResearchModelV1: entry.model, jobTrackerResearchEffortV1: entry.reasoningEffort,
            [RESEARCH_KEY]: [...records, record] });
          return { status: 'researching', queued: true, requestId: entry.requestId, profile: record.profile, profileRouting: record.profileRouting };
        }
        await storage.set({ jobTrackerResearchModelV1: entry.model, jobTrackerResearchEffortV1: entry.reasoningEffort });
        return await client.start(entry.job, { profile: entry.originalProfile || "" });
      } finally { admission = null; }
    } };
}

function dayString(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("-");
}
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) throw new Error("Replay process lock contains an invalid PID.");
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM") return true;
    throw error;
  }
}
async function readProcessLock(file) {
  const value = await readJson(file);
  if (value.version !== 1 || !UUID.test(value.ownerToken || "") || !Number.isInteger(value.pid) || value.pid < 1)
    throw new Error("Replay process lock is invalid. Inspect it before any recovery.");
  return value;
}
async function createProcessLock(file, owner) {
  const handle = await fs.open(file, "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(owner) + "\n"); await handle.sync(); }
  finally { await handle.close(); }
}
async function removeOwnedProcessLock(file, ownerToken) {
  let current;
  try { current = await readProcessLock(file); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (current.ownerToken !== ownerToken) throw new Error("Replay process lock changed ownership; it was not removed.");
  await fs.unlink(file);
}
async function acquireRunLock(runDirectory, { recoverStaleLock = false } = {}) {
  await fs.mkdir(runDirectory, { recursive: true });
  const file = path.join(runDirectory, "process.lock");
  const owner = { version: 1, pid: process.pid, ownerToken: randomUUID(), startedAt: new Date().toISOString() };
  try { await createProcessLock(file, owner); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const previous = await readProcessLock(file);
    if (processAlive(previous.pid)) throw new Error(`Another replay process is active for this run directory (PID ${previous.pid}).`);
    if (!recoverStaleLock) throw new Error("The previous replay process is no longer running. Resume explicitly with --recover-stale-lock after checking this run directory.");
    // Serialize stale-lock recovery. Otherwise two recoverers could both read
    // the dead owner, then one could accidentally remove the other's new lock.
    const recoveryFile = path.join(runDirectory, "process.lock.recovery");
    try { await createProcessLock(recoveryFile, owner); }
    catch (recoveryError) {
      if (recoveryError.code === "EEXIST") throw new Error("A replay lock recovery marker already exists. Inspect its owner before attempting recovery again.");
      throw recoveryError;
    }
    try {
      const current = await readProcessLock(file);
      if (current.ownerToken !== previous.ownerToken || processAlive(current.pid)) throw new Error("The replay lock owner changed during recovery. Nothing was taken over.");
      await fs.unlink(file);
      // A normal starter can win this exclusive create after the unlink. In
      // that case we fail rather than displacing its live ownership.
      await createProcessLock(file, owner);
    } finally { await removeOwnedProcessLock(recoveryFile, owner.ownerToken); }
  }
  let released = false;
  return async () => {
    if (released) return;
    await removeOwnedProcessLock(file, owner.ownerToken);
    released = true;
  };
}
async function prepareState({ inventoryFile, workspace, runDirectory, date, timezone, browserPort, readBrowser = readExtensionStorage, criteriaVersion }) {
  if (criteriaVersion !== undefined && !/^\d+\.\d+\.\d+$/u.test(criteriaVersion)) throw new Error("Criteria version must use major.minor.patch.");
  const stateFile = path.join(runDirectory, "run-state.json");
  const existing = await readJson(stateFile).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (existing) {
    if (existing.date !== date || existing.timezone !== timezone || path.resolve(existing.workspace) !== path.resolve(workspace) || existing.inventoryFile !== path.resolve(inventoryFile)) throw new Error("Existing replay state belongs to another scope.");
    const currentBrowser = await readBrowser(browserPort, "local", ["applicantAllyFolderIdentity"]);
    if (currentBrowser.applicantAllyFolderIdentity !== existing.destination) throw new Error("The browser is now configured for a different ApplicantAlly destination.");
    if (criteriaVersion && criteriaVersion !== existing.criteriaVersion) {
      const stored = await readJson(path.join(runDirectory, "extension-storage.json")).catch(error => { if (error.code === "ENOENT") return {}; throw error; });
      if (stored[RESEARCH_KEY] !== undefined && !Array.isArray(stored[RESEARCH_KEY])) throw new Error("The durable replay queue is invalid.");
      if ((stored[RESEARCH_KEY] || []).some(record => !record.terminal || record.saveClaim)) throw new Error("Drain all existing research and save ownership before changing criteria versions.");
      existing.criteriaVersion = criteriaVersion;
      existing.criteriaUpdatedAt = new Date().toISOString();
      await writeJson(stateFile, existing);
    }
    return existing;
  }
  const inventory = await readJson(inventoryFile);
  const descriptor = await readJson(path.join(workspace, "applicantally-store.json"));
  if (inventory.version !== 1 || !Array.isArray(inventory.groups) || inventory.day?.timezone !== timezone ||
    dayString(new Date(inventory.day.startUTC), timezone) !== date || descriptor.storeId !== inventory.destination?.storeId ||
    inventory.destination.identity !== `applicantally-file:${descriptor.storeId}`) throw new Error("Inventory date or original workspace does not match this replay.");
  const browser = await readBrowser(browserPort, "local", [RESEARCH_KEY, "applicantAllyFolderIdentity"]);
  if (browser.applicantAllyFolderIdentity !== inventory.destination.identity) throw new Error("The browser is configured for a different ApplicantAlly destination.");
  const originalQueue = Array.isArray(browser[RESEARCH_KEY]) ? browser[RESEARCH_KEY] : [];
  const entries = inventory.groups.map(group => {
    const selected = group.selectedSnapshot || {};
    const sourceIds = new Set((group.originals || []).map(item => item.requestId).filter(Boolean));
    const original = originalQueue.find(item => item.requestId === selected.originalRequestId) || originalQueue.find(item => sourceIds.has(item.requestId));
    return { identity: group.identity, requestId: randomUUID(), status: "planned", reason: "Awaiting fresh validation with the updated criteria.",
      priority: group.priority, originalReportIds: (group.originals || []).map(item => item.reportId), originalRequestIds: [...sourceIds],
      job: selected.job || {}, model: selected.model ?? original?.model ?? "", reasoningEffort: selected.reasoningEffort ?? original?.reasoningEffort ?? "",
      originalProfile: selected.profile ?? original?.profile ?? "", destination: selected.destination,
      ...(original?.profileRouting ? { profileRouting: original.profileRouting, routingSource: "original-capture" } : { routingSource: "original-region-current-enabled-profiles" }) };
  });
  const state = { version: 1, criteriaVersion: criteriaVersion || "2.2.2", date, timezone, inventoryFile: path.resolve(inventoryFile), workspace: path.resolve(workspace),
    destination: inventory.destination.identity, cutoffUTC: inventory.day.cutoffUTC, createdAt: new Date().toISOString(), entries };
  await writeJson(stateFile, state);
  return state;
}

async function freshPreflight(entry, runtime, workerDirectory) {
  const job = entry.job;
  if (entry.destination !== (await runtime.fileClient.getStatus()).sheetUrl) return { status: "blocked", stage: "destination", reason: "The original destination does not match this workspace." };
  const exclusion = runtime.context.JobCapturePolicy.roleSkipReason(job);
  if (exclusion) return { status: "skipped", stage: "local-policy", reason: exclusion };
  if (job.applicationsClosed === true || job.applicationsAvailable === false) return { status: "skipped", stage: "local-policy", reason: job.applicationsClosed ? "Applications are closed." : "An available Apply control was not confirmed in the original capture." };
  if (await runtime.bans(job.company)) return { status: "skipped", stage: "local-policy", reason: "The company is currently banned in the original browser profile." };
  if (runtime.initialCompanies.has(runtime.context.KaiFlowBannedCompanies.key(job.company))) return { status: "skipped", stage: "duplicate", reason: "This company already had a blocking job in the original ApplicantAlly folder at replay start." };
  const duplicate = await runtime.fileClient.lookupDuplicate(job.company);
  if (duplicate.duplicate) return { status: "skipped", stage: "duplicate", reason: "This company already has a blocking job in the original ApplicantAlly folder." };
  if (!job.company || !job.title || !job.description?.trim() || job.detailAvailability === "unavailable") return { status: "details-unavailable", stage: "capture", reason: "The original record has no verified full description. Research requires a fresh exact-job capture; a card title cannot establish engineering eligibility." };
  if (!runtime.context.JobCapturePolicy.validJobId(String(job.jobId || ""), job.sourceUrl)) return { status: "blocked", stage: "capture", reason: "The original job ID does not match a supported source URL." };
  const jobsDirectory = path.join(runtime.workspace || "", "job-primary", "applicantally-1", "jobs");
  if (runtime.workspace) for (const name of await fs.readdir(jobsDirectory)) {
    if (!/^(?:row-\d+|capture-[a-f0-9-]{36})\.json$/u.test(name)) continue;
    const record = await readJson(path.join(jobsDirectory, name));
    if (record.deleted && entry.originalRequestIds.includes(record.job?.captureRequestId)) return { status: "skipped", stage: "deleted", reason: "The original capture was explicitly deleted in ApplicantAlly." };
  }
  if (workerDirectory) {
    const records = await readJson(path.join(workerDirectory, ".job-tracker-research", "requests.json"));
    if (records.some(record => ["queued", "researching"].includes(record.state) && String(record.job?.jobId) === String(job.jobId) &&
      runtime.context.JobCapturePolicy.sourceSite(record.job?.sourceUrl) === runtime.context.JobCapturePolicy.sourceSite(job.sourceUrl)))
      return { status: "already-active", stage: "research", reason: "This exact source job already has active research; its current request remains responsible for the result." };
  }
  return null;
}

function summary(state) {
  const statuses = {};
  for (const entry of state.entries) statuses[entry.status] = (statuses[entry.status] || 0) + 1;
  return { total: state.entries.length, statuses, updatedAt: state.updatedAt };
}
async function runReplayUnlocked(options) {
  const state = await prepareState(options);
  const stateFile = path.join(options.runDirectory, "run-state.json");
  const saveState = async () => { state.updatedAt = new Date().toISOString(); state.summary = summary(state); await writeJson(stateFile, state); };
  if (options.planOnly) { await saveState(); return state; }
  const fetchImpl = options.fetchImpl || fetch;
  const response = await fetchImpl("http://127.0.0.1:8787/", { signal: AbortSignal.timeout(5000) });
  const service = await response.json();
  if (!response.ok || service.name !== "resume-template-gated-builder" || service.version !== state.criteriaVersion) throw new Error(`The updated research worker ${state.criteriaVersion} must be running before replay.`);
  const runtime = await createRuntime({ ...options, fetchImpl, state, saveState }); runtime.workspace = options.workspace;
  const concurrency = options.concurrency || 4;
  for (;;) {
    const queue = (await runtime.storage.get(RESEARCH_KEY))[RESEARCH_KEY] || [];
    for (const record of queue) {
      const entry = state.entries.find(item => item.requestId === record.requestId);
      if (!entry) throw new Error("Replay queue contains an unrecognized capture.");
      if (record.terminal && !record.saveClaim && record.state === "saved") {
        Object.assign(entry, { status: "saved", stage: "saved", reason: "Saved to ApplicantAlly.", profile: record.profile,
          completedAt: entry.completedAt || new Date().toISOString(),
          savedCaptureFile: path.join(options.workspace, "job-primary", "applicantally-1", "jobs", `capture-${record.requestId}.json`) });
      } else if (record.terminal && !record.saveClaim && !["saved", "skipped", "failed", "save-unconfirmed", "cancelled"].includes(entry.status)) {
        Object.assign(entry, { status: record.state, stage: record.notSaved?.stage || "research", reason: safeReason(record.notSaved?.reason || `Research ended as ${record.state}.`), profile: record.profile, completedAt: new Date().toISOString() });
      } else if (!record.terminal || record.saveClaim) entry.status = record.state;
    }
    let active = queue.filter(record => !record.terminal || record.saveClaim).length;
    for (const entry of options.drain ? [] : state.entries.filter(item => item.status === "planned")) {
      if (active >= concurrency) break;
      const blocked = await freshPreflight(entry, runtime, options.workerDirectory);
      if (blocked) { Object.assign(entry, blocked, { completedAt: new Date().toISOString() }); await saveState(); continue; }
      try {
        // Attribute the actual admission attempt before submitting. Existing
        // durable queue records are reconciled above and never re-enter here.
        entry.criteriaVersionAtAdmission = state.criteriaVersion;
        await saveState();
        const admitted = await runtime.admit(entry);
        entry.status = admitted.status === "researching" ? "researching" : admitted.status;
        entry.reason = admitted.reason || "Rechecking the full captured job with the updated criteria.";
        entry.stage = admitted.status === "researching" ? "research" : "local-policy";
        if (admitted.status === "researching") active++;
      } catch (error) {
        const persisted = (await runtime.storage.get(RESEARCH_KEY))[RESEARCH_KEY] || [];
        const record = persisted.find(item => item.requestId === entry.requestId);
        if (record && !record.terminal) { entry.status = record.state; active++; }
        else { entry.status = "failed"; entry.completedAt = new Date().toISOString(); }
        entry.stage = "admission"; entry.reason = errorText(error);
      }
      await saveState();
    }
    await runtime.client.poll(); await saveState();
    const current = (await runtime.storage.get(RESEARCH_KEY))[RESEARCH_KEY] || [];
    if ((options.drain || !state.entries.some(item => item.status === "planned")) && !current.some(record => !record.terminal || record.saveClaim)) break;
    await sleep(options.pollIntervalMs ?? 3000);
  }
  if (options.drain && state.entries.some(item => item.status === "planned")) {
    state.pausedAt = new Date().toISOString();
    delete state.completedAt;
  } else state.completedAt = new Date().toISOString();
  await saveState();
  return state;
}
async function runReplay(options) {
  const release = await acquireRunLock(options.runDirectory, { recoverStaleLock: options.recoverStaleLock === true });
  try { return await runReplayUnlocked(options); }
  finally { await release(); }
}

function argumentsFrom(argv) {
  const options = { planOnly: true };
  const names = { "--inventory": "inventoryFile", "--workspace": "workspace", "--run-directory": "runDirectory", "--worker-directory": "workerDirectory", "--date": "date", "--timezone": "timezone", "--browser-port": "browserPort", "--concurrency": "concurrency", "--criteria-version": "criteriaVersion" };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--plan") options.planOnly = true;
    else if (arg === "--run") options.planOnly = false;
    else if (arg === "--drain") { options.drain = true; options.planOnly = false; }
    else if (arg === "--recover-stale-lock") options.recoverStaleLock = true;
    else if (names[arg] && argv[index + 1]) options[names[arg]] = argv[++index];
    else throw new Error(`Unknown or incomplete replay argument: ${arg}`);
  }
  for (const key of ["inventoryFile", "workspace", "runDirectory", "workerDirectory", "date", "timezone", "browserPort"]) if (!options[key]) throw new Error(`Missing replay option ${key}.`);
  options.browserPort = Number(options.browserPort); options.concurrency = Number(options.concurrency || 4);
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 10) throw new Error("Replay concurrency must be between 1 and 10.");
  return options;
}
if (require.main === module) {
  runReplay(argumentsFrom(process.argv.slice(2))).then(state => console.log(JSON.stringify(summary(state))))
    .catch(error => { console.error(errorText(error)); process.exitCode = 1; });
}
module.exports = { runReplay, prepareState, createRuntime, freshPreflight, readExtensionStorage, writeJson, jsonStorage, directoryHandle, dayString, summary, safeReason, acquireRunLock };
