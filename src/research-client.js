(function exposeJobResearchClient(root) {
  "use strict";
  const ENDPOINT = "http://127.0.0.1:8789/job-research";
  const STORAGE_KEY = "jobTrackerResearchV1";
  const CLIENT_KEY = "jobTrackerResearchClientV1";
  const MODEL_KEY = "jobTrackerResearchModelV1";
  const EFFORT_KEY = "jobTrackerResearchEffortV1";
  const RECOVERY_HOST = "com.applicantally.job_research";
  const ALARM = "job-tracker-research";
  const MAX_PENDING = 100;
  const MAX_AGE = 24 * 60 * 60 * 1000;
  const RECOVERY_PROBE_LIMIT = 3;
  const RECOVERY_PROBE_TIMEOUT = 2000;
  const RECOVERY_PROBE_INTERVAL = 5 * 60 * 1000;
  const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
  function researchUnavailable(status) {
    return Object.assign(new Error("Job research is temporarily unavailable. This job is queued and will retry automatically when the local research worker is running."),
      { code: "RESEARCH_UNAVAILABLE", retryableResearch: true, ...(status ? { status } : {}) });
  }
  function create({ storage = chrome.storage.local, fetchImpl = fetch, cryptoImpl = crypto,
    alarms = chrome.alarms, extensionId = chrome.runtime.id, sheetClient, bannedCompanies,
    nativeMessaging = chrome.runtime.sendNativeMessage?.bind(chrome.runtime),
    onSaved = async () => {}, onOutcome = async () => {}, onProfileSelected = async () => {}, onNotSaved = async () => {} } = {}) {
    let tail = Promise.resolve(), stateTail = Promise.resolve(), settingsTail = Promise.resolve();
    let processingPending = 0, polling = null, clearing = false, clearOperation = null;
    const snapshots = new WeakMap();
    let recovery = null;
    let signIn = null;
    let recoveryGeneration = 0;
    let recoveryDestination = null;
    let recoveryClientAvailable = false;
    const serial = (operation) => {
      processingPending++;
      const result = tail.then(operation, operation).finally(() => { processingPending--; });
      tail = result.catch(() => {});
      return result;
    };
    const stateSerial = operation => {
      const result = stateTail.then(operation, operation);
      stateTail = result.catch(() => {}); return result;
    };
    const settingsSerial = operation => {
      const result = settingsTail.then(operation, operation);
      settingsTail = result.catch(() => {}); return result;
    };
    const cancelled = () => Object.assign(new Error("The research queue was cleared before this request could continue."), { code: "RESEARCH_QUEUE_CANCELLED" });
    async function storedRecords() {
      const records = (await storage.get(STORAGE_KEY))[STORAGE_KEY];
      if (records === undefined) return [];
      if (!Array.isArray(records)) throw new Error("The saved research requests could not be read.");
      return records;
    }
    function read() {
      const generation = recoveryGeneration;
      return stateSerial(async () => {
        const records = await storedRecords();
        if (generation !== recoveryGeneration) throw cancelled();
        snapshots.set(records, { generation, ids: new Set(records.map(record => record.requestId)) });
        return records;
      });
    }
    async function persist(records) {
      await storage.set({ [STORAGE_KEY]: records });
      const active = records.some((record) => !record.terminal || record.saveClaim);
      // A worker may be repaired after the final active request has failed.
      // Keep a slow check only while recoverable history has an original
      // destination/client and is still inside its existing 24-hour lifetime.
      const recoverable = recoveryClientAvailable && records.some(record => recoveryEligible(record, recoveryDestination));
      if (!active && !recoverable) { await alarms.clear(ALARM); return; }
      const periodInMinutes = active ? 0.5 : RECOVERY_PROBE_INTERVAL / 60_000;
      // Creating an alarm with the same name replaces its next wakeup.
      if ((await alarms.get?.(ALARM))?.periodInMinutes !== periodInMinutes) await alarms.create(ALARM, { periodInMinutes });
    }
    function write(records) {
      return stateSerial(async () => {
        const snapshot = snapshots.get(records);
        if (!snapshot || snapshot.generation !== recoveryGeneration) throw cancelled();
        const current = await storedRecords(), currentIds = new Set(current.map(record => record.requestId));
        if (snapshot.generation !== recoveryGeneration) throw cancelled();
        // Processing may await network or a native save while admission adds
        // jobs. Merge those new UUIDs and respect history removed meanwhile.
        const next = records.filter(record => !snapshot.ids.has(record.requestId) || currentIds.has(record.requestId));
        const nextIds = new Set(next.map(record => record.requestId));
        next.push(...current.filter(record => !snapshot.ids.has(record.requestId) && !nextIds.has(record.requestId)));
        await persist(next);
        if (snapshot.generation !== recoveryGeneration) throw cancelled();
        records.splice(0, records.length, ...next);
        snapshots.set(records, { generation: recoveryGeneration, ids: new Set(next.map(record => record.requestId)) });
      });
    }
    function clientKey() {
      return stateSerial(async () => {
        let value = (await storage.get(CLIENT_KEY))[CLIENT_KEY];
        if (!/^[a-f0-9]{64}$/u.test(value || "")) {
          value = [...cryptoImpl.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          await storage.set({ [CLIENT_KEY]: value });
        }
        recoveryClientAvailable = true;
        return value;
      });
    }
    function recoveryEligible(record, destination, now = Date.now()) {
      return typeof destination === "string" && record.sheetUrl === destination && record.terminal === true && record.state === "failed" &&
        record.notSaved?.stage === "research" && record.notSaved?.error?.code === "RESEARCH_FAILED" &&
        !record.saveCancelled && !record.saveClaim && !record.saveResearch && UUID.test(record.requestId || "") &&
        Number.isFinite(record.createdAt) && now >= record.createdAt && now - record.createdAt < MAX_AGE;
    }
    function lastRecoveryProbe(record, now) {
      return Number.isFinite(record.recoveryCheckedAt) && record.recoveryCheckedAt <= now ? record.recoveryCheckedAt : 0;
    }
    const fileDestination = (destination) => typeof destination === "string" && destination.startsWith("applicantally-file:");
    function coordinationFailure(error) {
      return Object.assign(new Error(error?.message || "Another browser is saving this company. This job will retry automatically."),
        { code: error?.code === "SAVE_COORDINATION_BUSY" ? error.code : "SAVE_COORDINATION_UNAVAILABLE", saveCoordination: true });
    }
    async function persistSaveState(records) {
      try { await write(records); }
      catch (error) { error.saveStatePersistence = true; throw error; }
    }
    async function acquireSaveClaim(record, records) {
      record.saveClaim = { ...record.saveClaim, destination: record.sheetUrl, phase: "acquiring" };
      record.terminal = false; record.state = "waiting-save";
      await persistSaveState(records);
      let result;
      try {
        if (!UUID.test(record.sheetUrl.slice("applicantally-file:".length))) throw new Error("The original ApplicantAlly destination is invalid.");
        result = await request(`/${encodeURIComponent(record.requestId)}/save-claim`, { action: "acquire", destination: record.sheetUrl });
        if (result?.acquired !== true || !UUID.test(result.token || "")) throw coordinationFailure(result);
      } catch (error) { throw error.saveCoordination ? error : coordinationFailure(error); }
      record.saveClaim = { token: result.token, destination: record.sheetUrl, phase: "writing" };
      record.terminal = false; record.state = "waiting-save";
      // A crash can replay the same request/file. Never write before ownership
      // and its recovery identity have reached durable browser storage.
      await persistSaveState(records);
    }
    async function settleSaveClaim(record, records) {
      const claim = record.saveClaim;
      if (claim?.phase !== "settle") return false;
      try {
        const result = await request(`/${encodeURIComponent(record.requestId)}/save-claim`,
          { action: "settle", destination: claim.destination, token: claim.token });
        if (result?.settled !== true) return false;
      } catch { return false; }
      delete record.saveClaim;
      delete record.saveResearch;
      await persistSaveState(records);
      return true;
    }
    async function cancelSaveClaim(record, records) {
      if (!record.saveClaim) return true;
      record.saveCancelled = true; record.terminal = true; record.state = "cancelled";
      await persistSaveState(records);
      if (record.saveClaim.phase !== "settle") {
        // This function runs only after this client's save promise has settled.
        // Recover an ambiguous grant before cancelling; never start a file write.
        if (!record.saveClaim.token) {
          let result;
          try { result = await request(`/${encodeURIComponent(record.requestId)}/save-claim`, { action: "acquire", destination: record.saveClaim.destination }); }
          catch { return false; }
          if (result?.acquired !== true || !UUID.test(result.token || "")) return false;
          record.saveClaim.token = result.token;
        }
        record.saveClaim.phase = "settle";
        await persistSaveState(records);
      }
      return settleSaveClaim(record, records);
    }
    async function saveJob(record, job, records, response) {
      const gated = fileDestination(record.sheetUrl);
      if (gated) {
        record.saveResearch = { state: response.state, completedAt: response.completedAt, result: response.result };
        await acquireSaveClaim(record, records);
      }
      let result;
      try {
        result = await sheetClient.saveJob(job, { profile: record.profile, requestId: record.requestId,
          ...(gated ? { sheetUrl: record.sheetUrl,
            ...(record.profileContextChanged || Date.now() - Date.parse(response.completedAt) >= 60 * 60 * 1000 ? { replayOnly: true } : {}) } : {}) });
      } catch (error) {
        if (record.profileContextChanged && error.code === "RESEARCH_RESULT_EXPIRED") error = Object.assign(new Error("The enabled registered profiles changed after research. Retry this capture using their current facts."), { code: "PROFILE_CONTEXT_CHANGED" });
        if (gated) {
          // The filesystem promise has settled, including close/abort. Only
          // this phase may release a claim, even after a worker restart.
          record.saveClaim.phase = "settle";
          await persistSaveState(records);
        }
        throw error;
      }
      record.terminal = true; record.state = "saved";
      if (gated) {
        record.saveClaim.phase = "settle";
        await persistSaveState(records);
        await settleSaveClaim(record, records);
      }
      return result;
    }
    async function request(route, body, { timeoutMs = 12000, existingClientKey } = {}) {
      // Storage errors must remain errors: only a failed research request can
      // authorize continuing collection with a durably queued job.
      const key = existingClientKey || await clientKey();
      let response;
      try {
        response = await fetchImpl(`${ENDPOINT}${route}`, {
          method: body ? "POST" : "GET", redirect: "error", cache: "no-store",
          headers: { "X-Job-Tracker-Extension": extensionId, "X-Job-Tracker-Client": key,
            ...(body ? { "Content-Type": "application/json" } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs)
        });
      } catch {
        throw researchUnavailable();
      }
      // Busy/unavailable services may return HTML rather than JSON.
      if (!response.ok && RETRYABLE_STATUS.has(response.status)) throw researchUnavailable(response.status);
      const value = await response.json();
      if (!response.ok) throw Object.assign(new Error(value.error || "Research request failed."), { status: response.status });
      return value;
    }
    async function selectedSettings() {
      const values = await storage.get([MODEL_KEY, EFFORT_KEY]);
      return { selectedModel: typeof values[MODEL_KEY] === "string" ? values[MODEL_KEY] : "",
        selectedReasoningEffort: typeof values[EFFORT_KEY] === "string" ? values[EFFORT_KEY] : "" };
    }
    async function workerIsReady() {
      try {
        const response = await fetchImpl("http://127.0.0.1:8789/", {
          method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2000)
        });
        const service = await response.json();
        return response.ok && service?.name === "linkedin-job-tracker-research" &&
          Array.isArray(service.tools) && service.tools.includes("complete_job_capture");
      } catch { return false; }
    }
    function startWorker() {
      if (recovery) return recovery;
      recovery = (async () => {
        // A working service does not depend on the optional native starter.
        if (await workerIsReady()) return { status: "ready", alreadyRunning: true };
        const missing = () => Object.assign(new Error("The recovery helper is not installed. Extract the full Job Tracker ZIP and run scripts/install-research-helper.cmd once, then reconnect."), { code: "RESEARCH_HELPER_MISSING" });
        if (typeof nativeMessaging !== "function") throw missing();
        let result;
        try {
          const timeout = AbortSignal.timeout(25000);
          const expired = new Promise((_, reject) => timeout.addEventListener("abort", () => reject(
            Object.assign(new Error("Research has not finished starting. Wait a moment, then reconnect again."), { code: "RESEARCH_START_TIMEOUT" })), { once: true }));
          result = await Promise.race([nativeMessaging(RECOVERY_HOST, { action: "start" }), expired]);
        } catch (error) {
          // Native messaging can disconnect after the child has started. Check
          // the actual service before reporting a launch failure or retrying.
          if (await workerIsReady()) return { status: "ready", alreadyRunning: true };
          if (error?.code === "RESEARCH_START_TIMEOUT") throw error;
          if (/not found|not installed|specified native messaging host/u.test(String(error?.message).toLowerCase())) throw missing();
          throw Object.assign(new Error("The research starter could not run. Run scripts/install-research-helper.cmd from your extension folder to repair it, then click Sign in with ChatGPT again."), { code: "RESEARCH_HELPER_FAILED" });
        }
        if (result?.ok !== true || result.status !== "ready") {
          if (await workerIsReady()) return { status: "ready", alreadyRunning: true };
          throw Object.assign(new Error(result?.error?.message || "Research could not start. Try reconnecting again."),
            { code: result?.error?.code || "RESEARCH_START_FAILED" });
        }
        return { status: "ready", alreadyRunning: result.alreadyRunning === true };
      })().then(result => {
        void poll().catch(() => {});
        return result;
      }).finally(() => { recovery = null; });
      return recovery;
    }
    async function getModels() {
      let catalog;
      try { catalog = await request("/models"); }
      catch (error) {
        if (error.retryableResearch) error.message = "Research is offline. Click Sign in with ChatGPT to reconnect and load your models, or use Start / reconnect research.";
        else if (error.status === 401) error.message = "Sign in with ChatGPT below to load the research models.";
        throw error;
      }
      if (!catalog || !Array.isArray(catalog.models) || typeof catalog.defaultModel !== "string" ||
        catalog.models.some((model) => typeof model?.id !== "string" || !model.id || typeof model.name !== "string")) {
        throw Object.assign(new Error("The signed-in session's model list could not be read. Refresh the AI models."),
          { code: "RESEARCH_MODELS_UNAVAILABLE" });
      }
      return { models: catalog.models.map((model) => ({ id: model.id, name: model.name,
        ...(typeof model.description === "string" ? { description: model.description } : {}),
        ...(Array.isArray(model.reasoningEfforts) ? { reasoningEfforts: model.reasoningEfforts.filter((effort) => typeof effort === "string") } : {}),
        ...(typeof model.defaultReasoningEffort === "string" ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}) })),
        defaultModel: catalog.defaultModel,
        ...(typeof catalog.defaultReasoningEffort === "string" ? { defaultReasoningEffort: catalog.defaultReasoningEffort } : {}),
        ...await selectedSettings() };
    }
    async function authRequest(route, body) {
      let value;
      try { value = await request(route, body, route === "/auth/login" ? { timeoutMs: 75000 } : undefined); }
      catch (error) {
        if (error.status === 404) throw Object.assign(new Error("The research worker needs the sign-in update. Reconnect after updating the worker."), { code: "RESEARCH_AUTH_UPDATE_REQUIRED" });
        if (error.retryableResearch) error.message = "Research is offline. Click Sign in with ChatGPT to reconnect and sign in.";
        else error.message = error.status === 409 ? "A sign-in is already open in another browser profile. Finish it there, then refresh models."
          : "Sign-in could not connect. Try again, or reconnect research first.";
        throw error;
      }
      if (!value || !["signed_in", "signed_out", "pending", "failed"].includes(value.state)) {
        throw Object.assign(new Error("The research sign-in status could not be read. Try again."), { code: "RESEARCH_AUTH_INVALID" });
      }
      return value;
    }
    function publicAuthState(value) {
      return { state: value.state,
        ...(value.state === "pending" && typeof value.expiresAt === "string" ? { expiresAt: value.expiresAt } : {}),
        ...(value.state === "failed" ? { error: "Sign-in did not complete. Try again." } : {}) };
    }
    async function getAuth() { return publicAuthState(await authRequest("/auth")); }
    function startSignIn() {
      if (signIn) return signIn;
      signIn = (async () => {
        let value;
        try { value = await authRequest("/auth/login", {}); }
        catch (error) {
          if (!error.retryableResearch) throw error;
          // Only the explicit sign-in action starts a stopped worker. Ordinary
          // status/catalog reads stay read-only, and recovery is bounded once.
          await startWorker();
          value = await authRequest("/auth/login", {});
        }
        if (value.state === "signed_in") return { state: "signed_in" };
        if (value.state === "failed") return publicAuthState(value);
        let url;
        try { url = new URL(value.authUrl); } catch { /* Reject an absent or malformed login URL below. */ }
        if (value.state !== "pending" || !url || url.protocol !== "https:" ||
          !["auth.openai.com", "chatgpt.com"].includes(url.hostname) || url.username || url.password || url.port || url.hash) {
          throw Object.assign(new Error("The research worker returned an invalid sign-in page. Reconnect research and try again."), { code: "RESEARCH_AUTH_URL_INVALID" });
        }
        return { ...publicAuthState(value), authUrl: url.href };
      })().finally(() => { signIn = null; });
      return signIn;
    }
    function setModel(model) {
      return settingsSerial(async () => {
        if (typeof model !== "string" || model.length > 200) {
          throw Object.assign(new Error("Choose an AI model from the signed-in session's list."), { code: "RESEARCH_MODEL_INVALID" });
        }
        let { selectedReasoningEffort } = await selectedSettings();
        if (model || selectedReasoningEffort) {
          const catalog = await getModels();
          const available = catalog.models.find(entry => entry.id === (model || catalog.defaultModel));
          if (!available) throw Object.assign(new Error("That AI model is unavailable in the signed-in session. Refresh the model list and choose again."),
            { code: "RESEARCH_MODEL_UNAVAILABLE" });
          if (!available.reasoningEfforts?.includes(selectedReasoningEffort)) selectedReasoningEffort = "";
        }
        // Store the pair together so a capture cannot combine preferences from two saves.
        await storage.set({ [MODEL_KEY]: model, [EFFORT_KEY]: selectedReasoningEffort });
        return { selectedModel: model, selectedReasoningEffort };
      });
    }
    function setReasoningEffort(reasoningEffort) {
      return settingsSerial(async () => {
        if (typeof reasoningEffort !== "string" || reasoningEffort.length > 100) {
          throw Object.assign(new Error("Choose a reasoning level from the selected model's list."), { code: "RESEARCH_EFFORT_INVALID" });
        }
        const { selectedModel } = await selectedSettings();
        if (reasoningEffort) {
          const catalog = await getModels();
          const available = catalog.models.find(entry => entry.id === (selectedModel || catalog.defaultModel));
          if (!available?.reasoningEfforts?.includes(reasoningEffort)) {
            throw Object.assign(new Error("That reasoning level is unavailable for the selected model. Refresh the models and choose a supported level."),
              { code: "RESEARCH_EFFORT_UNAVAILABLE" });
          }
        }
        await storage.set({ [MODEL_KEY]: selectedModel, [EFFORT_KEY]: reasoningEffort });
        return { selectedModel, selectedReasoningEffort: reasoningEffort };
      });
    }
    function submission(record) {
      return { requestId: record.requestId, job: publicJob(record.job), ...(record.model ? { model: record.model } : {}),
        ...(record.reasoningEffort ? { reasoningEffort: record.reasoningEffort } : {}),
        ...(record.profileRouting?.version === 2 && record.profileRouting.region === "us"
          ? { profileSelectionContext: JobProfileRouting.validateContext(record.profileRouting) } : {}) };
    }
    function freezeAcceptedSettings(record, response) {
      if (!record.model && typeof response?.model === "string" && response.model) record.model = response.model;
      if (!record.reasoningEffort && typeof response?.reasoningEffort === "string" && response.reasoningEffort) record.reasoningEffort = response.reasoningEffort;
    }
    function publicJob(job) {
      return Object.fromEntries(["company", "title", "description", "applyUrl", "sourceUrl", "jobId", "isEasyApply", "workplaceType", "posterName", "applicationsClosed", "selectedRegion", "selectedRegionSource", "profileRoutingVersion"]
        .map((name) => [name, job[name]]).filter(([, value]) => value !== undefined));
    }
    async function notSaved(record, details) {
      const summary = { stage: details.stage, status: details.status || record.state, reason: details.reason,
        willRetry: details.willRetry === true,
        ...(details.research?.retryCount ? { retryCount: details.research.retryCount, retryAt: details.research.retryAt } : {}),
        ...(details.error ? { error: { code: details.error.code, message: details.error.message } } : {}) };
      if (JSON.stringify(record.notSaved) === JSON.stringify(summary)) return;
      record.notSaved = summary;
      try { await onNotSaved(record, { ...summary, ...(details.research ? { research: details.research } : {}) }); }
      catch { /* Reporting cannot change research or save outcomes. */ }
    }
    function verificationFailure(record, response, verifiedAt) {
      if (response.state === "failed") return { stage: "research", reason: response.error || "Research failed without a verified MCP result.", code: "RESEARCH_FAILED" };
      if (response.result?.decision === "skip") return { stage: "ai-decision", reason: response.result.reason || response.result.role?.reason || "AI decided to skip this job without providing a reason.", code: "AI_SKIP" };
      if (!Number.isFinite(verifiedAt) || Date.now() - verifiedAt >= 60 * 60 * 1000 || verifiedAt > Date.now() + 60_000) {
        return { stage: "verification", reason: "Research completion time is missing, invalid or older than one hour. Nothing was saved.", code: "RESEARCH_RESULT_EXPIRED" };
      }
      if (JobCapturePolicy.key(response.result?.company) !== JobCapturePolicy.key(record.job.company) ||
        JobCapturePolicy.key(response.result?.title) !== JobCapturePolicy.key(record.job.title)) {
        return { stage: "verification", reason: "Research findings do not match the captured company and role.", code: "RESEARCH_IDENTITY_MISMATCH" };
      }
      if (!JobCapturePolicy.verifiedRole(record.job, response.result)) return { stage: "role-verification", reason: "Skipped: software engineering role not confirmed.", code: "ROLE_EVIDENCE_INVALID" };
      if (!JobCapturePolicy.verifiedRemote(record.job, response.result)) {
        return { stage: "remote-verification", reason: "Skipped: fully remote work not confirmed.", code: "REMOTE_EVIDENCE_INVALID" };
      }
      return { stage: "application-verification", reason: "Skipped: no verified apply link or email.", code: "APPLICATION_EVIDENCE_INVALID" };
    }
    async function start(job, { profile = "", tabId = null, collectionRunId } = {}) {
      const roleSkipReason = JobCapturePolicy.roleSkipReason(job);
      if (roleSkipReason) return { status: "skipped", reason: roleSkipReason };
      const generation = recoveryGeneration;
      if (clearing) throw cancelled();
      // Freeze the pair in preference-call order, before filesystem preflight
      // yields and a later UI change can replace the capture's choices.
      const settings = await settingsSerial(selectedSettings);
      const state = await sheetClient.getStatus();
      const region = JobProfileRouting.jobRegion(job);
      if (!state.configured) throw new Error("Choose your ApplicantAlly data folder before researching jobs.");
      if (JobCapturePolicy.sourceSite(job.sourceUrl) === "jobright" &&
        (region !== "us" || job.selectedRegionSource !== "search-control"))
        throw new Error("Select United States in Jobright's search country filter, then reopen the job before saving.");
      const capturedJob = { ...job, ...(region ? { selectedRegion: region, profileRoutingVersion: JobProfileRouting.VERSION } : {}),
        ...(JobCapturePolicy.sourceSite(job.sourceUrl) === "jobright"
          ? { isEasyApply: job.isEasyApply !== false || !JobCapturePolicy.publicUrl(job.applyUrl) } : {}) };
      const profileContext = region === "us" ? JobProfileRouting.validateContext({ version: JobProfileRouting.VERSION,
        policy: JobProfileRouting.POLICY, asOf: new Date().toISOString().slice(0, 10),
        ...(typeof sheetClient.getProfileCandidates === "function" ? await sheetClient.getProfileCandidates()
          : (() => { throw Object.assign(new Error("The registered profile facts are unavailable. Update the tracker and reconnect ApplicantAlly’s folder."), { code: "PROFILE_CONTEXT_UNAVAILABLE" }); })()) }) : null;
      const routing = region ? JobProfileRouting.snapshot(capturedJob, await sheetClient.getOptions({ refresh: true }), profileContext) : null;
      const selection = routing && region !== "us" ? JobProfileRouting.choose(capturedJob, routing) : null;
      const admitted = await stateSerial(async () => {
        if (clearing || generation !== recoveryGeneration) throw cancelled();
        recoveryDestination = state.configured ? state.sheetUrl : null;
        const records = await storedRecords();
        if (clearing || generation !== recoveryGeneration) throw cancelled();
        const sourceIdentity = JobCapturePolicy.sourceSite(job.sourceUrl) === "jobright" ? `jobright:${job.jobId || job.sourceUrl}` : job.jobId || job.sourceUrl || "";
        const identity = JSON.stringify([sourceIdentity, job.company, job.title, job.description, state.sheetUrl, region ? "automatic" : profile, ...(region ? [region] : [])]);
        const existing = records.find((entry) => entry.identity === identity && !entry.terminal);
        if (existing) return { existing, result: { status: "researching", ...(existing.state === "requesting" ? { queued: true } : {}), requestId: existing.requestId, replayed: true, profile: existing.profile, profileRouting: existing.profileRouting } };
        if (records.filter((entry) => !entry.terminal).length >= MAX_PENDING) return { full: true };
        const record = { requestId: cryptoImpl.randomUUID(), identity, job: capturedJob, model: settings.selectedModel, reasoningEffort: settings.selectedReasoningEffort,
          profile: selection?.profile ?? (routing ? "" : profile), tabId, ...(collectionRunId ? { collectionRunId } : {}),
          ...(routing ? { profileRouting: routing } : {}), ...(selection ? { profileSelection: selection } : {}),
          sheetUrl: state.sheetUrl, createdAt: Date.now(), state: "requesting" };
        const active = records.filter((entry) => !entry.terminal || entry.saveClaim);
        const historyLimit = Math.max(0, 199 - active.length);
        const history = historyLimit ? records.filter((entry) => entry.terminal && !entry.saveClaim && Date.now() - entry.createdAt < MAX_AGE).slice(-historyLimit) : [];
        const next = [...history, ...active, record];
        await persist(next);
        if (clearing || generation !== recoveryGeneration) throw cancelled();
        return { record, result: { status: "researching", queued: true, requestId: record.requestId,
          profile: record.profile, profileRouting: record.profileRouting } };
      });
      if (clearing || generation !== recoveryGeneration) throw cancelled();
      if (admitted.full) {
        void poll().catch(() => {});
        throw Object.assign(new Error("The job queue is full. The tracker is checking for completed research and pending saves. Try again when a slot frees up."), { code: "RESEARCH_QUEUE_FULL" });
      }
      if (admitted.existing) return admitted.result;
      const busy = processingPending > 0;
      const processing = serial(() => submit(admitted.record.requestId, generation));
      if (busy) { void processing.catch(() => {}); return admitted.result; }
      return processing;
    }
    async function submit(requestId, generation) {
      if (generation !== recoveryGeneration) return { status: "skipped", reason: cancelled().message };
      const records = await read(), record = records.find(entry => entry.requestId === requestId);
      if (!record || record.terminal) return { status: "skipped", reason: "The research request is no longer queued." };
      if (record.state !== "requesting") return { status: "researching", requestId, replayed: true, profile: record.profile, profileRouting: record.profileRouting };
      const state = await sheetClient.getStatus();
      if (generation !== recoveryGeneration) return { status: "skipped", reason: cancelled().message };
      if (!state.configured || state.sheetUrl !== record.sheetUrl) {
        record.terminal = true; record.state = "cancelled";
        await write(records);
        await notSaved(record, { stage: "queue", reason: !state.configured ? "ApplicantAlly folder configuration was cleared."
          : "The ApplicantAlly destination changed after this job was captured." });
        return { status: "skipped", reason: "The original ApplicantAlly destination is no longer selected." };
      }
      if (record.profileSelection) await onProfileSelected(record, record.profileSelection);
      if (generation !== recoveryGeneration) return { status: "skipped", reason: cancelled().message };
      try {
        freezeAcceptedSettings(record, await request("", submission(record)));
        if (generation !== recoveryGeneration) return { status: "skipped", reason: cancelled().message };
        record.submittedToStandalone = true;
        record.state = "researching";
        await write(records);
      } catch (error) {
        if (generation !== recoveryGeneration || error.code === "RESEARCH_QUEUE_CANCELLED") return { status: "skipped", reason: cancelled().message };
        if (record.profileRouting?.version === 2 && error.status === 400 && /profile routing request is invalid|unrecognized.*profileSelectionContext/iu.test(error.message || "")) {
          error.code = "RESEARCH_PROFILE_POLICY_UNSUPPORTED";
          error.message = "The running research helper uses the old profile criteria. Restart the updated research helper, then retry this capture.";
        }
        if (error.retryableResearch) {
          await notSaved(record, { stage: "submission", status: "pending", reason: error.message, error, willRetry: true });
          await write(records);
          return { status: "researching", queued: true, requestId: record.requestId, profile: record.profile, profileRouting: record.profileRouting };
        }
        if (error.status) { record.terminal = true; record.state = "failed"; await write(records); }
        await notSaved(record, { stage: "submission", status: record.terminal ? "failed" : "pending", reason: error.message, error, willRetry: !record.terminal });
        error.notSavedReported = true;
        throw error;
      }
      return { status: "researching", requestId: record.requestId, profile: record.profile, profileRouting: record.profileRouting };
    }
    async function reconcileStorageRecovery(records, state, generation) {
      const reconciliation = { responses: new Map(), outage: null }, now = Date.now();
      recoveryClientAvailable = false;
      if (!state.configured || generation !== recoveryGeneration) return reconciliation;
      const eligible = records.filter(record => recoveryEligible(record, state.sheetUrl, now));
      if (!eligible.length) return reconciliation;
      // Terminal history must not create a new authentication identity or submit
      // work. Only this original client's explicitly repaired worker record can
      // reopen a failure; ordinary failures remain terminal.
      const key = (await storage.get(CLIENT_KEY))[CLIENT_KEY];
      if (!/^[a-f0-9]{64}$/u.test(key || "")) return reconciliation;
      recoveryClientAvailable = true;
      const candidates = eligible.filter(record => !lastRecoveryProbe(record, now) || now - lastRecoveryProbe(record, now) >= RECOVERY_PROBE_INTERVAL)
        .sort((a, b) => lastRecoveryProbe(a, now) - lastRecoveryProbe(b, now) || b.createdAt - a.createdAt).slice(0, RECOVERY_PROBE_LIMIT);
      const deadline = Date.now() + RECOVERY_PROBE_TIMEOUT;
      for (const record of candidates) {
        const remaining = deadline - Date.now();
        if (remaining <= 0 || generation !== recoveryGeneration) break;
        // Persist the cursor so a suspended extension worker cannot keep
        // checking only the newest three failures on every five-minute alarm.
        record.recoveryCheckedAt = now;
        await write(records);
        const timeoutMs = deadline - Date.now();
        if (timeoutMs <= 0 || generation !== recoveryGeneration) break;
        let response;
        try {
          response = await request(`/${encodeURIComponent(record.requestId)}`, undefined, { timeoutMs, existingClientKey: key });
        } catch (error) {
          if (error.retryableResearch) { reconciliation.outage = error; break; }
          continue;
        }
        if (generation !== recoveryGeneration || response?.requestId !== record.requestId ||
          (response.recoverableStorageFailure !== true && response.recoverableResearchFailure !== true) ||
          !["queued", "researching", "completed"].includes(response.state)) continue;
        const current = await sheetClient.getStatus();
        if (generation !== recoveryGeneration) continue;
        recoveryDestination = current.configured ? current.sheetUrl : null;
        if (!current.configured || current.sheetUrl !== record.sheetUrl || Date.now() - record.createdAt >= MAX_AGE) continue;
        record.terminal = false;
        record.state = "researching";
        await notSaved(record, { stage: "research", status: "pending", willRetry: true, research: response,
          reason: response.recoverableStorageFailure === true ? "Research storage was repaired. This job is retrying its original research request."
            : "The interrupted research request was recovered. This job is retrying its original research request." });
        await write(records);
        reconciliation.responses.set(record.requestId, response);
      }
      return reconciliation;
    }
    function poll() {
      if (polling) return polling;
      const recoveryAtStart = recoveryGeneration;
      const operation = serial(async () => {
        if (clearing || recoveryAtStart !== recoveryGeneration) return;
        const records = await read();
        // Saved terminal records still owe an ACK if the worker went offline
        // after close. Retrying it must never repeat or reverse their save.
        for (const record of records) {
          if (record.saveCancelled && record.saveClaim) await cancelSaveClaim(record, records);
          else if (record.saveClaim?.phase === "settle") await settleSaveClaim(record, records);
        }
        const state = await sheetClient.getStatus();
        recoveryDestination = state.configured ? state.sheetUrl : null;
        const { responses: recoveredResponses, outage: recoveryOutage } = await reconcileStorageRecovery(records, state, recoveryAtStart);
        const pending = records.filter(entry => !entry.terminal);
        let workerQueueFull = false;
        for (const record of [...pending.filter(entry => entry.state !== "requesting"), ...pending.filter(entry => entry.state === "requesting")]) {
          if (recoveredResponses.has(record.requestId) && recoveryAtStart !== recoveryGeneration) {
            record.terminal = true; record.state = "cancelled";
            await notSaved(record, { stage: "queue", reason: "Pending research was cleared by the user." });
            continue;
          }
          if (record.saveClaim?.phase === "settle") continue;
          const roleSkipReason = JobCapturePolicy.roleSkipReason(record.job);
          if (roleSkipReason) {
            if (record.saveClaim) await cancelSaveClaim(record, records);
            record.terminal = true; record.state = "skipped";
            await notSaved(record, { stage: "local-policy", reason: roleSkipReason });
            await write(records);
            await onOutcome(record, roleSkipReason);
            continue;
          }
          if (!state.configured || state.sheetUrl !== record.sheetUrl || (!record.saveClaim && Date.now() - record.createdAt > MAX_AGE)) {
            if (record.saveClaim) await cancelSaveClaim(record, records);
            record.terminal = true; record.state = "cancelled";
            await notSaved(record, { stage: "queue", reason: !state.configured ? "ApplicantAlly folder configuration was cleared."
              : state.sheetUrl !== record.sheetUrl ? "The ApplicantAlly destination changed after this job was captured."
              : "The research request expired after 24 hours." });
            continue;
          }
          let response, submitting = false;
          try {
            if (recoveredResponses.has(record.requestId)) response = recoveredResponses.get(record.requestId);
            else if (["acquiring", "writing"].includes(record.saveClaim?.phase) && record.saveResearch) response = record.saveResearch;
            else {
              if (recoveryOutage) throw recoveryOutage;
              if (record.state === "requesting") {
                if (workerQueueFull) continue;
                submitting = true;
                freezeAcceptedSettings(record, await request("", submission(record)));
                submitting = false;
                record.submittedToStandalone = true;
                record.state = "researching";
              }
              response = await request(`/${encodeURIComponent(record.requestId)}`);
            }
          } catch (error) {
            // One outage must not hold the capture queue for 12 seconds per job.
            // The next alarm retries, retaining the original request IDs.
            if (error.retryableResearch) {
              await notSaved(record, { stage: "research", status: "pending", reason: error.message, error, willRetry: true });
              // A rejected submission does not prevent reading accepted work.
              if (submitting && error.status === 429) { workerQueueFull = true; continue; }
              break;
            }
            if (error.status === 404 && record.state === "researching" && !record.submittedToStandalone &&
                !record.saveClaim && !record.saveResearch) {
              record.state = "requesting";
              await notSaved(record, { stage: "research", status: "pending",
                reason: "Queued for the standalone research service after the tracker update.", willRetry: true });
              continue;
            }
            if (error.status === 404 || error.status === 409) {
              if (record.saveClaim) await cancelSaveClaim(record, records);
              record.terminal = true; record.state = "failed";
            }
            await notSaved(record, { stage: "research", status: record.terminal ? "failed" : "pending", reason: error.message, error, willRetry: !record.terminal });
            continue;
          }
          if (recoveryAtStart !== recoveryGeneration) return;
          record.submittedToStandalone = true;
          freezeAcceptedSettings(record, response);
          if (!["completed", "failed"].includes(response.state)) {
            if (response.error) await notSaved(record, { stage: "research", status: "pending", reason: response.error, research: response, willRetry: true });
            continue;
          }
          // Captures carry a persistent request ID. A lost local-store response
          // can be retried without inserting the job twice.
          record.terminal = !fileDestination(record.sheetUrl);
          record.state = response.state === "failed" ? "failed" : "skipped";
          await write(records);
          const verifiedAt = Date.parse(response.completedAt);
          const job = response.state === "completed" && Number.isFinite(verifiedAt) &&
            (record.saveClaim || Date.now() - verifiedAt < 60 * 60 * 1000) && verifiedAt <= Date.now() + 60_000
            ? JobCapturePolicy.verifiedJob(record.job, response.result) : null;
          if (!job) {
            if (record.saveClaim) {
              await cancelSaveClaim(record, records);
            }
            record.terminal = true;
            const failure = verificationFailure(record, response, verifiedAt);
            await notSaved(record, { ...failure, research: response, error: { code: failure.code, message: failure.reason } });
            await write(records);
            await onOutcome(record, failure.reason);
            continue;
          }
          try {
            // A reply can arrive after the selected folder changed or Clear
            // invalidated this processing generation. Recheck before a write.
            const current = await sheetClient.getStatus();
            if (recoveryAtStart !== recoveryGeneration) return;
            if (!current.configured || current.sheetUrl !== record.sheetUrl) {
              if (record.saveClaim) await cancelSaveClaim(record, records);
              record.terminal = true; record.state = "cancelled";
              await write(records);
              await notSaved(record, { stage: "queue", reason: !current.configured ? "ApplicantAlly folder configuration was cleared."
                : "The ApplicantAlly destination changed after this job was captured." });
              continue;
            }
            if (record.profileRouting && !record.profileSelection) {
              record.profileSelection = JobProfileRouting.choose(record.job, record.profileRouting, response.result?.experience, response.result?.role, response.result?.profileSelection);
              record.profile = record.profileSelection.profile;
              await write(records);
              await onProfileSelected(record, record.profileSelection);
            }
            // Old queued captures may contain the retired Kevin-to-Trash flag.
            // Every capture now saves through the normal Pending creation path.
            if (Object.hasOwn(record, "saveTrashed") || Object.hasOwn(record.profileSelection || {}, "trashed")) {
              delete record.saveTrashed;
              if (record.profileSelection) delete record.profileSelection.trashed;
              await write(records);
            }
            if (await bannedCompanies.has(job.company)) throw Object.assign(new Error("Skipped: company is banned."), { code: "BANNED_COMPANY" });
            if (record.profileRouting?.version === 2 && record.profileRouting.region === "us") {
              const fresh = await sheetClient.getProfileCandidates();
              const identity = context => JSON.stringify([context.candidates.map(p => [p.profileId, p.revision]).sort((a, b) => a[0].localeCompare(b[0])),
                context.unavailable.map(p => p.profileId).sort()]);
              if (identity(fresh) !== identity(record.profileRouting)) {
                if (record.saveClaim) record.profileContextChanged = true;
                else throw Object.assign(new Error("The enabled registered profiles changed after research. Retry this capture using their current facts."), { code: "PROFILE_CONTEXT_CHANGED" });
              }
            }
            // Profile evidence stays in the durable research record; Info is
            // reserved for the job's application details and existing notes.
            if (recoveryAtStart !== recoveryGeneration) return;
            const result = await saveJob(record, job, records, response);
            if (recoveryAtStart !== recoveryGeneration) return;
            try { await onSaved(job.company); } catch { /* Post-save UI updates cannot reverse a confirmed file save. */ }
            try { await onOutcome(record, record.profileSelection?.unresolved ? `Saved to ApplicantAlly. Profile unresolved: ${record.profileSelection.reason}` : "Saved to ApplicantAlly.", result); } catch { /* Reporting and notifications remain independent of saving. */ }
          } catch (error) {
            if (error.saveStatePersistence) throw error;
            if (error.saveCoordination || error.code === "LOCAL_STORE_UNAVAILABLE") {
              record.terminal = false;
              record.state = "waiting-save";
              await notSaved(record, { stage: error.saveCoordination ? "save-coordination" : "save", status: "pending", reason: error.message, error, research: response, willRetry: true });
              await write(records);
              await settleSaveClaim(record, records);
              continue;
            }
            if (record.saveClaim && record.saveClaim.phase !== "settle") await cancelSaveClaim(record, records);
            record.terminal = true;
            record.state = error.code === "TRACKER_SAVE_UNCONFIRMED" ? "save-unconfirmed" : "failed";
            await write(records);
            await settleSaveClaim(record, records);
            await notSaved(record, { stage: /^PROFILE_/u.test(error.code || "") ? "profile-selection" : "save", reason: error.message, error, research: response });
            await onOutcome(record, error.code === "BANNED_COMPANY" ? error.message
              : error.code === "TRACKER_SAVE_UNCONFIRMED" ? "Save not confirmed. Check ApplicantAlly."
              : /^PROFILE_ROUTING_/u.test(error.code || "") ? error.message
              : "Could not save to ApplicantAlly.");
          }
        }
        await write(records);
      }).catch(error => { if (error.code !== "RESEARCH_QUEUE_CANCELLED") throw error; });
      const result = operation.finally(() => { if (polling === result) polling = null; });
      polling = result;
      return result;
    }
    function clear() {
      if (clearOperation) return clearOperation;
      recoveryGeneration++; clearing = true; recoveryDestination = null; recoveryClientAvailable = false;
      clearOperation = serial(async () => {
        const records = await read();
        for (const record of records) if (record.saveClaim?.phase === "settle") await settleSaveClaim(record, records);
        for (const record of records.filter(entry => !entry.terminal)) {
          if (record.saveClaim) await cancelSaveClaim(record, records);
          record.state = "cancelled";
          await notSaved(record, { stage: "queue", reason: "Pending research was cleared by the user." });
        }
        const retained = records.filter(record => record.saveClaim);
        if (retained.length) { records.splice(0, records.length, ...retained); await write(records); }
        else await stateSerial(async () => { await storage.remove(STORAGE_KEY); await alarms.clear(ALARM); });
      }).finally(() => { clearing = false; clearOperation = null; });
      return clearOperation;
    }
    return { start, poll, clear, getModels, setModel, setReasoningEffort, startWorker, getAuth, startSignIn };
  }
  root.JobResearchClient = Object.freeze({ create, ALARM });
})(typeof globalThis === "undefined" ? this : globalThis);
