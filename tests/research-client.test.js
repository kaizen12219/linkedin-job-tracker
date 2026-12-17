const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const crypto = require("node:crypto").webcrypto;
const clone = (value) => structuredClone(value);
const duties = "Develop and maintain software services and automated tests.";
const role = { eligible: true, category: "software-development", evidence: duties };
const job = { company: "Mews", title: "Product Builder - Fintech", description: `${duties} This role is fully remote. Apply to hiring@mews.com.`, workplaceType: "remote", isEasyApply: true,
  sourceUrl: "https://www.linkedin.com/jobs/view/123", applyUrl: "https://www.linkedin.com/jobs/view/123", jobId: "123", privateKey: "do-not-send", profile: "do-not-send" };
const result = { decision: "save", company: job.company, title: job.title, role, application: { url: "https://mews.com/careers/jobs/123", company: job.company, title: job.title, applicationsOpen: true, free: true, evidence: "Open application form observed with submit button." } };
const modelCatalog = { models: [{ id: "session-model-alpha", name: "Research Alpha" }, { id: "session-model-beta", name: "Research Beta" }], defaultModel: "session-model-alpha" };
const profileFacts = [
  { profileId: "kevin", label: "Kevin Lee", revision: "a".repeat(64), facts: [{ id: "work:0", type: "employment", title: "Software Engineer", company: "Software Company", dateRange: "January 2010 - Present" }] },
  { profileId: "jagjeet", label: "Jagjeet Wani", revision: "b".repeat(64), facts: [{ id: "work:0", type: "employment", title: "Software Engineer", company: "Software Company", dateRange: "January 2022 - Present" }] },
  { profileId: "miles-m-lacy", label: "Miles Lacy", revision: "c".repeat(64), facts: [{ id: "work:0", type: "employment", title: "Senior Data Engineer", company: "Data Company", dateRange: "January 2008 - Present" }] }
];
function profileChoice(profileId, reason = "Closest documented work history to this job's engineering scope.") {
  const profile = profileFacts.find(value => value.profileId === profileId);
  return { profileId, profileRevision: profile?.revision ?? null, reason, evidenceFactIds: profile ? ["work:0"] : [] };
}
test("pending old-service research is replayed once on the standalone service with its frozen settings", async () => {
  const old = harness({ acceptedSettings: { model: "gpt-test", reasoningEffort: "high" } });
  await old.client.start(job);
  const record = old.stored.jobTrackerResearchV1[0];
  delete record.submittedToStandalone;
  const requestId = record.requestId;
  const migrated = harness({ stored: clone(old.stored), getStatus: 404 });
  await migrated.client.poll();
  assert.equal(migrated.stored.jobTrackerResearchV1[0].state, "requesting");
  await migrated.client.poll();
  const attempts = migrated.calls.filter(call => call.options.method === "POST");
  assert.equal(attempts.length, 1);
  const replay = JSON.parse(attempts[0].options.body);
  assert.equal(replay.requestId, requestId);
  assert.equal(replay.model, record.model || undefined);
  assert.equal(replay.reasoningEffort, record.reasoningEffort || undefined);
  assert.equal(migrated.stored.jobTrackerResearchV1[0].state, "failed");
});

function legacyProfileRouting(record) {
  record.profileRouting = { version: 1, region: "us", profiles: { kevin: "kevin", jagjeet: "jagjeet" } };
  record.job.profileRoutingVersion = 1;
}
function harness({ stored = {}, saveError = null, failPostOnce = false, networkError = null, postStatus = 202,
  postJsonError = null, failClientKeyWrite = false, beforeClientKeyWrite = null, beforeResearchRead = null,
  failResearchWriteAt = null, beforeResearchWrite = null, beforeStatus = null,
  catalog = modelCatalog, catalogError = null, nativeMessaging, acceptedSettings = {}, postReply = null, reportError = null, afterSaveError = null,
  authState = { state: "signed_out" }, signInReply = null, authHttpStatus = 200, beforeAuthLogin = null, workerService = null,
  destination = "https://docs.google.com/spreadsheets/d/aaa/edit#gid=1", coordinator = null, saveImpl = null,
  profiles = ["kevin", "jagjeet", "miles-m-lacy", "jose-ibero-2page", "michal-stefanow-2page"], profileCandidates = null, getResponse = null, getStatus = 200, clock = null } = {}) {
  const calls = [], saves = [], outcomes = [], remembered = [], alarmCalls = [], reports = [];
  let researchWrites = 0;
  let state = { configured: true, sheetUrl: destination };
  let response = { state: "completed", completedAt: new Date().toISOString(), result };
  let banned = false;
  const storage = { async get(key) {
    const names = Array.isArray(key) ? key : [key];
    if (names.includes("jobTrackerResearchV1") && beforeResearchRead) await beforeResearchRead();
    return Object.fromEntries(names.map(name => [name, clone(stored[name])]));
  }, async set(values) {
    if (Object.hasOwn(values, "jobTrackerResearchClientV1") && beforeClientKeyWrite) await beforeClientKeyWrite();
    if (failClientKeyWrite && Object.hasOwn(values, "jobTrackerResearchClientV1")) throw new Error("Browser client key storage write failed.");
    if (Object.hasOwn(values, "jobTrackerResearchV1")) {
      researchWrites++;
      if (beforeResearchWrite) await beforeResearchWrite(values.jobTrackerResearchV1, researchWrites);
      if (researchWrites === failResearchWriteAt) throw new Error("Research storage write failed.");
    }
    Object.assign(stored, clone(values));
  }, async remove(key) { delete stored[key]; } };
  const scheduled = new Map();
  const alarms = {
    async get(name) { return scheduled.get(name); },
    async create(name, options) { scheduled.set(name, clone(options)); alarmCalls.push({ name, options: clone(options) }); },
    async clear(name) { scheduled.delete(name); alarmCalls.push({ name, cleared: true }); }
  };
  const fetchImpl = async (url, options) => {
    calls.push({ url, options: { ...options, signal: undefined } });
    if (networkError) throw networkError;
    if (url === "http://127.0.0.1:8789/") return { ok: true, json: async () => clone(workerService) };
    if (url.endsWith("/auth") || url.endsWith("/auth/login")) {
      if (url.endsWith("/auth/login") && beforeAuthLogin) await beforeAuthLogin();
      return { ok: authHttpStatus < 400, status: authHttpStatus,
        json: async () => clone(authHttpStatus >= 400 ? { error: "private-account-data" } : url.endsWith("/auth/login") ? signInReply : authState) };
    }
    if (url.endsWith("/save-claim")) {
      if (!coordinator) return { ok: false, status: 404, json: async () => ({ error: "Save coordination route unavailable." }) };
      return { ok: true, json: async () => coordinator(url, clone(options), clone(response)) };
    }
    if (url.endsWith("/models")) {
      if (catalogError) throw catalogError;
      return { ok: true, json: async () => clone(catalog) };
    }
    if (options.method === "POST") {
      if (postReply) await postReply(url, options);
      if (failPostOnce) { failPostOnce = false; throw new Error("connection lost"); }
      if (postStatus >= 400) return { ok: false, status: postStatus, json: async () => {
        if (postJsonError) throw postJsonError;
        return { error: "Research service rejected the request." };
      } };
      return { ok: true, json: async () => ({ state: "researching", ...acceptedSettings }) };
    }
    return { ok: getStatus < 400, status: getStatus, json: async () => clone(getResponse ? await getResponse(url, options) : response) };
  };
  const sheetClient = { async getStatus() { if (beforeStatus) await beforeStatus(); return clone(state); }, async getOptions() { return { profiles: clone(profiles) }; },
    async getProfileCandidates() { return clone(profileCandidates ?? { candidates: profileFacts.filter(candidate => profiles.includes(candidate.profileId)), unavailable: [] }); },
    async saveJob(data, options) { saves.push(clone({ data, options })); if (saveError) throw saveError; return saveImpl ? saveImpl(data, options, stored) : { status: "inserted" }; } };
  const ClockDate = clock ? class extends Date { constructor(...args) { super(...(args.length ? args : [clock()])); } static now() { return clock(); } } : Date;
  const context = vm.createContext({ URL, AbortSignal, Uint8Array, Date: ClockDate, fetch: fetchImpl, crypto, chrome: { storage: { local: storage }, alarms, runtime: { id: "stable-id" } } });
  for (const name of ["capture-policy", "profile-routing", "research-client"]) vm.runInContext(fs.readFileSync(require.resolve(`../src/${name}.js`), "utf8"), context);
  const client = context.JobResearchClient.create({ storage, fetchImpl, cryptoImpl: crypto, alarms, extensionId: "stable-id", sheetClient, nativeMessaging,
    bannedCompanies: { async has() { return banned; } }, onSaved: async (company) => { remembered.push(company); if (afterSaveError) throw afterSaveError; },
    onNotSaved: async (record, details) => { reports.push(clone({ record, details })); if (reportError) throw reportError; },
    onOutcome: async (_record, message) => outcomes.push(message) });
  return { client, stored, calls, saves, outcomes, remembered, alarmCalls, reports, setResponse(value) { response = value; },
    setProfiles(value) { profiles = value; }, setProfileCandidates(value) { profileCandidates = value; },
    setNetworkError(value) { networkError = value; }, setWorkerService(value) { workerService = value; }, changeSheet() { state.sheetUrl += "different"; }, disconnect() { state.configured = false; }, ban() { banned = true; } };
}

const FILE_DESTINATION = "applicantally-file:00000000-0000-0000-0000-000000000001";

test("new captures leave the existing research alarm scheduled", async () => {
  const h = harness();
  await h.client.start(job);
  await h.client.start({ ...job, jobId: "124", sourceUrl: "https://www.linkedin.com/jobs/view/124" });
  assert.equal(h.alarmCalls.filter(call => call.options?.periodInMinutes === 0.5).length, 1);
});

test("a full worker queue cannot starve saves for accepted jobs", async () => {
  const starting = harness();
  await starting.client.start(job);
  const accepted = starting.stored.jobTrackerResearchV1[0];
  const stored = clone(starting.stored);
  const waiting = { ...accepted, state: "requesting", submittedToStandalone: false, requestId: crypto.randomUUID() };
  stored.jobTrackerResearchV1.unshift(waiting, { ...waiting, requestId: crypto.randomUUID() });
  const h = harness({ stored, postStatus: 429 });
  await h.client.poll();
  assert.equal(h.saves.length, 1);
  assert.equal(h.stored.jobTrackerResearchV1.find(record => record.requestId === accepted.requestId).state, "saved");
  assert.equal(h.stored.jobTrackerResearchV1.filter(record => record.state === "requesting" && !record.terminal).length, 2);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
});

test("a full browser queue immediately checks for completed work", async () => {
  const starting = harness();
  await starting.client.start(job);
  const accepted = starting.stored.jobTrackerResearchV1[0];
  const stored = clone(starting.stored);
  stored.jobTrackerResearchV1 = Array.from({ length: 100 }, (_, index) => ({
    ...accepted, identity: String(index), requestId: crypto.randomUUID()
  }));
  const h = harness({ stored });
  await assert.rejects(h.client.start(job), { code: "RESEARCH_QUEUE_FULL" });
  assert.ok(h.stored.jobTrackerResearchV1.length === 100);
  await h.client.poll();
  assert.equal(h.stored.jobTrackerResearchV1.filter(record => !record.terminal).length, 0);
});

test("auth status is whitelisted and never polls, saves or changes research settings", async () => {
  const stored = { jobTrackerResearchModelV1: "chosen-model", jobTrackerResearchV1: [{ requestId: "existing-job", state: "researching" }] };
  const h = harness({ stored, authState: { state: "pending", expiresAt: "2026-10-23T15:00:00Z", authUrl: "private-url", account: { email: "private" }, accessToken: "private" } });
  assert.deepEqual(clone(await h.client.getAuth()), { state: "pending", expiresAt: "2026-10-23T15:00:00Z" });
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].options.method, "GET");
  assert.equal(stored.jobTrackerResearchModelV1, "chosen-model"); assert.equal(stored.jobTrackerResearchV1[0].state, "researching");
  assert.equal(h.saves.length, 0); assert.equal(h.alarmCalls.length, 0);
});

test("explicit sign-in coalesces concurrent clicks and returns only the official login page", async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const authUrl = "https://auth.openai.com/oauth/authorize?state=test";
  const h = harness({ signInReply: { state: "pending", authUrl, loginId: "private", account: "private" }, beforeAuthLogin: () => waiting });
  const first = h.client.startSignIn(), second = h.client.startSignIn();
  assert.equal(first, second); release();
  assert.deepEqual(clone(await first), { state: "pending", authUrl });
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].options.body, "{}");
  assert.equal(h.calls[0].options.redirect, "error"); assert.equal(h.calls[0].options.cache, "no-store");
  assert.equal(h.saves.length, 0); assert.equal(h.stored.jobTrackerResearchV1, undefined);
});

test("sign-in rejects untrusted URLs and unexpected states without creating research", async () => {
  for (const authUrl of ["http://auth.openai.com/oauth/authorize", "https://auth.openai.com.evil.test/", "https://evil.test/", "javascript:alert(1)", "https://user@auth.openai.com/", "https://auth.openai.com:444/", "https://chatgpt.com/#token", "not a URL"]) {
    const h = harness({ signInReply: { state: "pending", authUrl } });
    await assert.rejects(h.client.startSignIn(), error => error.code === "RESEARCH_AUTH_URL_INVALID");
    assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0);
  }
  for (const state of ["researching", null, "completed"]) {
    const h = harness({ authState: { state } });
    await assert.rejects(h.client.getAuth(), error => error.code === "RESEARCH_AUTH_INVALID");
  }
  const h = harness({ signInReply: { state: "signed_in", authUrl: "https://evil.test/", accessToken: "private" } });
  assert.deepEqual(clone(await h.client.startSignIn()), { state: "signed_in" });
});

test("auth errors are actionable and do not echo server account details", async () => {
  for (const authHttpStatus of [404, 409, 500]) {
    const h = harness({ authHttpStatus });
    await assert.rejects(h.client.startSignIn(), error => !error.message.includes("private-account-data") &&
      (authHttpStatus === 404 ? error.code === "RESEARCH_AUTH_UPDATE_REQUIRED" : authHttpStatus === 409 ? /another browser profile/u.test(error.message) : /could not connect/u.test(error.message)));
    assert.equal(h.calls.length, 1);
  }
  const h = harness({ networkError: new Error("private-network-detail") });
  await assert.rejects(h.client.getAuth(), /Sign in with ChatGPT to reconnect/u);
});

test("explicit sign-in recovers an offline worker once and shares concurrent clicks", async () => {
  let launches = 0;
  const authUrl = "https://auth.openai.com/oauth/authorize?state=recovered";
  const h = harness({ networkError: new Error("connection refused"),
    stored: { jobTrackerResearchModelV1: "chosen-model", jobTrackerResearchEffortV1: "high" },
    signInReply: { state: "pending", authUrl, accessToken: "private-token" },
    nativeMessaging: async () => {
      launches++;
      h.setNetworkError(null);
      return { ok: true, status: "ready" };
    } });
  const first = h.client.startSignIn(), second = h.client.startSignIn();
  assert.equal(first, second);
  assert.deepEqual(clone(await first), { state: "pending", authUrl });
  assert.equal(launches, 1);
  assert.equal(h.calls.filter(call => call.url.endsWith("/auth/login")).length, 2);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 2);
  assert.equal(h.stored.jobTrackerResearchModelV1, "chosen-model");
  assert.equal(h.stored.jobTrackerResearchEffortV1, "high");
  assert.equal((h.stored.jobTrackerResearchV1 || []).length, 0);
  assert.equal(h.saves.length, 0);
});

test("offline sign-in retains the startup diagnosis without looping or retrying login", async () => {
  let launches = 0;
  const h = harness({ networkError: new Error("offline"), nativeMessaging: async () => {
    launches++;
    throw new Error("Native host has exited.");
  } });
  await assert.rejects(h.client.startSignIn(), error => error.code === "RESEARCH_HELPER_FAILED" &&
    /install-research-helper\.cmd/u.test(error.message) && !/Reload the extension/u.test(error.message));
  assert.equal(launches, 1);
  assert.equal(h.calls.filter(call => call.url.endsWith("/auth/login")).length, 1);
  assert.equal(h.saves.length, 0);
});

test("sign-in recovery is bounded when the starter responds but the service stays offline", async () => {
  let launches = 0;
  const h = harness({ networkError: new Error("offline"), nativeMessaging: async () => {
    launches++;
    return { ok: true, status: "ready" };
  } });
  await assert.rejects(h.client.startSignIn(), error => error.code === "RESEARCH_UNAVAILABLE");
  assert.equal(launches, 1);
  assert.equal(h.calls.filter(call => call.url.endsWith("/auth/login")).length, 2);
  assert.equal((h.stored.jobTrackerResearchV1 || []).length, 0);
});

function saveCoordinator() {
  const claims = new Map(), calls = [];
  const service = async (url, options, response) => {
    const body = JSON.parse(options.body), requestId = url.split("/").at(-2), owner = options.headers["X-Job-Tracker-Client"];
    calls.push({ ...body, requestId, owner });
    if (body.action === "settle") {
      if (service.failSettle) throw new Error("The worker stopped before acknowledging settlement.");
      for (const [key, claim] of claims) if (claim.requestId === requestId && claim.owner === owner && claim.destination === body.destination && claim.token === body.token) claims.delete(key);
      return { settled: true };
    }
    if (service.failAcquire) throw new Error("Save coordination is offline.");
    if (service.busy) return { acquired: false, code: "SAVE_COORDINATION_BUSY", message: "Another browser is saving this company." };
    const key = JSON.stringify([body.destination, response.result.company.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US")]);
    const claim = claims.get(key);
    if (claim && (claim.requestId !== requestId || claim.owner !== owner)) return { acquired: false, code: "SAVE_COORDINATION_BUSY", message: "Another browser is saving this company." };
    if (!claim) claims.set(key, { requestId, owner, destination: body.destination, token: crypto.randomUUID() });
    return { acquired: true, token: claims.get(key).token };
  };
  return Object.assign(service, { claims, calls, failAcquire: false, failSettle: false, busy: false });
}

test("independent browser clients serialize the same company, retain each profile and let different companies save", async () => {
  const coordinator = saveCoordinator(), inserted = new Map();
  let entered, release;
  const writing = new Promise(resolve => { entered = resolve; });
  const save = async (data, options, stored) => {
    const record = stored.jobTrackerResearchV1.find(item => item.requestId === options.requestId);
    assert.equal(record.terminal, false); assert.equal(record.state, "waiting-save"); assert.equal(record.saveClaim.phase, "writing");
    assert.equal(record.saveClaim.destination, FILE_DESTINATION); assert.equal(options.sheetUrl, FILE_DESTINATION);
    assert.equal(record.saveResearch.result.decision, "save");
    if (inserted.has(data.company)) throw Object.assign(new Error("This company already has a recorded job."), { code: "DUPLICATE_COMPANY" });
    inserted.set(data.company, { profile: options.profile, requestId: options.requestId });
    return { inserted: true };
  };
  const first = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: async (...args) => { entered(); await new Promise(resolve => { release = resolve; }); return save(...args); } });
  const second = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: save });
  await first.client.start(job, { profile: "kevin" }); await second.client.start(job, { profile: "jagjeet" });
  const firstPoll = first.client.poll(); await writing;
  await second.client.poll();
  assert.equal(second.saves.length, 0); assert.equal(second.stored.jobTrackerResearchV1[0].state, "waiting-save");
  assert.equal(second.reports.at(-1).details.error.code, "SAVE_COORDINATION_BUSY"); assert.equal(second.reports.at(-1).details.willRetry, true);
  const other = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: save });
  const otherJob = { ...job, company: "Another Company", jobId: "456" };
  other.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, company: otherJob.company, application: { ...result.application, company: otherJob.company } } });
  await other.client.start(otherJob, { profile: "jagjeet" }); await other.client.poll();
  assert.equal(other.stored.jobTrackerResearchV1[0].state, "saved"); assert.equal(coordinator.claims.size, 1);
  release(); await firstPoll; await second.client.poll();
  assert.equal(first.stored.jobTrackerResearchV1[0].state, "saved"); assert.equal(second.stored.jobTrackerResearchV1[0].state, "failed");
  assert.equal(second.reports.at(-1).details.error.code, "DUPLICATE_COMPANY");
  assert.deepEqual([...inserted].map(([company, entry]) => [company, entry.profile]).sort(), [["Another Company", "jagjeet"], ["Mews", "kevin"]]);
  assert.equal(coordinator.claims.size, 0);
});

test("busy, unavailable and missing save coordinators fail closed with pending failure reports", async () => {
  for (const scenario of ["busy", "offline", "missing"]) {
    const coordinator = scenario === "missing" ? null : saveCoordinator();
    if (coordinator) coordinator[scenario === "busy" ? "busy" : "failAcquire"] = true;
    const h = harness({ destination: FILE_DESTINATION, coordinator });
    await h.client.start(job); await h.client.poll();
    assert.equal(h.saves.length, 0, scenario); assert.equal(h.stored.jobTrackerResearchV1[0].terminal, false, scenario);
    assert.equal(h.stored.jobTrackerResearchV1[0].state, "waiting-save", scenario); assert.equal(h.reports.at(-1).details.willRetry, true, scenario);
    assert.equal(h.reports.at(-1).details.stage, "save-coordination", scenario);
    assert.equal(h.alarmCalls.at(-1).cleared, undefined, scenario);
  }
});

test("a confirmed save survives settlement outage and a restart only retries its ACK", async () => {
  const coordinator = saveCoordinator(); coordinator.failSettle = true;
  const first = harness({ destination: FILE_DESTINATION, coordinator });
  await first.client.start(job); await first.client.poll();
  const record = first.stored.jobTrackerResearchV1[0];
  assert.equal(record.state, "saved"); assert.equal(record.terminal, true); assert.equal(record.saveClaim.phase, "settle");
  assert.equal(first.reports.length, 0); assert.equal(coordinator.claims.size, 1);
  coordinator.failSettle = false;
  const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored }); await resumed.client.poll();
  assert.equal(resumed.saves.length, 0); assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "saved");
  assert.equal(resumed.stored.jobTrackerResearchV1[0].saveClaim, undefined); assert.equal(coordinator.claims.size, 0);
  assert.ok(resumed.calls.every(call => call.url.endsWith("/save-claim"))); assert.equal(resumed.alarmCalls.at(-1).cleared, true);
});

test("a crash after file close replays the same UUID and durable writing claim without fresh research", async () => {
  const coordinator = saveCoordinator(), files = new Map();
  const save = async (data, options) => { const replayed = files.has(options.requestId); if (!replayed) files.set(options.requestId, clone(data)); return { replayed }; };
  const first = harness({ destination: FILE_DESTINATION, coordinator, failResearchWriteAt: 6, saveImpl: save });
  const started = await first.client.start(job, { profile: "kevin" });
  await assert.rejects(first.client.poll(), /Research storage write failed/);
  const record = first.stored.jobTrackerResearchV1[0];
  assert.equal(record.state, "waiting-save"); assert.equal(record.terminal, false); assert.equal(record.saveClaim.phase, "writing");
  assert.equal(files.size, 1); assert.equal(coordinator.claims.size, 1);
  const originalToken = record.saveClaim.token;
  record.createdAt = Date.now() - 48 * 60 * 60 * 1000;
  record.saveResearch.completedAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored, saveImpl: save });
  await resumed.client.poll();
  assert.equal(resumed.saves[0].options.requestId, started.requestId); assert.equal(resumed.saves[0].options.profile, "kevin");
  assert.equal(resumed.saves[0].options.replayOnly, true);
  assert.equal(files.size, 1); assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "saved");
  assert.equal(coordinator.calls.filter(call => call.action === "settle").at(-1).token, originalToken);
  assert.ok(resumed.calls.every(call => call.url.endsWith("/save-claim")), "cached verified findings recover even after worker research pruning");
  assert.equal(coordinator.claims.size, 0);
});

test("a claim is never used before its writing intent is durably stored", async () => {
  const coordinator = saveCoordinator();
  const first = harness({ destination: FILE_DESTINATION, coordinator, failResearchWriteAt: 5 });
  await first.client.start(job); await assert.rejects(first.client.poll(), /Research storage write failed/);
  assert.equal(first.saves.length, 0); assert.equal(coordinator.claims.size, 1); assert.equal(first.stored.jobTrackerResearchV1[0].terminal, false);
  const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored }); await resumed.client.poll();
  assert.equal(resumed.saves.length, 1); assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "saved"); assert.equal(coordinator.claims.size, 0);
});

test("filesystem rejection is settled and released after abort before another browser can proceed", async () => {
  const coordinator = saveCoordinator(); let aborted = false;
  const h = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: async () => {
    aborted = true; throw Object.assign(new Error("The job file could not be saved."), { code: "LOCAL_STORE_UNAVAILABLE" });
  } });
  await h.client.start(job); await h.client.poll();
  assert.equal(aborted, true); assert.equal(h.stored.jobTrackerResearchV1[0].state, "waiting-save"); assert.equal(h.stored.jobTrackerResearchV1[0].saveClaim, undefined);
  assert.equal(coordinator.claims.size, 0); assert.equal(coordinator.calls.at(-1).action, "settle"); assert.equal(h.reports.at(-1).details.willRetry, true);
});

test("history trimming retains unacknowledged claims and clearing cancels an interrupted writer without creating files", async () => {
  const coordinator = saveCoordinator(); coordinator.failSettle = true;
  const first = harness({ destination: FILE_DESTINATION, coordinator }); await first.client.start(job); await first.client.poll();
  const saved = clone(first.stored.jobTrackerResearchV1[0]); saved.createdAt = Date.now() - 48 * 60 * 60 * 1000;
  first.stored.jobTrackerResearchV1 = [saved, ...Array.from({ length: 205 }, (_, index) => ({ terminal: true, createdAt: Date.now(), requestId: `old-${index}` }))];
  await first.client.start({ ...job, company: "New Company", jobId: "456" });
  assert.ok(first.stored.jobTrackerResearchV1.some(record => record.requestId === saved.requestId && record.saveClaim));
  await first.client.clear();
  assert.equal(first.stored.jobTrackerResearchV1.length, 1); assert.equal(first.stored.jobTrackerResearchV1[0].state, "saved"); assert.equal(coordinator.claims.size, 1);
  const record = first.stored.jobTrackerResearchV1[0]; record.terminal = false; record.state = "waiting-save"; record.saveClaim.phase = "writing";
  const before = coordinator.calls.length; await first.client.clear();
  assert.equal(coordinator.calls.length, before + 1); assert.equal(first.stored.jobTrackerResearchV1[0].saveClaim.phase, "settle");
  assert.equal(first.stored.jobTrackerResearchV1[0].saveCancelled, true); assert.equal(first.stored.jobTrackerResearchV1[0].state, "cancelled");
  coordinator.failSettle = false;
  await first.client.clear(); assert.equal(first.stored.jobTrackerResearchV1, undefined); assert.equal(coordinator.claims.size, 0);
  assert.equal(first.saves.length, 1, "clear did not retry the interrupted filesystem operation");
});

test("an ambiguous acquired grant survives token-persistence failure and clear recovers its owner only to release it", async () => {
  const coordinator = saveCoordinator();
  const first = harness({ destination: FILE_DESTINATION, coordinator, failResearchWriteAt: 5 });
  await first.client.start(job); await assert.rejects(first.client.poll(), /Research storage write failed/);
  assert.equal(first.stored.jobTrackerResearchV1[0].saveClaim.phase, "acquiring"); assert.equal(coordinator.claims.size, 1);
  const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored });
  await resumed.client.clear(); await resumed.client.poll();
  assert.equal(resumed.saves.length, 0); assert.equal(coordinator.claims.size, 0); assert.deepEqual(resumed.stored.jobTrackerResearchV1, []);
});

test("cancelled ownership recovery retries after an outage without saving and changed folders release interrupted claims", async () => {
  for (const cancellation of ["clear", "folder"]) {
    const coordinator = saveCoordinator();
    const first = harness({ destination: FILE_DESTINATION, coordinator, failResearchWriteAt: 5 });
    await first.client.start(job); await assert.rejects(first.client.poll(), /Research storage write failed/);
    coordinator.failAcquire = true;
    const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored });
    if (cancellation === "clear") await resumed.client.clear();
    else { resumed.changeSheet(); await resumed.client.poll(); }
    const record = resumed.stored.jobTrackerResearchV1[0];
    assert.equal(record.terminal, true); assert.equal(record.saveCancelled, true); assert.equal(record.saveClaim.phase, "acquiring");
    coordinator.failAcquire = false; await resumed.client.poll();
    assert.equal(resumed.saves.length, 0); assert.equal(coordinator.claims.size, 0); assert.equal(resumed.stored.jobTrackerResearchV1[0].saveClaim, undefined);
  }
});

test("aged interrupted research can replay an existing receipt but cannot create a fresh stale capture", async () => {
  const coordinator = saveCoordinator();
  const first = harness({ destination: FILE_DESTINATION, coordinator, failResearchWriteAt: 5 });
  await first.client.start(job); await assert.rejects(first.client.poll(), /Research storage write failed/);
  first.stored.jobTrackerResearchV1[0].saveResearch.completedAt = new Date(Date.now() - 3600001).toISOString();
  const resumed = harness({ destination: FILE_DESTINATION, coordinator, stored: first.stored, saveImpl: async (_data, options) => {
    assert.equal(options.replayOnly, true); throw Object.assign(new Error("Verified research expired before any file was created."), { code: "RESEARCH_RESULT_EXPIRED" });
  } });
  await resumed.client.poll();
  assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "failed"); assert.equal(resumed.reports.at(-1).details.error.code, "RESEARCH_RESULT_EXPIRED");
  assert.equal(coordinator.claims.size, 0);
});

test("Jobright research uses a distinct provider identity, preserves US routing and requires an external route", async () => {
  const h = harness();
  const id = "123456789012345678901234";
  const linkedin = { ...job, jobId: id, sourceUrl: `https://www.linkedin.com/jobs/view/${id}`, selectedRegion: "us", selectedRegionSource: "search-control", isEasyApply: false };
  const jobright = { ...linkedin, sourceUrl: `https://jobright.ai/jobs/info/${id}`, applyUrl: `https://jobright.ai/jobs/info/${id}` };
  const first = await h.client.start(linkedin);
  const second = await h.client.start(jobright);
  assert.notEqual(first.requestId, second.requestId);
  assert.equal((await h.client.start(jobright)).requestId, second.requestId);
  assert.equal(h.stored.jobTrackerResearchV1.length, 2);
  assert.equal(JSON.parse(h.stored.jobTrackerResearchV1[0].identity)[0], id, "LinkedIn's existing queue identity is preserved");
  assert.equal(JSON.parse(h.stored.jobTrackerResearchV1[1].identity)[0], `jobright:${id}`);
  assert.equal(h.stored.jobTrackerResearchV1[1].job.isEasyApply, true);
  assert.equal(h.stored.jobTrackerResearchV1[1].profileRouting.region, "us");
  assert.equal(JSON.parse(h.calls[1].options.body).job.isEasyApply, true);
});

test("Jobright preserves ordinary Apply only for an explicit false flag and a safe external original URL", async () => {
  const id = "123456789012345678901234", sourceUrl = `https://jobright.ai/jobs/info/${id}`;
  const external = "https://careers.mews.com/jobs/123";
  for (const [label, isEasyApply, applyUrl, expected] of [
    ["ordinary external", false, external, false],
    ["explicit Easy Apply", true, external, true],
    ["unspecified Apply type", undefined, external, true],
    ["missing original", false, undefined, true],
    ["Jobright portal", false, sourceUrl, true],
    ["LinkedIn portal", false, "https://www.linkedin.com/jobs/view/123", true],
    ["encoded portal redirect", false, `https://careers.mews.com/redirect?next=${encodeURIComponent(encodeURIComponent(sourceUrl))}`, true],
    ["non-HTTPS original", false, "http://careers.mews.com/jobs/123", true],
    ["local original", false, "https://127.0.0.1/jobs/123", true],
    ["non-web original", false, "javascript:void(0)", true]
  ]) {
    const h = harness();
    await h.client.start({ ...job, jobId: id, sourceUrl, selectedRegion: "us", selectedRegionSource: "search-control", isEasyApply, applyUrl });
    const record = h.stored.jobTrackerResearchV1[0];
    const payload = JSON.parse(h.calls[0].options.body);
    assert.equal(record.job.isEasyApply, expected, label);
    assert.equal(payload.job.isEasyApply, expected, label);
    assert.equal(record.profileRouting.region, "us", label);
    assert.equal(h.saves.length, 0, "normalizing Apply type never bypasses AI review");
  }
});

test("ordinary LinkedIn and Jobright jobs save the AI-selected documented profile without application research", async () => {
  const experience = "3 years of professional software engineering experience required.";
  const description = `${duties} ${experience}`;
  for (const [sourceUrl, jobId] of [
    ["https://www.linkedin.com/jobs/view/123", "123"],
    ["https://jobright.ai/jobs/info/123456789012345678901234", "123456789012345678901234"]
  ]) {
    const h = harness({ destination: FILE_DESTINATION, coordinator: saveCoordinator() });
    const target = { ...job, title: "Software Engineer", description, sourceUrl, jobId, isEasyApply: false,
      applyUrl: "https://careers.mews.com/jobs/123", selectedRegion: "us", selectedRegionSource: "search-control" };
    const started = await h.client.start(target);
    assert.equal(started.status, "researching");
    assert.equal(h.saves.length, 0, sourceUrl);
    const payload = JSON.parse(h.calls[0].options.body);
    assert.equal(payload.job.isEasyApply, false, sourceUrl);
    assert.equal(payload.job.description, description);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
      decision: "save", company: target.company, title: target.title, role,
      experience: { minimumYears: 3, scope: "senior", evidence: experience }, profileSelection: profileChoice("jagjeet")
    } });
    await h.client.poll();
    assert.equal(h.saves.length, 1, sourceUrl);
    assert.equal(h.saves[0].data.isEasyApply, false);
    assert.equal(h.saves[0].data.applyUrl, target.applyUrl);
    assert.equal(h.saves[0].options.profile, "jagjeet");
    assert.equal(h.saves[0].options.requestId, started.requestId);
    assert.equal(h.saves[0].options.trashed, undefined);
    assert.equal(h.stored.jobTrackerResearchV1[0].state, "saved");
    assert.equal(h.reports.length, 0);
  }
});

test("Jobright cannot fall back to a manual profile when its committed US search country is missing", async () => {
  for (const country of [{}, { selectedRegion: "us" }, { selectedRegion: "uk", selectedRegionSource: "search-control" }]) {
    const h = harness();
    await assert.rejects(h.client.start({ ...job, jobId: "123456789012345678901234", sourceUrl: "https://jobright.ai/jobs/info/123456789012345678901234", ...country }, { profile: "kevin" }), /Select United States/);
    assert.equal(h.calls.length, 0); assert.equal(h.stored.jobTrackerResearchV1, undefined);
  }
});

test("model options use the signed-in session catalog and labels with the saved selection", async () => {
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-beta" } });
  const options = await h.client.getModels();
  assert.deepEqual(clone(options.models).map(({ id, name }) => ({ id, name })), modelCatalog.models);
  assert.equal(options.defaultModel, "session-model-alpha");
  assert.equal(options.selectedModel, "session-model-beta");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "http://127.0.0.1:8789/job-research/models");
  assert.equal(h.calls[0].options.method, "GET");
  assert.equal(h.calls[0].options.headers["X-Job-Tracker-Extension"], "stable-id");
  assert.match(h.calls[0].options.headers["X-Job-Tracker-Client"], /^[a-f0-9]{64}$/u);
});

test("UI recovery sends only the fixed start action and shares concurrent startup requests", async () => {
  const nativeCalls = []; let ready;
  const pending = new Promise(resolve => { ready = resolve; });
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-beta" }, nativeMessaging: async (...args) => { nativeCalls.push(args); return pending; } });
  const first = h.client.startWorker(), second = h.client.startWorker();
  assert.equal(first, second);
  await waitForTest(() => nativeCalls.length === 1, "native startup after the health check");
  assert.deepEqual(clone(nativeCalls), [["com.applicantally.job_research", { action: "start" }]]);
  ready({ ok: true, status: "ready", alreadyRunning: false });
  assert.deepEqual(clone(await first), { status: "ready", alreadyRunning: false });
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-beta");
});

test("missing or failed recovery reports setup/conflict errors without changing queued captures", async () => {
  const missing = harness();
  await assert.rejects(missing.client.startWorker(), error => error.code === "RESEARCH_HELPER_MISSING");
  const h = harness({ networkError: new Error("offline"), nativeMessaging: async () => ({ ok: false, error: { code: "RESEARCH_PORT_CONFLICT", message: "Another service occupies port 8789." } }) });
  await h.client.start(job);
  const queued = clone(h.stored.jobTrackerResearchV1);
  await assert.rejects(h.client.startWorker(), error => error.code === "RESEARCH_PORT_CONFLICT");
  assert.deepEqual(h.stored.jobTrackerResearchV1, queued);
});

test("a healthy worker reconnects without an installed or working native starter", async () => {
  for (const nativeMessaging of [undefined, async () => { throw new Error("Native host has exited."); }]) {
    const h = harness({ nativeMessaging, workerService: { name: "linkedin-job-tracker-research", tools: ["complete_job_capture"] } });
    assert.deepEqual(clone(await h.client.startWorker()), { status: "ready", alreadyRunning: true });
    const probe = h.calls.find(call => call.url === "http://127.0.0.1:8789/");
    assert.equal(probe.options.redirect, "error");
    assert.equal(probe.options.cache, "no-store");
    assert.equal(probe.options.headers, undefined);
    assert.equal(h.saves.length, 0);
  }
});

test("an unrelated service cannot bypass missing native recovery", async () => {
  for (const workerService of [{ name: "other-service", tools: ["complete_job_capture"] },
    { name: "linkedin-job-tracker-research", tools: [] }, null]) {
    const h = harness({ workerService });
    await assert.rejects(h.client.startWorker(), error => error.code === "RESEARCH_HELPER_MISSING");
  }
});

test("a native disconnect after successful startup is confirmed through the actual service", async () => {
  const h = harness({ nativeMessaging: async () => {
    h.setWorkerService({ name: "linkedin-job-tracker-research", tools: ["complete_job_capture"] });
    throw new Error("Native host has exited.");
  } });
  assert.deepEqual(clone(await h.client.startWorker()), { status: "ready", alreadyRunning: true });
  assert.equal(h.calls.filter(call => call.url === "http://127.0.0.1:8789/").length, 2);
});

test("failed native startup can be retried after repair", async () => {
  let repaired = false, launches = 0;
  const h = harness({ nativeMessaging: async () => {
    launches++;
    if (!repaired) throw new Error("Native host has exited.");
    return { ok: true, status: "ready" };
  } });
  await assert.rejects(h.client.startWorker(), error => error.code === "RESEARCH_HELPER_FAILED");
  repaired = true;
  assert.equal((await h.client.startWorker()).status, "ready");
  assert.equal(launches, 2);
});

test("choosing a model validates against the current catalog and preserves the preference on rejection", async () => {
  const h = harness();
  await h.client.setModel("session-model-beta");
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-beta");
  await assert.rejects(h.client.setModel("not-in-this-session"), /model|available/iu);
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-beta");
  assert.ok(h.calls.every((call) => call.url.endsWith("/models") && call.options.method === "GET"));
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  assert.equal((await h.client.getModels()).selectedModel, "session-model-beta");
});

test("resetting to the session default works while the catalog is offline", async () => {
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-beta" }, networkError: new Error("connection refused") });
  await h.client.setModel("");
  assert.equal(h.stored.jobTrackerResearchModelV1 || "", "");
  assert.equal(h.calls.length, 0, "reset must not depend on a reachable model catalog");
  h.setNetworkError(null);
  assert.equal((await h.client.getModels()).selectedModel, "");
});

test("an unavailable catalog fails explicitly and leaves existing captures and the model preference intact", async () => {
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha" }, catalogError: new Error("catalog connection refused") });
  const started = await h.client.start(job);
  const pending = clone(h.stored.jobTrackerResearchV1);
  await assert.rejects(h.client.getModels(), /unavailable|worker|models/iu);
  await assert.rejects(h.client.setModel("session-model-beta"), /unavailable|worker|models/iu);
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-alpha");
  assert.deepEqual(h.stored.jobTrackerResearchV1, pending);
  await h.client.poll();
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].options.requestId, started.requestId);
});

test("offline captures freeze their selected model across preference changes, replay and worker restart", async () => {
  const first = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha" }, networkError: new Error("connection refused") });
  const started = await first.client.start(job, { profile: "Candidate" });
  assert.equal(started.queued, true);
  assert.equal(first.stored.jobTrackerResearchV1[0].model, "session-model-alpha");
  const submitted = JSON.parse(first.calls[0].options.body);
  assert.equal(submitted.model, "session-model-alpha");
  assert.equal(submitted.job.model, undefined);
  assert.equal(submitted.job.privateKey, undefined);
  assert.equal(submitted.job.profile, undefined);
  assert.equal(submitted.profile, undefined);
  first.stored.jobTrackerResearchModelV1 = "session-model-beta";
  const replay = await first.client.start(job, { profile: "Candidate" });
  assert.equal(replay.requestId, started.requestId);
  assert.equal(replay.replayed, true);
  assert.equal(first.calls.length, 1);
  assert.equal(first.stored.jobTrackerResearchV1[0].model, "session-model-alpha");
  const resumed = harness({ stored: first.stored });
  await resumed.client.poll();
  const retried = JSON.parse(resumed.calls[0].options.body);
  assert.equal(retried.requestId, started.requestId);
  assert.equal(retried.model, "session-model-alpha");
  assert.equal(resumed.saves.length, 1);
  assert.equal(resumed.saves[0].options.requestId, started.requestId);
  await resumed.client.start({ ...job, jobId: "456", sourceUrl: "https://www.linkedin.com/jobs/view/456", company: "Different Company" });
  const newRequest = JSON.parse(resumed.calls.at(-1).options.body);
  assert.equal(newRequest.model, "session-model-beta");
  assert.notEqual(newRequest.requestId, started.requestId);
});

test("session-default captures do not acquire a later model preference when their requests are retried", async () => {
  const first = harness({ networkError: new Error("connection refused") });
  const started = await first.client.start(job);
  assert.equal(first.stored.jobTrackerResearchV1[0].model, "");
  assert.equal(Object.hasOwn(JSON.parse(first.calls[0].options.body), "model"), false);
  first.stored.jobTrackerResearchModelV1 = "session-model-beta";
  const resumed = harness({ stored: first.stored });
  await resumed.client.poll();
  const body = JSON.parse(resumed.calls[0].options.body);
  assert.equal(body.requestId, started.requestId);
  assert.equal(Object.hasOwn(body, "model"), false);
  assert.equal(resumed.saves.length, 1);
});

test("legacy queued captures without a model retain their original request shape", async () => {
  const first = harness({ networkError: new Error("connection refused") });
  const started = await first.client.start(job);
  delete first.stored.jobTrackerResearchV1[0].model;
  first.stored.jobTrackerResearchModelV1 = "session-model-beta";
  const resumed = harness({ stored: first.stored });
  await resumed.client.poll();
  const body = JSON.parse(resumed.calls[0].options.body);
  assert.deepEqual(Object.keys(body).sort(), ["job", "requestId"]);
  assert.equal(body.requestId, started.requestId);
  assert.equal(resumed.saves.length, 1);
});

const effortCatalog = { defaultModel: "session-model-alpha", defaultReasoningEffort: "xhigh", models: [
  { id: "session-model-alpha", name: "Research Alpha", reasoningEfforts: ["medium", "high", "xhigh", "ultra"], defaultReasoningEffort: "medium" },
  { id: "session-model-beta", name: "Research Beta", reasoningEfforts: ["medium", "high"], defaultReasoningEffort: "medium" }
] };

test("reasoning levels come from the current model catalog, including the session-default model", async () => {
  const h = harness({ catalog: effortCatalog });
  assert.deepEqual(clone(await h.client.setReasoningEffort("ultra")), { selectedModel: "", selectedReasoningEffort: "ultra" });
  const options = await h.client.getModels();
  assert.equal(options.defaultReasoningEffort, "xhigh");
  assert.equal(options.selectedReasoningEffort, "ultra");
  assert.deepEqual(clone(options.models[0].reasoningEfforts), effortCatalog.models[0].reasoningEfforts);
  await h.client.start(job);
  const body = JSON.parse(h.calls.at(-1).options.body);
  assert.equal(Object.hasOwn(body, "model"), false);
  assert.equal(body.reasoningEffort, "ultra");
  assert.equal(body.job.reasoningEffort, undefined);
});

test("model changes retain a supported level or reset it atomically to automatic", async () => {
  const h = harness({ catalog: effortCatalog });
  await h.client.setReasoningEffort("high");
  assert.deepEqual(clone(await h.client.setModel("session-model-beta")), { selectedModel: "session-model-beta", selectedReasoningEffort: "high" });
  assert.deepEqual(clone(await h.client.setModel("")), { selectedModel: "", selectedReasoningEffort: "high" });
  await h.client.setReasoningEffort("ultra");
  const [settings] = await Promise.all([h.client.setModel("session-model-beta"), h.client.start(job)]);
  assert.equal(settings.selectedReasoningEffort, "");
  const captured = h.stored.jobTrackerResearchV1[0];
  assert.equal(captured.model, "session-model-beta");
  assert.equal(captured.reasoningEffort, "");
  assert.equal(h.stored.jobTrackerResearchEffortV1, "");
});

test("unsupported or malformed levels leave the saved model and level intact", async () => {
  const h = harness({ catalog: effortCatalog, stored: { jobTrackerResearchModelV1: "session-model-beta", jobTrackerResearchEffortV1: "high" } });
  await assert.rejects(h.client.setReasoningEffort("ultra"), error => error.code === "RESEARCH_EFFORT_UNAVAILABLE");
  await assert.rejects(h.client.setReasoningEffort({ level: "high" }), error => error.code === "RESEARCH_EFFORT_INVALID");
  assert.equal(h.stored.jobTrackerResearchEffortV1, "high");
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-beta");
  h.setNetworkError(new Error("offline"));
  await assert.rejects(h.client.setReasoningEffort("medium"), error => error.retryableResearch === true);
  assert.equal(h.stored.jobTrackerResearchEffortV1, "high");
  assert.equal((await h.client.setReasoningEffort("")).selectedReasoningEffort, "");
});

test("offline captures freeze their model and level across preference changes, replay and extension restart", async () => {
  const first = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha", jobTrackerResearchEffortV1: "ultra" }, networkError: new Error("offline") });
  const started = await first.client.start(job);
  first.stored.jobTrackerResearchModelV1 = "session-model-beta";
  first.stored.jobTrackerResearchEffortV1 = "medium";
  assert.equal((await first.client.start(job)).requestId, started.requestId);
  const resumed = harness({ stored: first.stored });
  await resumed.client.poll();
  const retried = JSON.parse(resumed.calls[0].options.body);
  assert.equal(retried.requestId, started.requestId);
  assert.equal(retried.model, "session-model-alpha");
  assert.equal(retried.reasoningEffort, "ultra");
  await resumed.client.start({ ...job, jobId: "456", company: "Different Company" });
  const newRequest = JSON.parse(resumed.calls.at(-1).options.body);
  assert.equal(newRequest.model, "session-model-beta");
  assert.equal(newRequest.reasoningEffort, "medium");
});

test("automatic and legacy captures ignore later level preferences and freeze the worker's accepted default", async () => {
  const first = harness({ networkError: new Error("offline") });
  const started = await first.client.start(job);
  delete first.stored.jobTrackerResearchV1[0].reasoningEffort;
  first.stored.jobTrackerResearchEffortV1 = "ultra";
  const resumed = harness({ stored: first.stored, acceptedSettings: { model: "session-model-alpha", reasoningEffort: "xhigh" } });
  resumed.setResponse({ state: "researching" });
  await resumed.client.poll();
  const body = JSON.parse(resumed.calls[0].options.body);
  assert.equal(body.requestId, started.requestId);
  assert.equal(Object.hasOwn(body, "reasoningEffort"), false);
  assert.equal(resumed.stored.jobTrackerResearchV1[0].model, "session-model-alpha");
  assert.equal(resumed.stored.jobTrackerResearchV1[0].reasoningEffort, "xhigh");
});

test("an unavailable research worker queues a durable capture and recovers with the same ID after restart", async () => {
  const first = harness({ networkError: new Error("connection refused") });
  const started = await first.client.start(job, { profile: "Candidate", tabId: 42 });
  assert.equal(started.status, "researching"); assert.equal(started.queued, true);
  assert.equal(first.stored.jobTrackerResearchV1[0].state, "requesting");
  assert.equal(first.stored.jobTrackerResearchV1[0].terminal, undefined);
  assert.equal(first.stored.jobTrackerResearchV1[0].requestId, started.requestId);
  assert.equal(first.alarmCalls.at(-1).options.periodInMinutes, 0.5);
  const replay = await first.client.start(job, { profile: "Candidate" });
  assert.equal(replay.queued, true); assert.equal(replay.replayed, true);
  assert.equal(replay.requestId, started.requestId); assert.equal(first.calls.length, 1);
  assert.equal(first.saves.length, 0);

  const resumed = harness({ stored: first.stored });
  await resumed.client.poll(); await resumed.client.poll();
  assert.equal(JSON.parse(resumed.calls[0].options.body).requestId, started.requestId);
  assert.equal(resumed.saves.length, 1); assert.equal(resumed.saves[0].options.requestId, started.requestId);
  assert.equal(resumed.saves[0].options.profile, "Candidate");
  assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "saved");
});
test("timeouts and temporary HTTP failures retain accepted research requests for retry", async () => {
  for (const status of [408, 429, 502, 503, 504]) {
    const first = harness({ postStatus: status });
    const started = await first.client.start(job);
    assert.equal(started.status, "researching", String(status)); assert.equal(started.queued, true, String(status));
    assert.equal(first.stored.jobTrackerResearchV1[0].state, "requesting", String(status));
    assert.equal(first.stored.jobTrackerResearchV1[0].terminal, undefined, String(status));
    const resumed = harness({ stored: first.stored }); await resumed.client.poll();
    assert.equal(JSON.parse(resumed.calls[0].options.body).requestId, started.requestId, String(status));
    assert.equal(resumed.saves.length, 1, String(status));
  }
  const timeout = harness({ networkError: Object.assign(new Error("Request timed out."), { name: "TimeoutError" }) });
  const queued = await timeout.client.start(job);
  assert.equal(queued.queued, true); assert.equal(timeout.stored.jobTrackerResearchV1[0].state, "requesting");
});
test("a rejected research request fails explicitly rather than masquerading as a queued capture", async () => {
  const h = harness({ postStatus: 422 });
  await assert.rejects(h.client.start(job), (error) => error.status === 422 && error.retryableResearch !== true);
  assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true); assert.equal(h.stored.jobTrackerResearchV1[0].state, "failed");
  await h.client.poll(); assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0);
});
test("a temporary HTTP failure with a non-JSON response still queues safely", async () => {
  const h = harness({ postStatus: 503, postJsonError: new SyntaxError("Unexpected HTML error page.") });
  const queued = await h.client.start(job);
  assert.equal(queued.status, "researching"); assert.equal(queued.queued, true);
  assert.equal(h.stored.jobTrackerResearchV1[0].state, "requesting"); assert.equal(h.saves.length, 0);
});
test("research storage failures before or after submission are not swallowed as service outages", async () => {
  for (const failResearchWriteAt of [1, 2]) {
    const h = harness({ failResearchWriteAt });
    await assert.rejects(h.client.start(job), /Research storage write failed/);
    assert.equal(h.calls.length, failResearchWriteAt - 1);
    assert.equal(h.saves.length, 0);
    if (failResearchWriteAt === 2) assert.equal(h.stored.jobTrackerResearchV1[0].state, "requesting");
  }
  const keyFailure = harness({ failClientKeyWrite: true });
  await assert.rejects(keyFailure.client.start(job), /Browser client key storage write failed/);
  assert.equal(keyFailure.calls.length, 0); assert.equal(keyFailure.saves.length, 0);
});
test("an offline poll checks the worker once instead of blocking behind every pending capture", async () => {
  for (const pendingState of ["requesting", "researching"]) {
    const h = harness();
    await h.client.start(job);
    await h.client.start({ ...job, jobId: "456", sourceUrl: "https://www.linkedin.com/jobs/view/456", company: "Other Company" });
    for (const record of h.stored.jobTrackerResearchV1) record.state = pendingState;
    h.calls.length = 0; h.setNetworkError(new Error("connection refused"));
    await h.client.poll();
    assert.equal(h.calls.length, 1, pendingState); assert.equal(h.saves.length, 0);
    assert.equal(h.stored.jobTrackerResearchV1.length, 2);
    assert.ok(h.stored.jobTrackerResearchV1.every((record) => !record.terminal && record.state === pendingState));
  }
});
test("a local outage retries the same capture after worker recovery without duplicating it", async () => {
  const first = harness({ saveError: Object.assign(new Error("offline"), { code: "LOCAL_STORE_UNAVAILABLE" }) });
  const started = await first.client.start(job, { profile: "Candidate" }); await first.client.poll();
  assert.equal(first.stored.jobTrackerResearchV1[0].terminal, false);
  assert.equal(first.stored.jobTrackerResearchV1[0].state, "waiting-save");
  const resumed = harness({ stored: first.stored }); await resumed.client.poll(); await resumed.client.poll();
  assert.equal(resumed.saves.length, 1); assert.equal(resumed.saves[0].options.requestId, started.requestId);
  assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "saved");
});

async function terminalResearchFailure(target = job, options = {}) {
  const h = harness(options);
  await h.client.start(target, { profile: "Candidate" });
  h.setResponse({ state: "failed", error: "Research storage could not replace its durable record." });
  await h.client.poll();
  assert.equal(h.stored.jobTrackerResearchV1[0].notSaved.error.code, "RESEARCH_FAILED");
  return h;
}

test("terminal research failures only reopen for an explicit same-request storage-recovery marker", async () => {
  const first = await terminalResearchFailure(), original = clone(first.stored.jobTrackerResearchV1[0]);
  for (const response of [
    { state: "researching" },
    { state: "queued", recoverableStorageFailure: false },
    { state: "queued", recoverableStorageFailure: "true" },
    { state: "failed", recoverableStorageFailure: true },
    { state: "unknown", recoverableStorageFailure: true },
    { state: "researching", requestId: crypto.randomUUID(), recoverableStorageFailure: true },
    { state: "queued", recoverableResearchFailure: "true" },
    { state: "failed", recoverableResearchFailure: true },
    { state: "researching", requestId: crypto.randomUUID(), recoverableResearchFailure: true }
  ]) {
    const h = harness({ stored: clone(first.stored) });
    h.setResponse({ requestId: original.requestId, ...response });
    await h.client.poll(); await h.client.poll();
    const { recoveryCheckedAt, ...unchanged } = h.stored.jobTrackerResearchV1[0];
    assert.deepEqual(unchanged, original, JSON.stringify(response));
    assert.ok(Number.isFinite(recoveryCheckedAt));
    assert.equal(h.saves.length, 0); assert.equal(h.reports.length, 0);
    assert.equal(h.calls.length, 1, "ordinary terminal history is probed at most once per cooldown");
    assert.equal(h.calls[0].options.method, "GET");
    assert.equal(h.calls[0].url, `http://127.0.0.1:8789/job-research/${original.requestId}`);
    assert.equal(h.calls[0].options.headers["X-Job-Tracker-Client"], first.stored.jobTrackerResearchClientV1);
    assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 5, "eligible terminal history waits for a later worker repair");
  }
});

test("storage reconciliation excludes stopped, expired, changed-destination and any save-related records", async () => {
  const first = await terminalResearchFailure(), original = clone(first.stored.jobTrackerResearchV1[0]);
  for (const scenario of ["cleared", "disconnected", "destination", "expired", "future", "cancelled", "skipped", "saved", "save-unconfirmed",
    "saveCancelled", "saveClaim", "saveResearch", "save-report", "other-failure", "missing-client"]) {
    const stored = clone(first.stored), record = stored.jobTrackerResearchV1[0];
    if (["cancelled", "skipped", "saved", "save-unconfirmed"].includes(scenario)) record.state = scenario;
    if (scenario === "expired") record.createdAt = Date.now() - 24 * 60 * 60 * 1000;
    if (scenario === "future") record.createdAt = Date.now() + 60_000;
    if (scenario === "saveCancelled") record.saveCancelled = true;
    if (scenario === "saveClaim") record.saveClaim = { phase: "writing", destination: record.sheetUrl };
    if (scenario === "saveResearch") record.saveResearch = { state: "completed", result };
    if (scenario === "save-report") record.notSaved.stage = "save";
    if (scenario === "other-failure") record.notSaved.error.code = "RESEARCH_IDENTITY_MISMATCH";
    if (scenario === "missing-client") delete stored.jobTrackerResearchClientV1;
    const h = harness({ stored });
    h.setResponse({ requestId: original.requestId, state: "completed", completedAt: new Date().toISOString(), result, recoverableStorageFailure: true });
    if (scenario === "cleared") await h.client.clear();
    if (scenario === "disconnected") h.disconnect();
    if (scenario === "destination") h.changeSheet();
    await h.client.poll();
    assert.equal(h.calls.length, 0, scenario); assert.equal(h.saves.length, 0, scenario);
    if (scenario === "missing-client") assert.equal(h.stored.jobTrackerResearchClientV1, undefined, "a probe cannot invent a new client identity");
    if (scenario !== "cleared") assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true, scenario);
    if (scenario !== "saveClaim") assert.equal(h.alarmCalls.at(-1).cleared, true, scenario);
  }
});

test("clearing during a recovery GET cancels the probe before it can reopen or save", async () => {
  const first = await terminalResearchFailure(), requestId = first.stored.jobTrackerResearchV1[0].requestId;
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const h = harness({ stored: clone(first.stored), getResponse: async () => {
    enter(); await new Promise(resolve => { release = resolve; });
    return { requestId, state: "completed", completedAt: new Date().toISOString(), result, recoverableStorageFailure: true };
  } });
  const poll = h.client.poll(); await entered;
  const clear = h.client.clear(); release(); await poll; await clear;
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].options.method, "GET");
  assert.equal(h.saves.length, 0); assert.equal(h.reports.length, 0);
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  const beforeProbe = harness({ stored: clone(first.stored) });
  beforeProbe.setResponse({ requestId, state: "completed", completedAt: new Date().toISOString(), result, recoverableStorageFailure: true });
  await Promise.all([beforeProbe.client.poll(), beforeProbe.client.clear()]);
  assert.equal(beforeProbe.calls.length, 0, "a clear already queued before the probe starts also wins");
  assert.equal(beforeProbe.saves.length, 0); assert.equal(beforeProbe.stored.jobTrackerResearchV1, undefined);
});

test("a folder changed during recovery is checked again before the terminal failure can reopen", async () => {
  const first = await terminalResearchFailure(), original = clone(first.stored.jobTrackerResearchV1[0]);
  let h;
  h = harness({ stored: clone(first.stored), getResponse: async () => {
    h.changeSheet();
    return { requestId: original.requestId, state: "completed", completedAt: new Date().toISOString(), result, recoverableStorageFailure: true };
  } });
  await h.client.poll();
  const { recoveryCheckedAt, ...unchanged } = h.stored.jobTrackerResearchV1[0];
  assert.deepEqual(unchanged, original);
  assert.ok(Number.isFinite(recoveryCheckedAt));
  assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0); assert.equal(h.reports.length, 0);
  assert.equal(h.alarmCalls.at(-1).cleared, true);
});

test("repaired queued or already-completed research keeps its frozen routing, model and UUID and saves once", async () => {
  for (const [minimumYears, expected, recoveredState, marker] of [[3, "jagjeet", "queued", "recoverableStorageFailure"],
    [5, "kevin", "completed", "recoverableResearchFailure"], [3, "jagjeet", "queued", "recoverableResearchFailure"]]) {
    const evidence = `${minimumYears}+ years of professional software engineering experience required.`;
    const target = { ...job, isEasyApply: false, applyUrl: "https://mews.com/careers/jobs/123", selectedRegion: "us",
      selectedRegionSource: "search-control", description: `${job.description} ${evidence}` };
    const first = await terminalResearchFailure(target, { destination: FILE_DESTINATION, coordinator: saveCoordinator(), stored: {
      jobTrackerResearchModelV1: "session-model-alpha", jobTrackerResearchEffortV1: "ultra"
    } });
    legacyProfileRouting(first.stored.jobTrackerResearchV1[0]);
    const original = clone(first.stored.jobTrackerResearchV1[0]), coordinator = saveCoordinator();
    first.stored.jobTrackerResearchModelV1 = "session-model-beta";
    first.stored.jobTrackerResearchEffortV1 = "medium";
    const findings = { decision: "save", company: target.company, title: target.title, role, experience: { minimumYears, scope: "ordinary", evidence } };
    const completed = { requestId: original.requestId, state: "completed", completedAt: new Date().toISOString(), result: findings, [marker]: true,
      model: "session-model-beta", reasoningEffort: "medium" };
    const h = harness({ stored: first.stored, destination: FILE_DESTINATION, coordinator, profiles: ["new-profile"] });
    h.setResponse(recoveredState === "queued" ? { requestId: original.requestId, state: "queued", [marker]: true, retryAt: Date.now() + 30_000 } : completed);
    await h.client.poll();
    assert.equal(h.reports[0].record.requestId, original.requestId);
    assert.equal(h.reports[0].details.status, "pending"); assert.equal(h.reports[0].details.willRetry, true);
    if (recoveredState === "queued") {
      assert.equal(h.stored.jobTrackerResearchV1[0].terminal, false); assert.equal(h.saves.length, 0);
      assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 0.5);
      h.setResponse(completed);
    }
    await h.client.poll(); await h.client.poll();
    const saved = h.stored.jobTrackerResearchV1[0];
    assert.equal(saved.state, "saved"); assert.equal(saved.terminal, true); assert.equal(h.saves.length, 1);
    assert.equal(h.saves[0].options.requestId, original.requestId); assert.equal(h.saves[0].options.profile, expected);
    assert.equal(h.saves[0].options.sheetUrl, original.sheetUrl); assert.equal(h.saves[0].options.trashed, undefined);
    for (const field of ["requestId", "identity", "job", "model", "reasoningEffort", "profileRouting", "sheetUrl", "createdAt"]) assert.deepEqual(saved[field], original[field], field);
    assert.ok(h.calls.every(call => call.options.method === "GET" || call.url.endsWith("/save-claim")), "recovery never resubmits research");
    assert.equal(coordinator.calls.filter(call => call.action === "acquire").length, 1);
    assert.equal(coordinator.calls.filter(call => call.action === "settle").length, 1);
    assert.equal(coordinator.claims.size, 0);
  }
});

test("a storage recovery marker does not bypass research identity and evidence verification", async () => {
  const first = await terminalResearchFailure(), original = first.stored.jobTrackerResearchV1[0];
  const h = harness({ stored: first.stored });
  h.setResponse({ requestId: original.requestId, state: "completed", completedAt: new Date().toISOString(), recoverableStorageFailure: true,
    result: { ...result, company: "Different Company" } });
  await h.client.poll();
  assert.equal(h.saves.length, 0); assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true);
  assert.equal(h.reports.at(-1).details.error.code, "RESEARCH_IDENTITY_MISMATCH");
});

test("terminal reconciliation is bounded, rotates recent history and shares its outage result with pending work", async () => {
  const first = await terminalResearchFailure(), original = first.stored.jobTrackerResearchV1[0];
  const stored = clone(first.stored);
  stored.jobTrackerResearchV1 = Array.from({ length: 8 }, (_, index) => ({ ...clone(original), requestId: crypto.randomUUID(), createdAt: original.createdAt - index }));
  const h = harness({ stored, getResponse: async url => ({ requestId: url.split("/").at(-1), state: "failed" }) });
  await h.client.poll(); assert.equal(h.calls.length, 3);
  await h.client.poll(); assert.equal(h.calls.length, 6);
  await h.client.poll(); assert.equal(h.calls.length, 8);
  await h.client.poll(); assert.equal(h.calls.length, 8);
  assert.equal(h.saves.length, 0); assert.equal(new Set(h.calls.map(call => call.url)).size, 8);
  const outage = harness({ stored: clone(first.stored), networkError: new Error("offline") });
  outage.stored.jobTrackerResearchV1.push({ ...clone(original), requestId: crypto.randomUUID(), terminal: false, state: "researching", notSaved: undefined });
  await outage.client.poll();
  assert.equal(outage.calls.length, 1, "an offline worker is not retried separately for every history or active record");
  assert.equal(outage.stored.jobTrackerResearchV1[0].terminal, true); assert.equal(outage.stored.jobTrackerResearchV1[1].terminal, false);
  assert.equal(outage.reports[0].details.willRetry, true); assert.equal(outage.saves.length, 0);
});

test("a terminal-only queue keeps a slow alarm and discovers a later repair without a new capture or reconnect", async () => {
  let now = Date.now();
  const evidence = "3 years of professional software engineering experience required.";
  const target = { ...job, isEasyApply: false, selectedRegion: "us", selectedRegionSource: "search-control", description: `${job.description} ${evidence}` };
  const h = await terminalResearchFailure(target, { destination: FILE_DESTINATION, coordinator: saveCoordinator(), clock: () => now });
  legacyProfileRouting(h.stored.jobTrackerResearchV1[0]);
  const original = clone(h.stored.jobTrackerResearchV1[0]);
  assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 5, "the final failure must not remove its recovery wakeup");
  h.calls.length = 0;
  await h.client.poll();
  assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0);
  assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true);
  now += 4 * 60_000;
  h.setResponse({ requestId: original.requestId, state: "completed", completedAt: new Date(now).toISOString(), recoverableStorageFailure: true,
    result: { decision: "save", company: target.company, title: target.title, role, experience: { minimumYears: 3, scope: "ordinary", evidence } } });
  await h.client.poll();
  assert.equal(h.calls.length, 1, "early alarms do not bypass the probe cooldown");
  assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 5);
  now += 60_001;
  await h.client.poll(); await h.client.poll();
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0].options.requestId, original.requestId); assert.equal(h.saves[0].options.profile, "jagjeet");
  assert.equal(h.stored.jobTrackerResearchV1[0].state, "saved");
  assert.equal(h.alarmCalls.at(-1).cleared, true, "the settled queue no longer needs a recovery alarm");
  assert.ok(h.calls.every(call => call.options.method === "GET" || call.url.endsWith("/save-claim")), "no new research submission is needed");
});

test("terminal-only recovery alarms stop at expiry or clear, and an empty queue never keeps an alarm", async () => {
  let now = Date.now();
  const first = await terminalResearchFailure(job, { clock: () => now });
  for (const action of ["expiry", "clear", "empty"]) {
    const stored = clone(first.stored);
    if (action === "empty") stored.jobTrackerResearchV1 = [];
    const h = harness({ stored, clock: () => now });
    await h.client.poll();
    if (action !== "empty") assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 5, action);
    h.calls.length = 0;
    if (action === "expiry") { now = first.stored.jobTrackerResearchV1[0].createdAt + 24 * 60 * 60 * 1000; await h.client.poll(); }
    if (action === "clear") await h.client.clear();
    assert.equal(h.calls.length, 0, action); assert.equal(h.alarmCalls.at(-1).cleared, true, action);
    now = first.stored.jobTrackerResearchV1[0].createdAt;
  }
});

test("five-minute alarms rotate durable probe history across extension worker suspension", async () => {
  let now = Date.now();
  const first = await terminalResearchFailure(job, { clock: () => now }), original = first.stored.jobTrackerResearchV1[0];
  const stored = clone(first.stored), seen = [];
  stored.jobTrackerResearchV1 = Array.from({ length: 8 }, (_, index) => ({ ...clone(original), requestId: crypto.randomUUID(), createdAt: original.createdAt - index }));
  for (let alarm = 0; alarm < 3; alarm++) {
    const h = harness({ stored, clock: () => now, getResponse: async url => {
      const requestId = url.split("/").at(-1); seen.push(requestId); return { requestId, state: "failed" };
    } });
    await h.client.poll();
    assert.equal(h.calls.length, 3, "each alarm has a bounded probe batch");
    assert.equal(h.alarmCalls.at(-1).options.periodInMinutes, 5);
    now += 5 * 60_000;
  }
  assert.equal(new Set(seen).size, 8, "older records are not starved by a fresh service-worker instance");
  assert.ok(stored.jobTrackerResearchV1.every(record => Number.isFinite(record.recoveryCheckedAt)));
});

test("research persists first, sends only public job fields, then writes verified URL and Info once", async () => {
  const h = harness();
  const started = await h.client.start(job, { profile: "Candidate", tabId: 42 });
  assert.equal(started.status, "researching"); assert.equal(h.saves.length, 0);
  assert.equal(h.calls[0].url, "http://127.0.0.1:8789/job-research");
  const body = JSON.parse(h.calls[0].options.body);
  assert.equal(body.job.privateKey, undefined); assert.equal(body.job.profile, undefined);
  assert.equal(h.calls[0].options.redirect, "error");
  const again = await h.client.start(job, { profile: "Candidate" }); assert.equal(again.replayed, true);
  assert.equal(h.calls.length, 1);
  await h.client.poll(); await h.client.poll();
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0].data.applyUrl, result.application.url);
  assert.ok(h.saves[0].data.info.includes(job.sourceUrl)); assert.equal(h.saves[0].options.profile, "Candidate");
  assert.deepEqual(h.remembered, ["Mews"]); assert.equal(h.stored.jobTrackerResearchV1[0].state, "saved");
});

test("model-capacity backoff remains pending until verified research completes with the frozen US profile routing", async () => {
  const h = harness();
  const started = await h.client.start({ ...job, selectedRegion: "us" });
  const routing = clone(h.stored.jobTrackerResearchV1[0].profileRouting);
  h.setResponse({ state: "queued", retryableResearch: true, retryAt: Date.now() + 60_000,
    retryCount: 2, error: "Selected model is at capacity." });
  await h.client.poll(); await h.client.poll();
  assert.equal(h.saves.length, 0); assert.equal(h.outcomes.length, 0);
  assert.notEqual(h.stored.jobTrackerResearchV1[0].terminal, true);
  assert.deepEqual(h.stored.jobTrackerResearchV1[0].profileRouting, routing);
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(),
    result: { ...result, experience: { minimumYears: null, scope: "ordinary", evidence: duties }, profileSelection: profileChoice("kevin") } });
  await h.client.poll(); await h.client.poll();
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].options.requestId, started.requestId);
  assert.equal(h.saves[0].options.profile, "kevin");
});

test("excluded roles never submit research and legacy pending exclusions cannot poll or write", async () => {
  const h = harness();
  assert.equal((await h.client.start({ ...job, title: "Business Analyst", workplaceType: "hybrid" })).status, "skipped");
  assert.equal(h.calls.length, 0); assert.equal(h.saves.length, 0);
  await h.client.start(job);
  h.stored.jobTrackerResearchV1[0].job.title = "Business Analyst";
  h.calls.length = 0; await h.client.poll();
  assert.equal(h.calls.length, 0); assert.equal(h.saves.length, 0);
  assert.equal(h.stored.jobTrackerResearchV1[0].state, "skipped");
  assert.match(h.outcomes[0], /outside software engineering/);
});

test("above-Senior title exclusions never submit and existing queued captures cannot poll or save", async () => {
  for (const title of ["Staff Software Engineer", "Senior Staff Engineer", "Principal Software Engineer",
    "Distinguished Engineer", "Engineering Fellow", "Staff SRE", "Principal Technical Architect",
    "Software Engineer – Staff", "Software Engineer (Principal)", "SRE, Staff", "Director of Engineering", "Head of Engineering", "CTO"]) {
    const h = harness();
    const started = await h.client.start({ ...job, title });
    assert.equal(started.status, "skipped", title);
    assert.equal(h.calls.length, 0, title);
    assert.equal(h.saves.length, 0, title);
    assert.equal(h.stored.jobTrackerResearchV1, undefined, title);
  }
  for (const pendingState of ["requesting", "researching", "waiting-save"]) {
    const first = harness();
    await first.client.start(job, { profile: "kevin" });
    const record = first.stored.jobTrackerResearchV1[0];
    record.job.title = "Staff Software Engineer";
    record.state = pendingState;
    const resumed = harness({ stored: first.stored });
    await resumed.client.poll(); await resumed.client.poll();
    assert.equal(resumed.calls.length, 0, pendingState);
    assert.equal(resumed.saves.length, 0, pendingState);
    assert.equal(resumed.stored.jobTrackerResearchV1[0].terminal, true, pendingState);
    assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "skipped", pendingState);
    assert.equal(resumed.outcomes.length, 1, pendingState);
  }
});

test("Associate and entry-level captures are excluded, and previously queued ones are logged without polling or saving", async () => {
  for (const title of ["Associate Software Engineer", "Junior Software Engineer", "Entry-Level Developer", "Graduate Software Engineer", "Software Engineering Intern"]) {
    const h = harness();
    assert.equal((await h.client.start({ ...job, title })).status, "skipped", title);
    assert.equal(h.calls.length, 0, title); assert.equal(h.saves.length, 0, title);
  }
  for (const pendingState of ["requesting", "researching", "waiting-save"]) {
    const first = harness(); await first.client.start(job);
    first.stored.jobTrackerResearchV1[0].job.title = "Associate Software Engineer";
    first.stored.jobTrackerResearchV1[0].state = pendingState;
    const resumed = harness({ stored: first.stored }); await resumed.client.poll(); await resumed.client.poll();
    assert.equal(resumed.calls.length, 0); assert.equal(resumed.saves.length, 0);
    assert.equal(resumed.reports.length, 1); assert.equal(resumed.reports[0].details.stage, "local-policy");
    assert.match(resumed.reports[0].details.reason, /Associate or entry-level/);
  }
});

test("AI-detected entry-level scope in a generic title preserves the exact skip reason and evidence in reports", async () => {
  const h = harness(); await h.client.start(job);
  const findings = { decision: "skip", company: job.company, title: job.title,
    role: { eligible: false, category: "software-development", evidence: duties, reason: "Entry-level engineering scope." },
    reason: "The position is a graduate training placement with supervised starter tasks." };
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: findings }); await h.client.poll();
  assert.equal(h.saves.length, 0); assert.equal(h.reports[0].details.stage, "ai-decision");
  assert.equal(h.reports[0].details.reason, findings.reason);
  assert.deepEqual(h.reports[0].details.research.result, findings);
});

test("Lead roles are excluded before research and previously queued Lead captures produce skip reports", async () => {
  for (const title of ["Technical Lead", "Tech Lead", "Team Lead", "Lead Software Engineer", "Engineering Lead", "Software Engineer (Lead)"]) {
    const h = harness(); assert.equal((await h.client.start({ ...job, title })).status, "skipped");
    assert.equal(h.calls.length, 0); assert.equal(h.saves.length, 0);
  }
  for (const state of ["requesting", "researching", "waiting-save"]) {
    const first = harness(); await first.client.start(job);
    first.stored.jobTrackerResearchV1[0].job.title = "Technical Lead";
    first.stored.jobTrackerResearchV1[0].state = state;
    const resumed = harness({ stored: first.stored }); await resumed.client.poll(); await resumed.client.poll();
    assert.equal(resumed.calls.length, 0); assert.equal(resumed.saves.length, 0);
    assert.equal(resumed.reports.length, 1); assert.match(resumed.reports[0].details.reason, /Lead role/);
    assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "skipped");
  }
});

test("old queued descriptions assigning this role Staff equivalence are discarded before worker calls", async () => {
  for (const pendingState of ["requesting", "researching", "waiting-save"]) {
    const first = harness();
    await first.client.start(job, { profile: "kevin" });
    const record = first.stored.jobTrackerResearchV1[0];
    record.job.description += " This position is equivalent to Staff Engineer level.";
    record.state = pendingState;
    const resumed = harness({ stored: first.stored });
    await resumed.client.poll(); await resumed.client.poll();
    assert.equal(resumed.calls.length, 0, pendingState);
    assert.equal(resumed.saves.length, 0, pendingState);
    assert.equal(resumed.stored.jobTrackerResearchV1[0].terminal, true, pendingState);
    assert.equal(resumed.stored.jobTrackerResearchV1[0].state, "skipped", pendingState);
    assert.deepEqual(resumed.outcomes, ["Skipped: role is above Senior level."], pendingState);
  }
});

test("AI rejects above-Senior scope in ordinary titles before choosing a profile or saving", async () => {
  const evidence = "Set the company-wide engineering strategy and technical standards across multiple engineering teams.";
  for (const title of ["Software Engineer", "Technical Architect"]) {
    const h = harness();
    await h.client.start({ ...job, title, description: evidence, selectedRegion: "us", isEasyApply: false });
    assert.equal(h.calls.length, 1, title);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(),
      result: { decision: "save", company: job.company, title,
        role: { eligible: false, category: "software-development", evidence,
          reason: "Above-Senior scope: company-wide technical strategy across multiple teams." } } });
    await h.client.poll(); await h.client.poll();
    assert.equal(h.saves.length, 0, title);
    assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true, title);
    assert.equal(h.stored.jobTrackerResearchV1[0].state, "skipped", title);
    assert.equal(h.stored.jobTrackerResearchV1[0].profileSelection, undefined, title);
  }
});

test("ordinary Remote JavaScript and .NET roles research first and cannot save a legacy or unclear classification", async () => {
  for (const title of ["Senior JavaScript Engineer", ".NET Developer"]) {
    for (const classification of [undefined, { eligible: false, category: "unclear", reason: "Primary duties are unclear." }, role]) {
      const h = harness();
      await h.client.start({ ...job, title, isEasyApply: false });
      assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0);
      h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, title, application: undefined, role: classification } });
      await h.client.poll();
      assert.equal(h.saves.length, classification === role ? 1 : 0);
      if (classification !== role) {
        assert.equal(h.outcomes[0], "Skipped: software engineering role not confirmed.");
        assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true);
        assert.equal(h.stored.jobTrackerResearchV1[0].state, "skipped");
      }
    }
  }
});
test("skips, invalid callbacks, expired findings and changed Sheet targets never write", async () => {
  const responses = [
    { ...result, decision: "skip" }, { ...result, title: "Similar role" }, { ...result, application: { ...result.application, free: false } }
  ];
  for (const value of responses) {
    const h = harness(); await h.client.start(job); h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: value });
    await h.client.poll(); assert.equal(h.saves.length, 0);
  }
  const stale = harness(); await stale.client.start(job); stale.setResponse({ state: "completed", completedAt: new Date(Date.now() - 7200000).toISOString(), result });
  await stale.client.poll(); assert.equal(stale.saves.length, 0);
  const changed = harness(); await changed.client.start(job); changed.changeSheet(); await changed.client.poll(); assert.equal(changed.saves.length, 0); assert.equal(changed.calls.length, 1);
});
test("research submission recovery reuses the same ID without replaying an uncertain Sheet write", async () => {
  const h = harness({ failPostOnce: true, saveError: Object.assign(new Error("Unconfirmed save"), { code: "TRACKER_SAVE_UNCONFIRMED" }) });
  const started = await h.client.start(job);
  assert.equal(started.status, "researching"); assert.equal(started.queued, true);
  const id = h.stored.jobTrackerResearchV1[0].requestId;
  await h.client.poll(); await h.client.poll();
  assert.equal(JSON.parse(h.calls[1].options.body).requestId, id);
  assert.equal(h.saves.length, 1); assert.equal(h.stored.jobTrackerResearchV1[0].state, "save-unconfirmed");
});
test("a completed email-only result saves the published address and rechecks the banned list", async () => {
  const emails = [{ email: "hiring@mews.com", company: "Mews", kind: "application", source: "description", sourceQuote: "Apply to hiring@mews.com." }];
  const h = harness(); await h.client.start(job); h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, application: undefined, emails } });
  await h.client.poll(); assert.equal(h.saves[0].data.applyUrl, job.applyUrl); assert.match(h.saves[0].data.info, /hiring@mews.com/);
  const blocked = harness(); await blocked.client.start(job); blocked.ban(); await blocked.client.poll(); assert.equal(blocked.saves.length, 0);
});
test("a completed email application page writes the page URL to Apply URL and keeps the address and LinkedIn source in Info", async () => {
  const h = harness();
  const descriptionEvidence = "Our mobile audience already uses this established sports data platform, and this role will turn its React Native prototype into production iOS and Android apps.";
  const target = { ...job, description: `${duties} ${descriptionEvidence}` };
  await h.client.start(target);
  const page = { ...result.application, route: "email", title: "Mobile Product Builder", descriptionEvidence,
    evidence: "Apply now by emailing hiring@mews.com." };
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, application: page,
    emails: [{ email: "hiring@mews.com", company: "Mews", kind: "application", source: "public", sourceUrl: page.url, sourceQuote: page.evidence }] } });
  await h.client.poll();
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0].data.applyUrl, page.url);
  assert.equal(h.saves[0].data.info, `LinkedIn job: ${job.sourceUrl} | Application email: hiring@mews.com`);
});
test("pending research resumes after a worker restart and removing settings cancels it", async () => {
  const first = harness(); await first.client.start(job);
  const next = harness({ stored: first.stored }); await next.client.poll(); assert.equal(next.saves.length, 1);
  const cleared = harness(); await cleared.client.start(job); await cleared.client.clear(); await cleared.client.poll(); assert.equal(cleared.saves.length, 0);
});

test("AI skips report the exact reason, frozen choices and prompt diagnostics", async () => {
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha", jobTrackerResearchEffortV1: "high" } });
  const started = await h.client.start(job);
  const research = { state: "completed", completedAt: new Date().toISOString(), threadId: "task-1", turnId: "turn-1",
    result: { decision: "skip", company: job.company, title: job.title, reason: "The job requires mandatory office attendance.", role },
    diagnostics: { prompt: "Classify the exact captured description.", events: [{ type: "decision", reason: "Mandatory office attendance." }] } };
  h.setResponse(research); await h.client.poll(); await h.client.poll();
  assert.equal(h.saves.length, 0); assert.equal(h.reports.length, 1);
  const report = h.reports[0];
  assert.equal(report.record.requestId, started.requestId);
  assert.equal(report.record.model, "session-model-alpha"); assert.equal(report.record.reasoningEffort, "high");
  assert.equal(report.record.job.description, job.description);
  assert.equal(report.details.stage, "ai-decision"); assert.equal(report.details.reason, research.result.reason);
  assert.deepEqual(report.details.research, research); assert.equal(h.outcomes[0], research.result.reason);
});

test("verification reports distinguish invalid evidence, identity and stale results from an AI skip", async () => {
  const cases = [
    [{ ...result, role: { eligible: true, category: "software-development", evidence: "Invented engineering duties that are absent from the job." } }, "ROLE_EVIDENCE_INVALID"],
    [{ ...result, title: "Another Role" }, "RESEARCH_IDENTITY_MISMATCH"],
    [{ ...result, application: undefined }, "APPLICATION_EVIDENCE_INVALID"]
  ];
  for (const [findings, code] of cases) {
    const h = harness(); await h.client.start(job);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: findings }); await h.client.poll();
    assert.equal(h.reports[0].details.error.code, code); assert.equal(h.reports[0].details.research.result.decision, "save");
  }
  const stale = harness(); await stale.client.start(job);
  stale.setResponse({ state: "completed", completedAt: new Date(Date.now() - 7200000).toISOString(), result }); await stale.client.poll();
  assert.equal(stale.reports[0].details.error.code, "RESEARCH_RESULT_EXPIRED");
});

test("worker failure and request rejection reports retain the actual error", async () => {
  const failed = harness(); await failed.client.start(job);
  failed.setResponse({ state: "failed", error: "The model cannot access this job's application page.", diagnostics: { events: [{ type: "callback-rejected", reason: "Role quote was invented." }] } });
  await failed.client.poll();
  assert.equal(failed.reports[0].details.status, "failed"); assert.equal(failed.reports[0].details.reason, "The model cannot access this job's application page.");
  assert.equal(failed.reports[0].details.research.diagnostics.events[0].reason, "Role quote was invented.");
  const rejected = harness({ postStatus: 400 }); await assert.rejects(rejected.client.start(job));
  assert.equal(rejected.reports[0].details.stage, "submission"); assert.match(rejected.reports[0].details.reason, /rejected/);
});

test("capacity and folder save outages are reported as pending and remain retryable", async () => {
  const h = harness(); await h.client.start(job);
  h.setResponse({ state: "queued", error: "The current model is at capacity.", retryCount: 1, retryAt: Date.now() + 30000 });
  await h.client.poll(); await h.client.poll();
  assert.equal(h.reports.length, 1); assert.equal(h.reports[0].details.status, "pending"); assert.equal(h.reports[0].details.willRetry, true);
  assert.equal(h.stored.jobTrackerResearchV1[0].terminal, undefined);
  const waiting = harness({ saveError: Object.assign(new Error("Folder permission expired."), { code: "LOCAL_STORE_UNAVAILABLE" }) });
  await waiting.client.start(job); await waiting.client.poll();
  assert.equal(waiting.reports[0].details.stage, "save"); assert.equal(waiting.reports[0].details.status, "pending");
  assert.equal(waiting.stored.jobTrackerResearchV1[0].terminal, false);
});

test("cancelled and expired queues report why they stopped", async () => {
  const changed = harness(); await changed.client.start(job); changed.changeSheet(); await changed.client.poll();
  assert.equal(changed.reports[0].details.status, "cancelled"); assert.match(changed.reports[0].details.reason, /destination changed/);
  const expired = harness(); await expired.client.start(job); expired.stored.jobTrackerResearchV1[0].createdAt = Date.now() - 86400001;
  await expired.client.poll(); assert.match(expired.reports[0].details.reason, /24 hours/);
  const cleared = harness(); await cleared.client.start(job); await cleared.client.clear();
  assert.equal(cleared.reports[0].details.status, "cancelled"); assert.match(cleared.reports[0].details.reason, /cleared by the user/);
});

test("reporting and post-save notification failures cannot turn a confirmed save into failure", async () => {
  const skipped = harness({ reportError: new Error("Report folder inaccessible") }); await skipped.client.start(job);
  skipped.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, decision: "skip", reason: "No verified application route." } });
  await skipped.client.poll(); assert.equal(skipped.stored.jobTrackerResearchV1[0].state, "skipped");
  const saved = harness({ afterSaveError: new Error("UI unavailable") }); await saved.client.start(job); await saved.client.poll();
  assert.equal(saved.saves.length, 1); assert.equal(saved.stored.jobTrackerResearchV1[0].state, "saved"); assert.equal(saved.reports.length, 0);
});

test("Hybrid with no fully remote offer starts a session and waits for its MCP decision, including after a restart", async () => {
  for (const isEasyApply of [true, false]) {
    const h = harness();
    const invalid = { ...job, workplaceType: "hybrid", isEasyApply, description: `${duties} Hybrid: two days at home per week. Apply to hiring@mews.com.` };
    assert.equal((await h.client.start(invalid)).status, "researching");
    assert.equal(h.calls.length, 1); assert.equal(h.saves.length, 0);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, decision: "skip", fullyRemote: false } });
    await h.client.poll(); assert.equal(h.saves.length, 0);

    for (const pendingState of ["requesting", "researching"]) {
      const first = harness(); await first.client.start(invalid);
      const record = first.stored.jobTrackerResearchV1[0];
      record.state = pendingState;
      const reloaded = harness({ stored: first.stored });
      reloaded.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, fullyRemote: true, remoteEvidence: "This role allows all work to be done from home." } });
      await reloaded.client.poll();
      assert.equal(reloaded.calls.length, pendingState === "requesting" ? 2 : 1); assert.equal(reloaded.saves.length, 0);
      assert.equal(reloaded.stored.jobTrackerResearchV1[0].state, "skipped");
      assert.match(reloaded.outcomes[0], /fully remote/);
    }
  }
});

test("different jobs have different requests while retries of the same pending job retain its session", async () => {
  const h = harness();
  const first = await h.client.start(job);
  const second = await h.client.start({ ...job, jobId: "456", sourceUrl: "https://www.linkedin.com/jobs/view/456", title: "Software Engineer" });
  const retry = await h.client.start(job);
  assert.notEqual(first.requestId, second.requestId);
  assert.equal(retry.requestId, first.requestId); assert.equal(retry.replayed, true);
  assert.equal(h.calls.length, 2); assert.equal(h.saves.length, 0);
});

test("Hybrid with an explicit fully remote offer still researches Easy Apply and saves only with supporting evidence", async () => {
  const h = harness(); await h.client.start({ ...job, workplaceType: "hybrid" });
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, fullyRemote: true, remoteEvidence: "This role is fully remote." } });
  await h.client.poll();
  assert.equal(h.saves.length, 1); assert.match(h.saves[0].data.info, /Fully remote confirmed/);
});

test("an unknown-label CLA-style Remote title passes the same shared evidence verification before save", async () => {
  const title = "Senior ERP (Workday) Engineer - Remote";
  for (const workplaceType of ["unknown", "", undefined]) {
    const h = harness();
    const target = { ...job, title, workplaceType, description: duties, isEasyApply: false };
    await h.client.start(target);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, title,
      application: undefined, fullyRemote: true, remoteEvidence: title } });
    await h.client.poll();
    assert.equal(h.saves.length, 1, String(workplaceType));
    assert.match(h.saves[0].data.info, /Fully remote confirmed from job title: Senior ERP \(Workday\) Engineer - Remote/);
  }
});

test("title-only remote failures are consistently reported as remote verification errors", async () => {
  for (const target of [
    { title: "Senior ERP (Workday) Engineer - Remote", workplaceType: "hybrid", description: duties },
    { title: "Senior ERP (Workday) Engineer - Remote", workplaceType: "on-site", description: duties },
    { title: "Senior ERP (Workday) Engineer - Remote", workplaceType: "unknown", description: `${duties} Office attendance is required.` },
    { title: "Remote Sensing Engineer", workplaceType: "unknown", description: duties },
    { title: "Software Engineer - Not Remote", workplaceType: "unknown", description: duties }
  ]) {
    const h = harness(); await h.client.start({ ...job, ...target, isEasyApply: false });
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, title: target.title,
      application: undefined, fullyRemote: true, remoteEvidence: target.title } });
    await h.client.poll();
    assert.equal(h.saves.length, 0, target.title);
    assert.equal(h.reports.at(-1).details.error.code, "REMOTE_EVIDENCE_INVALID", target.title);
  }
});

test("the search country overrides the remembered profile without sharing candidate settings", async () => {
  for (const [selectedRegion, expected] of [["uk", "michal-stefanow-2page"], ["colombia", "jose-ibero-2page"], ["latam", "jose-ibero-2page"]]) {
    const h = harness();
    const target = { ...job, sourceUrl: `${job.sourceUrl}?geoId=103644278`, selectedRegion, selectedRegionSource: "search-control" };
    const started = await h.client.start(target, { profile: "kevin" });
    assert.equal(started.profile, expected);
    const payload = JSON.parse(h.calls[0].options.body);
    assert.equal(payload.job.selectedRegion, selectedRegion); assert.equal(payload.job.selectedRegionSource, "search-control");
    assert.equal(payload.job.profileRoutingVersion, 2); assert.equal(payload.job.profile, undefined); assert.equal(payload.job.profiles, undefined);
    await h.client.poll(); assert.equal(h.saves[0].options.profile, expected); assert.equal(h.saves[0].options.trashed, undefined);
  }
});

test("US profile selection follows the AI choice and overall years rather than fixed title or five-year rules", async () => {
  for (const [minimumYears, title, evidence, scope, expected] of [
    [3, "Senior Software Engineer", "3 years of software engineering experience required; 5 years preferred.", "senior", "jagjeet"],
    [4, "Sr. Software Engineer", "4–7 years of professional software engineering experience required.", "ordinary", "miles-m-lacy"],
    [3, "Application Architect", "3–5 years of professional software engineering experience required.", "ordinary", "jagjeet"],
    [3, "Software Engineer", "3–5 years of professional software engineering experience required.", "ordinary", "kevin"],
    [4, "Software Engineer", "4 years of professional software engineering experience required; 7 years preferred.", "ordinary", "miles-m-lacy"],
    [5, "Software Engineer", "5+ years of professional software engineering experience required.", "ordinary", "miles-m-lacy"],
    [null, "Software Engineer", "Implement features within the existing architecture and maintain unit tests.", "ordinary", "jagjeet"],
    [null, "Senior Software Engineer", "Implement features within the existing architecture and maintain unit tests.", "ordinary", "miles-m-lacy"]
  ]) {
    const h = harness();
    const target = { ...job, title, isEasyApply: false, selectedRegion: "us", description: `${job.description} ${evidence}${minimumYears === null ? " No minimum years of experience." : ""}` };
    const started = await h.client.start(target, { profile: "jose-ibero-2page" });
    const retry = await h.client.start(target, { profile: "different-profile" });
    assert.equal(retry.requestId, started.requestId); assert.equal(h.calls.length, 1);
    const payload = JSON.parse(h.calls[0].options.body);
    assert.equal(payload.profileSelectionContext.version, 2);
    assert.equal(payload.profileSelectionContext.policy, "documented-relevance-overall-years-v1");
    assert.deepEqual(payload.profileSelectionContext.candidates.map(candidate => candidate.profileId), ["kevin", "jagjeet", "miles-m-lacy"]);
    assert.match(payload.profileSelectionContext.asOf, /^\d{4}-\d{2}-\d{2}$/u);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { decision: "save", company: target.company, title, role,
      experience: { minimumYears, scope, evidence }, profileSelection: profileChoice(expected) } });
    await h.client.poll(); assert.equal(h.saves[0].options.profile, expected); assert.equal(h.saves[0].options.trashed, undefined);
    assert.doesNotMatch(h.outcomes[0], /Trash/);
  }
});

test("US data and AI roles compare registered profiles instead of forcing Miles by category", async () => {
  const dataDuties = "Build and maintain production ingestion pipelines, warehouse models and automated data quality checks.";
  for (const [title, category, minimumYears, expected] of [
    ["Senior Data Engineer", "data-engineering", 8, "kevin"],
    ["Analytics Engineer", "data-engineering", 3, "jagjeet"],
    ["SQL Developer", "data-engineering", null, "kevin"],
    ["Senior Data Engineer", "data-ai-engineering", 4, "miles-m-lacy"],
    ["ML Engineer", "data-ai-engineering", 3, "jagjeet"],
    ["AI Engineer", "data-ai-engineering", null, "miles-m-lacy"]
  ]) {
    const evidence = minimumYears === null ? dataDuties : `Requires ${minimumYears}+ years of professional engineering experience.`;
    const target = { ...job, title, description: `${dataDuties} ${evidence}`, selectedRegion: "us", isEasyApply: false,
      applyUrl: "https://mews.com/careers/jobs/123" };
    const h = harness({ profiles: ["kevin", "jagjeet", "miles-m-lacy"] });
    const started = await h.client.start(target, { profile: "kevin" });
    assert.equal(JSON.parse(h.calls[0].options.body).profileSelectionContext.candidates.length, 3);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
      decision: "save", company: target.company, title, role: { eligible: true, category, evidence: dataDuties },
      experience: { minimumYears, scope: "ordinary", evidence }, profileSelection: profileChoice(expected)
    } });
    await h.client.poll();
    assert.equal(h.saves.length, 1, title);
    assert.equal(h.saves[0].options.profile, expected, title);
    assert.equal(h.saves[0].options.requestId, started.requestId);
    assert.equal(h.saves[0].options.trashed, undefined);
  }
});

test("a data role can use a documented eligible alternative when Miles is not registered", async () => {
  const dataDuties = "Build and maintain production ingestion pipelines, warehouse models and automated data quality checks.";
  const target = { ...job, title: "Senior Data Engineer", description: dataDuties, selectedRegion: "us", isEasyApply: false,
    applyUrl: "https://mews.com/careers/jobs/123" };
  const h = harness({ profiles: ["kevin", "jagjeet"] });
  await h.client.start(target, { profile: "kevin" });
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
    decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "data-engineering", evidence: dataDuties },
    experience: { minimumYears: null, scope: "ordinary", evidence: dataDuties }, profileSelection: profileChoice("kevin")
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].options.profile, "kevin");
  assert.equal(h.stored.jobTrackerResearchV1[0].state, "saved");
});

test("AI profile selection cannot bypass excluded data role levels or fabricated engineering evidence", async () => {
  const dataDuties = "Build and maintain production ingestion pipelines, warehouse models and automated data quality checks.";
  for (const title of ["Lead Data Engineer", "Principal Data Engineer", "Junior Data Engineer"]) {
    const h = harness({ profiles: ["kevin", "jagjeet", "miles-m-lacy"] });
    assert.equal((await h.client.start({ ...job, title, description: dataDuties, selectedRegion: "us" })).status, "skipped");
    assert.equal(h.calls.length, 0); assert.equal(h.saves.length, 0);
  }
  const h = harness({ profiles: ["kevin", "jagjeet", "miles-m-lacy"] });
  const target = { ...job, title: "Data Engineer", description: duties, selectedRegion: "us", isEasyApply: false,
    applyUrl: "https://mews.com/careers/jobs/123" };
  await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
    decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "data-engineering", evidence: dataDuties },
    experience: { minimumYears: null, scope: "ordinary", evidence: duties }
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 0);
  assert.equal(h.reports.at(-1).details.stage, "role-verification");
});

test("US evidence is required; retries retain the selected profile and discard retired Trash flags", async () => {
  const evidence = "5+ years of professional software development experience required.";
  const target = { ...job, selectedRegion: "us", description: `${job.description} ${evidence}` };
  const missing = harness(); await missing.client.start(target); await missing.client.poll();
  assert.equal(missing.saves.length, 0); assert.match(missing.outcomes[0], /overall required years could not be confirmed/);
  const first = harness({ saveError: Object.assign(new Error("offline"), { code: "LOCAL_STORE_UNAVAILABLE" }) });
  const started = await first.client.start(target);
  first.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: { ...result, experience: { minimumYears: 5, scope: "ordinary", evidence }, profileSelection: profileChoice("kevin") } });
  await first.client.poll(); assert.equal(first.stored.jobTrackerResearchV1[0].profile, "kevin");
  first.stored.jobTrackerResearchV1[0].saveTrashed = true; first.stored.jobTrackerResearchV1[0].profileSelection.trashed = true;
  const resumed = harness({ stored: first.stored }); await resumed.client.poll();
  assert.equal(resumed.saves[0].options.profile, "kevin"); assert.equal(resumed.saves[0].options.requestId, started.requestId);
  assert.equal(resumed.saves[0].options.trashed, undefined); assert.equal(resumed.stored.jobTrackerResearchV1[0].saveTrashed, undefined);
  assert.equal(resumed.stored.jobTrackerResearchV1[0].profileSelection.trashed, undefined);
});

test("a CACI-style seven-year overall requirement rejects an AI choice with insufficient documented tenure", async () => {
  const now = Date.UTC(2026, 10, 9, 12), evidence = "7+ years of related technical experience required.";
  const target = { ...job, title: "AI/ML Engineer (Computer Vision)", description: `${duties} ${evidence}`,
    selectedRegion: "us", isEasyApply: false, applyUrl: "https://careers.mews.com/jobs/123" };
  const h = harness({ clock: () => now }); await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date(now).toISOString(), result: {
    decision: "save", company: target.company, title: target.title, role,
    experience: { minimumYears: 7, scope: "ordinary", evidence }, profileSelection: profileChoice("jagjeet", "ML-adjacent work is closest.")
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 0);
  assert.equal(h.reports.at(-1).details.stage, "profile-selection");
  assert.match(h.reports.at(-1).details.reason, /years|experience|tenure/iu);
  assert.equal(h.stored.jobTrackerResearchV1[0].terminal, true);
});

test("specialty-only and preferred years do not add an overall hard minimum", async () => {
  const evidence = "Required: seven years of C++ development. Ten years of industry experience preferred.";
  const target = { ...job, title: "Senior Software Engineer", description: `${duties} ${evidence}`,
    selectedRegion: "us", isEasyApply: false, applyUrl: "https://careers.mews.com/jobs/123" };
  const h = harness(); await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
    decision: "save", company: target.company, title: target.title, role,
    experience: { minimumYears: null, scope: "senior", evidence }, profileSelection: profileChoice("jagjeet")
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0].options.profile, "jagjeet");
});

test("no profile passing twenty overall years keeps its reason in research without adding it to Notes", async () => {
  const now = Date.UTC(2026, 10, 9, 12), evidence = "20 years of overall technical engineering experience required.";
  const reason = "No enabled profile documents twenty overall years of engineering experience.";
  const target = { ...job, description: `${duties} ${evidence}`, selectedRegion: "us" };
  const h = harness({ clock: () => now }); await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date(now).toISOString(), result: {
    decision: "save", company: target.company, title: target.title, role,
    application: result.application,
    experience: { minimumYears: 20, scope: "ordinary", evidence }, profileSelection: profileChoice(null, reason)
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 1); assert.equal(h.saves[0].options.profile, "");
  assert.equal(h.saves[0].options.trashed, undefined);
  assert.equal(h.saves[0].data.info, `LinkedIn job: ${job.sourceUrl}`);
  assert.doesNotMatch(h.saves[0].data.info, /Profile unresolved|No enabled profile documents twenty/u);
  assert.match(h.outcomes.at(-1), /Profile unresolved/u);
  assert.equal(h.stored.jobTrackerResearchV1[0].profileSelection.reason, reason);
  assert.equal(h.stored.jobTrackerResearchV1[0].state, "saved");
});

test("resolved profile-selection reasons stay in research and do not occupy job Notes", async () => {
  const evidence = "5 years of overall software engineering experience required.";
  const reason = "Kevin has over ten documented engineering years; this explanation belongs in research.";
  const target = { ...job, description: `${job.description} ${evidence}`, selectedRegion: "us" };
  const h = harness(); await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
    decision: "save", company: target.company, title: target.title, role,
    application: result.application,
    experience: { minimumYears: 5, scope: "ordinary", evidence }, profileSelection: profileChoice("kevin", reason)
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].options.profile, "kevin");
  assert.equal(h.saves[0].data.info, `LinkedIn job: ${job.sourceUrl}`);
  assert.equal(h.stored.jobTrackerResearchV1[0].profileSelection.reason, reason);
});

for (const change of ["disabled", "revision changed"]) {
  test(`a selected profile ${change} before saving cannot use stale registered evidence`, async () => {
    const evidence = "3 years of overall software engineering experience required.";
    const target = { ...job, description: `${duties} ${evidence}`, selectedRegion: "us", isEasyApply: false,
      applyUrl: "https://careers.mews.com/jobs/123" };
    const h = harness(); await h.client.start(target);
    const context = clone({ candidates: profileFacts, unavailable: [] });
    if (change === "disabled") context.candidates = context.candidates.filter(candidate => candidate.profileId !== "kevin");
    else context.candidates.find(candidate => candidate.profileId === "kevin").revision = "d".repeat(64);
    h.setProfileCandidates(context);
    h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
      decision: "save", company: target.company, title: target.title, role,
      experience: { minimumYears: 3, scope: "ordinary", evidence }, profileSelection: profileChoice("kevin")
    } });
    await h.client.poll();
    assert.equal(h.saves.length, 0);
    assert.equal(h.reports.at(-1).details.stage, "profile-selection");
    assert.match(h.reports.at(-1).details.reason, /changed|enabled|available|revision/iu);
  });
}

test("new captures require an AI profile result and report a helper upgrade instead of old fixed routing", async () => {
  const evidence = "3 years of overall software engineering experience required.";
  const target = { ...job, description: `${duties} ${evidence}`, selectedRegion: "us", isEasyApply: false,
    applyUrl: "https://careers.mews.com/jobs/123" };
  const h = harness(); await h.client.start(target);
  h.setResponse({ state: "completed", completedAt: new Date().toISOString(), result: {
    decision: "save", company: target.company, title: target.title, role,
    experience: { minimumYears: 3, scope: "ordinary", evidence }
  } });
  await h.client.poll();
  assert.equal(h.saves.length, 0);
  assert.match(h.reports.at(-1).details.reason, /update|upgrade/iu);
});

function heldOperation(t) {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  t.after(release);
  return { promise, release };
}
async function waitForTest(predicate, reason) {
  for (let turns = 0; turns < 100 && !predicate(); turns++) await new Promise(setImmediate);
  assert.ok(predicate(), reason);
}
async function independentAdmission(promise) {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await waitForTest(() => settled, "durable admission must settle while the processing gate is still held");
  return promise;
}
const anotherJob = { ...job, company: "Another Example", jobId: "456", sourceUrl: "https://www.linkedin.com/jobs/view/456" };

test("a stalled poll GET cannot hold durable admission, frozen choices or replay identity", async t => {
  const gate = heldOperation(t);
  let reading = false;
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha", jobTrackerResearchEffortV1: "high" },
    getResponse: async () => { reading = true; await gate.promise; return { state: "researching" }; } });
  const first = await h.client.start(job, { profile: "kevin" });
  const polling = h.client.poll();
  await waitForTest(() => reading, "poll reached its worker read");
  assert.equal(h.client.poll(), polling, "alarm polls coalesce instead of queuing ahead of new submissions");
  const next = await independentAdmission(h.client.start(anotherJob, { profile: "jagjeet" }));
  assert.equal(next.status, "researching"); assert.equal(next.queued, true);
  assert.notEqual(next.requestId, first.requestId);
  const durable = h.stored.jobTrackerResearchV1.find(record => record.requestId === next.requestId);
  assert.equal(durable.state, "requesting"); assert.equal(durable.profile, "jagjeet");
  assert.equal(durable.model, "session-model-alpha"); assert.equal(durable.reasoningEffort, "high");
  assert.equal(durable.sheetUrl, h.stored.jobTrackerResearchV1[0].sheetUrl);
  const replay = await independentAdmission(h.client.start(anotherJob, { profile: "jagjeet" }));
  assert.equal(replay.requestId, next.requestId); assert.equal(replay.replayed, true);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
  await h.client.setModel("session-model-beta");
  gate.release(); await polling; await h.client.poll();
  assert.deepEqual(h.stored.jobTrackerResearchV1.map(record => record.requestId).sort(), [first.requestId, next.requestId].sort());
  const posts = h.calls.filter(call => call.options.method === "POST").map(call => JSON.parse(call.options.body));
  assert.equal(posts.length, 2); assert.equal(posts[1].requestId, next.requestId);
  assert.equal(posts[1].model, "session-model-alpha"); assert.equal(posts[1].reasoningEffort, "high");
  assert.equal(h.saves.length, 0);
});

test("an in-flight native save cannot hold admission or overwrite the later UUID", async t => {
  const gate = heldOperation(t), coordinator = saveCoordinator(), files = new Map();
  const h = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: async (data, options) => {
    await gate.promise; files.set(options.requestId, clone(data)); return { inserted: true };
  } });
  const first = await h.client.start(job, { profile: "kevin" });
  const polling = h.client.poll();
  await waitForTest(() => h.saves.length === 1, "poll reached its native write");
  const next = await independentAdmission(h.client.start(anotherJob, { profile: "jagjeet" }));
  assert.equal(next.queued, true); assert.equal(h.stored.jobTrackerResearchV1.length, 2);
  assert.equal(h.stored.jobTrackerResearchV1.find(record => record.requestId === first.requestId).saveClaim.phase, "writing");
  assert.equal(coordinator.claims.size, 1);
  gate.release(); await polling; await h.client.poll(); await h.client.poll();
  assert.equal(h.stored.jobTrackerResearchV1.find(record => record.requestId === first.requestId).state, "saved");
  assert.ok(h.stored.jobTrackerResearchV1.some(record => record.requestId === next.requestId));
  assert.equal(h.saves.length, 1); assert.equal(files.size, 1); assert.equal(coordinator.claims.size, 0);
  assert.equal(coordinator.calls.filter(call => call.action === "acquire").length, 1);
  assert.equal(coordinator.calls.filter(call => call.action === "settle").length, 1);
});

test("admission waits for durable storage and survives a poll write already in progress", async t => {
  const gate = heldOperation(t);
  let blockedWrite = false;
  const h = harness({ beforeResearchWrite: async (_records, number) => {
    if (number === 3) { blockedWrite = true; await gate.promise; }
  } });
  const first = await h.client.start(job);
  const polling = h.client.poll();
  await waitForTest(() => blockedWrite, "poll reached its storage write");
  let acknowledged = false;
  const admitted = h.client.start(anotherJob).then(value => { acknowledged = true; return value; });
  await new Promise(setImmediate);
  assert.equal(acknowledged, false, "a queued storage operation is not a durable acknowledgement");
  assert.equal(h.stored.jobTrackerResearchV1.length, 1);
  gate.release(); const next = await admitted; await polling; await h.client.poll();
  assert.equal(next.queued, true);
  assert.deepEqual(h.stored.jobTrackerResearchV1.map(record => record.requestId).sort(), [first.requestId, next.requestId].sort());
  assert.equal(h.stored.jobTrackerResearchV1.find(record => record.requestId === first.requestId).state, "saved");
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 2);
});

test("a failed concurrent admission write never acknowledges or submits an undurable UUID", async t => {
  const gate = heldOperation(t);
  let reading = false;
  const h = harness({ failResearchWriteAt: 3, getResponse: async () => { reading = true; await gate.promise; return { state: "researching" }; } });
  const first = await h.client.start(job);
  const polling = h.client.poll(); await waitForTest(() => reading, "poll reached its read");
  await assert.rejects(independentAdmission(h.client.start(anotherJob)), /Research storage write failed/);
  assert.equal(h.stored.jobTrackerResearchV1.length, 1);
  gate.release(); await polling; await h.client.poll();
  assert.deepEqual(h.stored.jobTrackerResearchV1.map(record => record.requestId), [first.requestId]);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
});

test("clear cancels a stalled poll and admitted submissions without resurrecting the old generation", async t => {
  const gate = heldOperation(t);
  let reading = false;
  const h = harness({ getResponse: async () => { reading = true; await gate.promise; return { state: "completed", completedAt: new Date().toISOString(), result }; } });
  await h.client.start(job);
  const polling = h.client.poll(); await waitForTest(() => reading, "poll reached its read");
  const next = await independentAdmission(h.client.start(anotherJob)); assert.equal(next.queued, true);
  const clearing = h.client.clear(); assert.equal(h.client.clear(), clearing, "concurrent clears share their cancellation boundary");
  await assert.rejects(h.client.start({ ...anotherJob, company: "Third Example", jobId: "789" }), /queue was cleared/);
  h.disconnect(); gate.release(); await polling; await clearing;
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  await h.client.poll(); assert.deepEqual(h.stored.jobTrackerResearchV1, []); assert.equal(h.saves.length, 0);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
  await assert.rejects(h.client.start(anotherJob), /Choose your ApplicantAlly/);
  assert.deepEqual(h.stored.jobTrackerResearchV1, []);
});

test("a late accepted submission cannot recreate a queue after clear", async t => {
  const gate = heldOperation(t);
  const h = harness({ postReply: async () => { await gate.promise; } });
  const starting = h.client.start(job);
  await waitForTest(() => h.calls.some(call => call.options.method === "POST"), "submission reached its worker request");
  assert.equal(h.stored.jobTrackerResearchV1.length, 1);
  const clearing = h.client.clear();
  gate.release(); assert.equal((await starting).status, "skipped"); await clearing;
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  await h.client.poll(); assert.deepEqual(h.stored.jobTrackerResearchV1, []); assert.equal(h.saves.length, 0);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
});

test("clear waits for the original native write to settle before releasing its claim and never retries it", async t => {
  const gate = heldOperation(t), coordinator = saveCoordinator(), files = new Map();
  const h = harness({ destination: FILE_DESTINATION, coordinator, saveImpl: async (data, options) => {
    await gate.promise; files.set(options.requestId, clone(data)); return { inserted: true };
  } });
  await h.client.start(job);
  const polling = h.client.poll(); await waitForTest(() => h.saves.length === 1, "native save is in flight");
  await independentAdmission(h.client.start(anotherJob));
  const clearing = h.client.clear();
  await new Promise(setImmediate);
  assert.equal(coordinator.claims.size, 1); assert.equal(coordinator.calls.filter(call => call.action === "settle").length, 0);
  gate.release(); await polling; await clearing;
  assert.equal(h.saves.length, 1); assert.equal(files.size, 1); assert.equal(coordinator.claims.size, 0);
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  await h.client.poll(); assert.deepEqual(h.stored.jobTrackerResearchV1, []);
  assert.equal(coordinator.calls.filter(call => call.action === "acquire").length, 1);
  assert.equal(coordinator.calls.filter(call => call.action === "settle").length, 1);
  assert.equal(h.calls.filter(call => call.options.method === "POST" && !call.url.endsWith("save-claim")).length, 1);
});

test("a destination changed during a stalled GET cancels old and newly admitted work before saving or submission", async t => {
  const gate = heldOperation(t);
  let reading = false;
  const h = harness({ getResponse: async () => { reading = true; await gate.promise; return { state: "completed", completedAt: new Date().toISOString(), result }; } });
  await h.client.start(job);
  const polling = h.client.poll(); await waitForTest(() => reading, "poll reached its read");
  const next = await independentAdmission(h.client.start(anotherJob)); assert.equal(next.queued, true);
  h.changeSheet(); gate.release(); await polling; await h.client.poll();
  assert.equal(h.saves.length, 0);
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
  assert.equal(h.stored.jobTrackerResearchV1.length, 2);
  assert.ok(h.stored.jobTrackerResearchV1.every(record => record.terminal && record.state === "cancelled"));
  assert.ok(h.reports.some(report => /destination changed/.test(report.details.reason)));
});

for (const boundary of ["read", "write"]) test(`clear during admission's awaited storage ${boundary} prevents acknowledgement and resurrection`, async t => {
  const processingGate = heldOperation(t), admissionGate = heldOperation(t);
  let reading = false, blockAdmission = false, blocked = false;
  const hold = async () => { if (blockAdmission) { blocked = true; await admissionGate.promise; } };
  const h = harness({ beforeResearchRead: boundary === "read" ? hold : null,
    beforeResearchWrite: boundary === "write" ? hold : null,
    getResponse: async () => { reading = true; await processingGate.promise; return { state: "completed", completedAt: new Date().toISOString(), result }; } });
  await h.client.start(job);
  const polling = h.client.poll(); await waitForTest(() => reading, "poll reached its read");
  blockAdmission = true;
  const starting = h.client.start(anotherJob);
  await waitForTest(() => blocked, "admission reached its storage boundary");
  const rejected = assert.rejects(starting, /queue was cleared/);
  const clearing = h.client.clear(); h.disconnect();
  admissionGate.release(); await rejected;
  blockAdmission = false; processingGate.release(); await polling; await clearing;
  assert.equal(h.stored.jobTrackerResearchV1, undefined);
  await h.client.poll(); assert.deepEqual(h.stored.jobTrackerResearchV1, []);
  assert.equal(h.saves.length, 0); assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
});

test("poll persistence does not resurrect terminal history removed by a concurrent admission", async t => {
  const gate = heldOperation(t);
  let reading = false;
  const h = harness({ getResponse: async () => { reading = true; await gate.promise; return { state: "researching" }; } });
  const first = await h.client.start(job);
  h.stored.jobTrackerResearchV1 = [...Array.from({ length: 200 }, (_, index) => ({ requestId: `history-${index}`, terminal: true, state: "saved", createdAt: Date.now() })), ...h.stored.jobTrackerResearchV1];
  const polling = h.client.poll(); await waitForTest(() => reading, "poll read its earlier history snapshot");
  const next = await independentAdmission(h.client.start(anotherJob));
  const admittedIds = h.stored.jobTrackerResearchV1.map(record => record.requestId);
  assert.equal(admittedIds.length, 200); assert.ok(!admittedIds.includes("history-0")); assert.ok(!admittedIds.includes("history-1"));
  gate.release(); await polling; await h.client.poll();
  assert.deepEqual(h.stored.jobTrackerResearchV1.map(record => record.requestId), admittedIds);
  assert.ok(admittedIds.includes(first.requestId)); assert.ok(admittedIds.includes(next.requestId));
});

test("parallel first model requests and capture admission use one durable authentication identity", async t => {
  const gate = heldOperation(t);
  let keyWrites = 0;
  const h = harness({ beforeClientKeyWrite: async () => { keyWrites++; await gate.promise; } });
  const catalog = h.client.getModels();
  await waitForTest(() => keyWrites === 1, "the first authentication key reached storage");
  const starting = h.client.start(job);
  const otherCatalog = h.client.getModels();
  await new Promise(setImmediate);
  assert.equal(keyWrites, 1, "a pending key write cannot create a second identity");
  gate.release(); await Promise.all([catalog, otherCatalog, starting]);
  assert.equal(keyWrites, 1);
  assert.ok(h.calls.length >= 3);
  assert.ok(h.calls.every(call => call.options.headers["X-Job-Tracker-Client"] === h.stored.jobTrackerResearchClientV1));
  assert.equal(h.calls.filter(call => call.options.method === "POST").length, 1);
});

test("a capture freezes its model pair before later preference changes during filesystem preflight", async t => {
  const gate = heldOperation(t);
  let checking = false;
  const h = harness({ stored: { jobTrackerResearchModelV1: "session-model-alpha", jobTrackerResearchEffortV1: "high" },
    beforeStatus: async () => { if (!checking) { checking = true; await gate.promise; } } });
  const starting = h.client.start(job);
  await waitForTest(() => checking, "capture reached its filesystem preflight");
  await h.client.setModel("session-model-beta");
  gate.release(); const started = await starting;
  const record = h.stored.jobTrackerResearchV1.find(value => value.requestId === started.requestId);
  assert.equal(record.model, "session-model-alpha"); assert.equal(record.reasoningEffort, "high");
  assert.equal(h.stored.jobTrackerResearchModelV1, "session-model-beta");
  const submitted = JSON.parse(h.calls.find(call => call.options.method === "POST").options.body);
  assert.equal(submitted.model, "session-model-alpha"); assert.equal(submitted.reasoningEffort, "high");
});
