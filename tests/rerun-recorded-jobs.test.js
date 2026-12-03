const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { runReplay, prepareState, directoryHandle, jsonStorage, writeJson, acquireRunLock } = require('../scripts/rerun-recorded-jobs.cjs');
const duties = 'Required qualifications: full-stack application development with C# and .NET.';

async function fixture(t, { banned = [], version = '2.2.2', resultChange } = {}) {
  const parent = process.platform === 'win32' ? 'D:/AA' : os.tmpdir();
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'replay-tests-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), path.resolve(parent)); await fs.rm(directory, { recursive: true, force: true }); });
  const workspace = path.join(directory, 'workspace');
  const runDirectory = path.join(directory, 'run');
  const workerDirectory = path.join(directory, 'worker');
  const storeId = randomUUID(), destination = `applicantally-file:${storeId}`;
  const jobs = path.join(workspace, 'job-primary', 'applicantally-1', 'jobs');
  await fs.mkdir(jobs, { recursive: true }); await fs.mkdir(path.join(workspace, 'profile-library'));
  await fs.mkdir(path.join(workerDirectory, '.job-tracker-research'), { recursive: true });
  await fs.writeFile(path.join(workerDirectory, '.job-tracker-research', 'requests.json'), '[]');
  await fs.writeFile(path.join(workspace, 'applicantally-store.json'), JSON.stringify({ version: 1, format: 'applicantally-job-files', storeId,
    jobsDirectory: 'job-primary/applicantally-1/jobs', profilesRegistry: 'profile-library/registry.json' }));
  await fs.writeFile(path.join(workspace, 'profile-library', 'settings.json'), JSON.stringify({ version: 1,
    profiles: ['kevin-lee-1page', 'jagjeet-wani-1page', 'kevin-lee-2page', 'jagjeet-wani-2page'].map(key => ({ key, label: key, enabled: true })) }));
  const originalRequestId = randomUUID();
  const job = { company: 'Recheck Employer', title: '.NET Full Stack Developer', description: duties, workplaceType: 'remote',
    isEasyApply: false, jobId: '123', sourceUrl: 'https://www.linkedin.com/jobs/view/123/', applyUrl: 'https://employer.co/jobs/123',
    selectedRegion: 'us', profileRoutingVersion: 1 };
  const group = { identity: 'linkedin:123', originals: [{ reportId: originalRequestId, requestId: originalRequestId, status: 'skipped' }],
    selectedSnapshot: { job, model: 'original-model', reasoningEffort: 'max', profile: '', destination, originalRequestId } };
  const inventoryFile = path.join(directory, 'inventory.json');
  const inventory = { version: 1, day: { timezone: 'Asia/Tokyo', startUTC: '2026-11-03T15:00:00Z', endUTC: '2026-11-04T15:00:00Z', cutoffUTC: '2026-11-04T06:00:00Z' },
    destination: { workspace, storeId, identity: destination }, groups: [group] };
  await fs.writeFile(inventoryFile, JSON.stringify(inventory));
  const originalRouting = { version: 1, region: 'us', profiles: { kevin: 'kevin-lee-1page', jagjeet: 'jagjeet-wani-1page' } };
  const calls = [], submissions = new Map();
  const readBrowser = async (_port, area) => area === 'sync' ? { kaiFlowBannedCompaniesV1: banned } : {
    applicantAllyFolderIdentity: destination, jobTrackerResearchV1: [{ requestId: originalRequestId, profile: '', profileRouting: originalRouting, model: 'original-model', reasoningEffort: 'max' }] };
  const fetchImpl = async (url, request = {}) => {
    calls.push({ url, method: request.method, body: request.body && JSON.parse(request.body) });
    const reply = value => ({ ok: true, json: async () => value });
    if (url === 'http://127.0.0.1:8787/') return reply({ name: 'resume-template-gated-builder', version });
    if (url.endsWith('/save-claim')) return reply(JSON.parse(request.body).action === 'acquire' ? { acquired: true, token: randomUUID() } : { settled: true });
    if (request.method === 'POST') {
      const body = JSON.parse(request.body); submissions.set(body.requestId, body);
      return reply({ state: 'researching', model: body.model, reasoningEffort: body.reasoningEffort });
    }
    const submission = submissions.get(url.split('/').at(-1));
    const result = { decision: 'save', company: submission.job.company, title: submission.job.title,
      role: { eligible: true, category: 'software-development', evidence: duties },
      experience: { minimumYears: null, scope: 'ordinary', evidence: duties } };
    const chosen = submission.profileSelectionContext?.candidates[0];
    if (chosen) result.profileSelection = { profileId: chosen.profileId, profileRevision: chosen.revision,
      reason: 'The registered work history is the most relevant documented evidence for application development.', evidenceFactIds: [chosen.facts[0].id] };
    return reply({ state: 'completed', completedAt: new Date().toISOString(), result: resultChange ? resultChange(result) : result });
  };
  return { directory, inventory, group, inventoryFile, workspace, runDirectory, workerDirectory, jobs, calls, submissions, originalRouting,
    options: { inventoryFile, workspace, runDirectory, workerDirectory, date: '2026-11-04', timezone: 'Asia/Tokyo', browserPort: 54032,
      concurrency: 2, pollIntervalMs: 0, readBrowser, fetchImpl },
    async updateInventory() { await fs.writeFile(inventoryFile, JSON.stringify(inventory)); } };
}

test('replay uses the normal save pipeline with original frozen model, level and profile IDs', async t => {
  const f = await fixture(t);
  const original = await fs.readFile(f.inventoryFile, 'utf8');
  const state = await runReplay(f.options);
  assert.equal(state.entries[0].status, 'saved');
  assert.equal(state.entries[0].criteriaVersionAtAdmission, '2.2.2');
  assert.equal(state.entries[0].profile, 'kevin-lee-1page', 'absent required years select Kevin using the original routing snapshot, not the new two-page profile IDs');
  assert.notEqual(state.entries[0].requestId, f.group.selectedSnapshot.originalRequestId);
  const admitted = f.calls.find(call => call.url.endsWith('/job-research') && call.method === 'POST');
  assert.equal(admitted.body.model, 'original-model'); assert.equal(admitted.body.reasoningEffort, 'max');
  assert.equal(admitted.body.job.profileRoutingVersion, 1);
  assert.equal(admitted.body.profileSelectionContext, undefined, 'explicit historical criteria must not acquire current-policy facts');
  const written = JSON.parse(await fs.readFile(state.entries[0].savedCaptureFile, 'utf8'));
  assert.equal(written.job.status, 'added'); assert.equal(written.job.captureRequestId, state.entries[0].requestId);
  assert.equal(f.calls.filter(call => call.url.endsWith('/save-claim')).length, 2);
  assert.equal(await fs.readFile(f.inventoryFile, 'utf8'), original);
  const again = await runReplay(f.options);
  assert.equal(again.entries[0].requestId, state.entries[0].requestId);
  assert.equal(again.entries[0].criteriaVersionAtAdmission, '2.2.2');
  assert.equal(f.calls.filter(call => call.url.endsWith('/job-research') && call.method === 'POST').length, 1, 'resuming a completed batch cannot resubmit it');
});

test('current-criteria replay uses current enabled profile facts instead of historical version-1 IDs', async t => {
  const f = await fixture(t, { version: '2.4.0' });
  const snapshots = path.join(f.workspace, 'profile-library', 'snapshots');
  await fs.mkdir(snapshots);
  const snapshot = { id: 'new-registered-engineer', name: 'New Registered Engineer', jobs: [
    { company: 'Documented Employer', title: 'Software Engineer', dateRange: 'January 2010 - Present' }
  ], education: [{ degree: 'Computer Science', institution: 'Documented School' }], contact: { email: 'private@example.test' } };
  const raw = JSON.stringify(snapshot), revision = createHash('sha256').update(raw).digest('hex');
  await fs.writeFile(path.join(snapshots, revision + '.json'), raw);
  await fs.writeFile(path.join(f.workspace, 'profile-library', 'settings.json'), JSON.stringify({ version: 1, profiles: [
    { key: snapshot.id, profileId: snapshot.id, label: 'New Registered Engineer', revision, enabled: true },
    { key: 'disabled-engineer', label: 'Disabled Engineer', revision: 'a'.repeat(64), enabled: false }
  ] }));
  const state = await runReplay({ ...f.options, criteriaVersion: '2.4.0' });
  assert.equal(state.entries[0].status, 'saved'); assert.equal(state.entries[0].profile, snapshot.id);
  assert.equal(state.entries[0].criteriaVersionAtAdmission, '2.4.0');
  const admitted = f.calls.find(call => call.url.endsWith('/job-research') && call.method === 'POST');
  assert.equal(admitted.body.job.profileRoutingVersion, 2);
  assert.equal(admitted.body.model, 'original-model'); assert.equal(admitted.body.reasoningEffort, 'max');
  assert.equal(admitted.body.profileSelectionContext.version, 2);
  assert.equal(admitted.body.profileSelectionContext.policy, 'documented-relevance-overall-years-v1');
  assert.deepEqual(admitted.body.profileSelectionContext.candidates.map(p => p.profileId), [snapshot.id]);
  assert.equal(admitted.body.profileSelectionContext.candidates[0].revision, revision);
  assert.doesNotMatch(JSON.stringify(admitted.body.profileSelectionContext), /private@example|disabled-engineer|kevin-lee|jagjeet-wani/u);
  const written = JSON.parse(await fs.readFile(state.entries[0].savedCaptureFile, 'utf8'));
  assert.equal(written.job.profile, snapshot.id); assert.equal(written.job.status, 'added');
  assert.equal(written.job.info, "");
  const research = JSON.parse(await fs.readFile(path.join(f.runDirectory, 'extension-storage.json'), 'utf8')).jobTrackerResearchV1[0];
  assert.equal(research.profileSelection.profile, snapshot.id);
  assert.ok(research.profileSelection.reason);
});

test('current-criteria replay requires the exact selected helper version before admission', async t => {
  const f = await fixture(t, { version: '2.3.0' });
  await assert.rejects(runReplay({ ...f.options, criteriaVersion: '2.4.0' }), /2\.4\.0 must be running/u);
  assert.equal(f.calls.some(call => call.method === 'POST'), false);
  assert.equal((await fs.readdir(f.jobs)).length, 0);
});

test('historical replay without an original routing snapshot stays blocked instead of acquiring current policy facts', async t => {
  const f = await fixture(t);
  const originalBrowser = f.options.readBrowser;
  f.options.readBrowser = async (...args) => {
    const result = await originalBrowser(...args);
    if (Array.isArray(result.jobTrackerResearchV1)) for (const entry of result.jobTrackerResearchV1) delete entry.profileRouting;
    return result;
  };
  const state = await runReplay(f.options);
  assert.equal(state.entries[0].status, 'failed'); assert.equal(state.entries[0].stage, 'admission');
  assert.match(state.entries[0].reason, /original frozen version-1 profile-routing snapshot/u);
  assert.equal(f.calls.some(call => call.method === 'POST'), false);
  assert.equal((await fs.readdir(f.jobs)).length, 0);
});

test('fresh duplicate, banned and excluded-role checks stop replay before model submission', async t => {
  for (const reason of ['duplicate', 'banned', 'lead']) {
    const f = await fixture(t, { banned: reason === 'banned' ? ['Recheck Employer'] : [] });
    if (reason === 'duplicate') await fs.writeFile(path.join(f.jobs, 'row-7.json'), JSON.stringify({ version: 1, kind: 'job', job: { company: 'Recheck Employer', status: 'added' } }));
    if (reason === 'lead') { f.group.selectedSnapshot.job.title = 'Technical Lead'; await f.updateInventory(); }
    const state = await runReplay(f.options);
    assert.equal(state.entries[0].status, 'skipped');
    assert.match(state.entries[0].reason, reason === 'duplicate' ? /blocking job/ : reason === 'banned' ? /banned/ : /Lead/);
    assert.equal(f.calls.some(call => call.method === 'POST'), false);
  }
});

test('missing descriptions and mismatched source identities receive explicit per-job reasons', async t => {
  for (const kind of ['description', 'identity']) {
    const f = await fixture(t);
    if (kind === 'description') f.group.selectedSnapshot.job.description = '';
    else f.group.selectedSnapshot.job.jobId = '456';
    await f.updateInventory();
    const state = await runReplay(f.options);
    assert.equal(state.entries[0].status, kind === 'description' ? 'details-unavailable' : 'blocked');
    assert.ok(state.entries[0].reason.length > 30);
    assert.equal(f.calls.some(call => call.method === 'POST'), false);
  }
});

test('replay requires the new worker and exact original destination', async t => {
  const old = await fixture(t, { version: '2.2.1' });
  await assert.rejects(runReplay(old.options), /2\.2\.2/);
  assert.equal(old.calls.some(call => call.method === 'POST'), false);
  const wrong = await fixture(t);
  wrong.inventory.destination.storeId = randomUUID(); await wrong.updateInventory();
  await assert.rejects(prepareState(wrong.options), /original workspace/);
});

test('invalid AI role evidence is rejected by the original verification logic', async t => {
  const f = await fixture(t, { resultChange: result => ({ ...result, role: { ...result.role, evidence: 'Fabricated engineering duties which do not appear in this capture.' } }) });
  const state = await runReplay(f.options);
  assert.equal(state.entries[0].status, 'skipped');
  assert.equal(state.entries[0].stage, 'role-verification');
  assert.equal((await fs.readdir(f.jobs)).length, 0);
  assert.equal(f.calls.some(call => call.url.endsWith('/save-claim')), false);
});

test('filesystem adapter rejects path traversal instead of writing outside the selected workspace', async t => {
  const f = await fixture(t); const handle = directoryHandle(f.workspace);
  await assert.rejects(handle.getFileHandle('../escape.json', { create: true }), /Invalid replay filesystem entry/);
  await assert.rejects(handle.getDirectoryHandle('..'), /Invalid replay filesystem entry/);
});

test('failed storage writes never change the cached or durable state', async t => {
  const f = await fixture(t);
  const file = path.join(f.directory, 'transactional-storage.json');
  let failWrite = false;
  const storage = jsonStorage(file, { write: async (target, candidate) => {
    if (failWrite) throw new Error('Injected disk write failure.');
    await writeJson(target, candidate);
  } });
  const original = { capture: { requestId: 'original', terminal: false }, retained: true };
  await storage.set(original);
  failWrite = true;
  await assert.rejects(storage.set({ capture: { requestId: 'undurable', terminal: false }, added: true }), /Injected/);
  assert.deepEqual(await storage.get(['capture', 'retained', 'added']), { ...original, added: undefined });
  await assert.rejects(storage.remove(['capture', 'retained']), /Injected/);
  assert.deepEqual(await storage.get(['capture', 'retained']), original);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), original);
  failWrite = false;
  await storage.set({ accepted: true });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { ...original, accepted: true });
});

test('an admission storage failure cannot submit or later poll an undurable capture', async t => {
  const f = await fixture(t);
  let failedAdmissions = 0;
  const state = await runReplay({ ...f.options, storageWrite: async (target, candidate) => {
    if (candidate.jobTrackerResearchV1?.some(record => !record.terminal)) {
      failedAdmissions++;
      throw new Error('Injected admission persistence failure.');
    }
    await writeJson(target, candidate);
  } });
  assert.equal(failedAdmissions, 1);
  assert.equal(state.entries[0].status, 'failed');
  assert.match(state.entries[0].reason, /admission persistence failure/);
  assert.equal(f.calls.some(call => call.url.includes('/job-research')), false, 'no POST or capture GET is allowed after undurable admission');
  const stored = JSON.parse(await fs.readFile(path.join(f.runDirectory, 'extension-storage.json'), 'utf8'));
  assert.deepEqual(stored.jobTrackerResearchV1 || [], []);
  assert.equal((await fs.readdir(f.jobs)).length, 0);
});

test('explicit Session default, Automatic and empty profile settings do not inherit a previous selection', async t => {
  const f = await fixture(t);
  Object.assign(f.group.selectedSnapshot, { model: '', reasoningEffort: '', profile: '' });
  await f.updateInventory();
  const state = await prepareState(f.options);
  assert.equal(state.entries[0].model, '');
  assert.equal(state.entries[0].reasoningEffort, '');
  assert.equal(state.entries[0].originalProfile, '');
});

test('provider failure reasons are redacted before publishing either latest or final outcome', async t => {
  const secrets = [
    'c'.repeat(64),
    'sk-proj-privatekey1234567890',
    'raw-bearer-token-secret',
    'private-access-value',
    'private-refresh-value',
    'private-api-value',
    'private-capture-value',
    'private-nonce-value'
  ];
  const reason = `Provider said ${secrets[0]} ${secrets[1]} Bearer ${secrets[2]} access_token=${secrets[3]} refresh_token=${secrets[4]} api_key=${secrets[5]} captureRef=${secrets[6]} client_nonce=${secrets[7]}`;
  const f = await fixture(t, { resultChange: result => ({ ...result, decision: 'skip', reason }) });
  const state = await runReplay(f.options);
  assert.equal(state.entries[0].status, 'skipped');
  assert.match(state.entries[0].reason, /\[redacted\]/);
  assert.match(state.entries[0].latest.reason, /\[redacted\]/);
  const published = await fs.readFile(path.join(f.runDirectory, 'run-state.json'), 'utf8');
  for (const secret of secrets) assert.equal(published.includes(secret), false, secret);
});

test('resume reconciles a confirmed saved record without retaining an old outage reason', async t => {
  const f = await fixture(t);
  const saved = await runReplay(f.options);
  const stateFile = path.join(f.runDirectory, 'run-state.json');
  const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  Object.assign(state.entries[0], { status: 'failed', stage: 'research', reason: 'Old offline message.' });
  delete state.entries[0].savedCaptureFile;
  await writeJson(stateFile, state);
  const storageFile = path.join(f.runDirectory, 'extension-storage.json');
  const stored = JSON.parse(await fs.readFile(storageFile, 'utf8'));
  stored.jobTrackerResearchV1[0].notSaved = { stage: 'research', reason: 'Old offline message.' };
  await writeJson(storageFile, stored);
  const resumed = await runReplay(f.options);
  assert.equal(resumed.entries[0].status, 'saved');
  assert.equal(resumed.entries[0].stage, 'saved');
  assert.equal(resumed.entries[0].reason, 'Saved to ApplicantAlly.');
  assert.equal(resumed.entries[0].savedCaptureFile, saved.entries[0].savedCaptureFile);
  assert.equal(f.calls.filter(call => call.url.endsWith('/job-research') && call.method === 'POST').length, 1);
});

test('one live process exclusively owns a replay directory and errors release its own lock', async t => {
  const f = await fixture(t, { version: '2.2.1' });
  const release = await acquireRunLock(f.runDirectory);
  const held = JSON.parse(await fs.readFile(path.join(f.runDirectory, 'process.lock'), 'utf8'));
  await assert.rejects(runReplay(f.options), /Another replay process is active/);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.runDirectory, 'process.lock'), 'utf8')), held);
  assert.equal(f.calls.length, 0);
  await release();
  await assert.rejects(runReplay(f.options), /2\.2\.2/);
  await assert.rejects(fs.stat(path.join(f.runDirectory, 'process.lock')), error => error.code === 'ENOENT');
});

test('dead process ownership requires explicit recovery and cannot be taken over while live', async t => {
  const f = await fixture(t);
  const deadPid = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', ''], { windowsHide: true });
    child.on('error', reject); child.on('exit', () => resolve(child.pid));
  });
  await fs.mkdir(f.runDirectory, { recursive: true });
  const lock = path.join(f.runDirectory, 'process.lock');
  const oldOwner = { version: 1, pid: deadPid, ownerToken: randomUUID() };
  await fs.writeFile(lock, JSON.stringify(oldOwner));
  await assert.rejects(acquireRunLock(f.runDirectory), /--recover-stale-lock/);
  const release = await acquireRunLock(f.runDirectory, { recoverStaleLock: true });
  const active = JSON.parse(await fs.readFile(lock, 'utf8'));
  assert.equal(active.pid, process.pid); assert.notEqual(active.ownerToken, oldOwner.ownerToken);
  await assert.rejects(acquireRunLock(f.runDirectory, { recoverStaleLock: true }), /Another replay process is active/);
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), active);
  await release();
});

test('lock release never removes another owner and resume rechecks the browser destination', async t => {
  const f = await fixture(t);
  const release = await acquireRunLock(f.runDirectory);
  const lock = path.join(f.runDirectory, 'process.lock');
  const other = { version: 1, pid: process.pid, ownerToken: randomUUID() };
  await fs.writeFile(lock, JSON.stringify(other));
  await assert.rejects(release(), /changed ownership/);
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), other);
  await fs.unlink(lock);
  await prepareState(f.options);
  await assert.rejects(prepareState({ ...f.options, readBrowser: async () => ({ applicantAllyFolderIdentity: `applicantally-file:${randomUUID()}` }) }), /different ApplicantAlly destination/);
});

test('drain polls and saves only an existing durable capture while leaving planned jobs paused', async t => {
  const f = await fixture(t);
  const next = structuredClone(f.group);
  next.identity = 'linkedin:456'; next.selectedSnapshot.job.jobId = '456';
  next.selectedSnapshot.job.sourceUrl = 'https://www.linkedin.com/jobs/view/456/';
  next.selectedSnapshot.job.company = 'Later Employer';
  f.inventory.groups.push(next); await f.updateInventory();
  const state = await prepareState(f.options);
  const entry = state.entries[0];
  entry.status = 'researching';
  await writeJson(path.join(f.runDirectory, 'run-state.json'), state);
  const record = { requestId: entry.requestId, identity: 'existing-drain-request', job: entry.job, model: entry.model,
    reasoningEffort: entry.reasoningEffort, sheetUrl: state.destination, profile: '', profileRouting: f.originalRouting,
    createdAt: Date.now(), state: 'researching', terminal: false };
  await writeJson(path.join(f.runDirectory, 'extension-storage.json'), { jobTrackerResearchClientV1: 'b'.repeat(64), jobTrackerResearchV1: [record] });
  f.submissions.set(entry.requestId, { job: entry.job });
  const drained = await runReplay({ ...f.options, drain: true });
  assert.equal(drained.entries[0].status, 'saved');
  assert.equal(drained.entries[1].status, 'planned');
  assert.ok(drained.pausedAt); assert.equal(drained.completedAt, undefined);
  assert.equal(f.calls.filter(call => call.url.endsWith('/job-research') && call.method === 'POST').length, 0, 'drain must not admit or resubmit jobs');
  assert.ok(f.calls.some(call => call.url.endsWith(`/${entry.requestId}`)), 'the original request is polled');
  assert.equal((await fs.readdir(f.jobs)).length, 1);
});

test('criteria upgrades require a drained durable queue and preserve explicit version selection', async t => {
  const f = await fixture(t, { version: '2.2.3' });
  const original = await prepareState(f.options);
  const file = path.join(f.runDirectory, 'extension-storage.json');
  await writeJson(file, { jobTrackerResearchV1: [{ requestId: original.entries[0].requestId, terminal: false, state: 'researching' }] });
  await assert.rejects(prepareState({ ...f.options, criteriaVersion: '2.2.3' }), /Drain all existing/);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.runDirectory, 'run-state.json'), 'utf8')).criteriaVersion, '2.2.2');
  await writeJson(file, { jobTrackerResearchV1: [] });
  const upgraded = await prepareState({ ...f.options, criteriaVersion: '2.2.3' });
  assert.equal(upgraded.criteriaVersion, '2.2.3');
  assert.equal((await prepareState(f.options)).criteriaVersion, '2.2.3', 'omitting the flag preserves an existing explicit version');
  const completed = await runReplay({ ...f.options, criteriaVersion: '2.2.3' });
  assert.equal(completed.entries[0].status, 'saved');
  assert.equal(completed.entries[0].criteriaVersionAtAdmission, '2.2.3');
});
