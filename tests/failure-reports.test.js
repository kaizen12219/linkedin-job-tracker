const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto, randomUUID } = require('node:crypto');

const KEY = 'jobTrackerFailureReportsV1';
const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'failure-reports.js'), 'utf8');
function fixture() {
  const values = {}, files = new Map(), calls = [], alarms = new Map(), writeBarriers = [];
  let destination = 'applicantally-file:' + randomUUID(), permission = true, storageWritable = true;
  const storage = {
    get: async key => ({ [key]: structuredClone(values[key]) }),
    set: async update => { if (!storageWritable) throw new Error('Storage quota unavailable'); Object.assign(values, structuredClone(update)); }
  };
  const sheetClient = {
    getStatus: async () => ({ sheetUrl: destination }),
    async saveFailureReport(report, options) {
      calls.push({ report: structuredClone(report), options: structuredClone(options), persisted: structuredClone(values[KEY]) });
      const barrier = writeBarriers.shift();
      if (barrier) await barrier.promise;
      if (!permission) throw new Error('Folder permission expired');
      if (options.sheetUrl !== destination) throw new Error('Original destination changed');
      files.set(destination + '/' + report.reportId + '.json', structuredClone(report));
    }
  };
  const context = vm.createContext({ URL, Date }); vm.runInContext(source, context);
  const create = () => context.JobFailureReports.create({ storage, sheetClient, cryptoImpl: webcrypto,
    alarms: { create: async (name, value) => alarms.set(name, value), clear: async name => alarms.delete(name) } });
  return { create, values, files, calls, alarms, alarm: context.JobFailureReports.ALARM,
    holdNextWrite() {
      let release;
      const promise = new Promise(resolve => { release = resolve; });
      writeBarriers.push({ promise });
      return { release };
    },
    destination: () => destination, changeDestination: value => { destination = value; },
    deny: () => { permission = false; }, allow: () => { permission = true; },
    failStorage: () => { storageWritable = false; }, restoreStorage: () => { storageWritable = true; } };
}
async function settleDelivery() {
  for (let turn = 0; turn < 3; turn++) await new Promise(resolve => setImmediate(resolve));
}
const job = () => ({ company: 'Review Company', title: 'Senior Software Engineer', description: 'Build production systems. '.repeat(1000),
  sourceUrl: 'https://www.linkedin.com/jobs/view/123', applyUrl: 'https://example.com/careers/123', jobId: '123',
  selectedRegion: 'US', selectedRegionSource: 'linkedin-search', workplaceType: 'Remote', isEasyApply: true });

test('report includes full captured job and prompt decision details and persists before filesystem write', async () => {
  const f = fixture(), reports = f.create(), requestId = randomUUID(), captured = job();
  const result = await reports.record(captured, { requestId, stage: 'research', status: 'skipped', reason: 'No external application route',
    model: 'model-alpha', reasoningEffort: 'xhigh', profile: 'kevin', research: { state: 'completed', threadId: 'thread-1',
      result: { decision: 'skip', role: { eligible: true, category: 'software-development', evidence: 'Build production systems.' }, reason: 'No route' },
      diagnostics: { prompt: 'Evaluate role and remote evidence.', events: [{ at: '2026-10-14T00:00:00Z', type: 'callback-rejected', reason: 'Email was not verified',
        result: { decision: 'save', emails: [{ email: 'jobs@example.com', source: 'https://example.com/jobs' }] } }] } } });
  assert.equal(result.written, true); assert.equal(result.reportId, requestId);
  const written = f.calls[0].report;
  assert.deepEqual(written.job, captured); assert.equal(written.reasoningEffort, 'xhigh'); assert.equal(written.profile, 'kevin');
  assert.equal(written.research.diagnostics.events[0].reason, 'Email was not verified');
  assert.equal(f.calls[0].persisted.entries[0].report.reportId, requestId);
  assert.equal(f.values[KEY].entries.length, 0); assert.equal(f.alarms.size, 0);
});

test('permission outage survives worker restart and flush writes one idempotent report', async () => {
  const f = fixture(), requestId = randomUUID(); f.deny();
  const result = await f.create().record(job(), { requestId, stage: 'save', status: 'failed', reason: 'Folder permission expired' });
  assert.equal(result.queued, true); assert.equal(f.values[KEY].entries.length, 1); assert.equal(f.alarms.has(f.alarm), true);
  f.allow(); const restarted = f.create();
  assert.equal((await restarted.flush()).written, 1); assert.equal((await restarted.flush()).written, 0);
  assert.equal(f.files.size, 1); assert.equal(f.values[KEY].entries.length, 0); assert.equal(f.alarms.size, 0);
});

test('reports remain pinned to original destination after folder selection changes', async () => {
  const f = fixture(), original = f.destination(), requestId = randomUUID(); f.deny();
  await f.create().record(job(), { requestId, sheetUrl: original, stage: 'research', status: 'skipped', reason: 'Above Senior' });
  f.allow(); f.changeDestination('applicantally-file:' + randomUUID());
  const restarted = f.create(); assert.equal((await restarted.flush()).queued, 1); assert.equal(f.files.size, 0);
  assert.equal(f.values[KEY].entries[0].report.destination, original);
  f.changeDestination(original); assert.equal((await restarted.flush()).written, 1); assert.equal(f.files.size, 1);
});

test('unconfigured reports bind once to first selected destination and persist that identity before write', async () => {
  const f = fixture(); f.changeDestination('');
  await f.create().record(job(), { requestId: randomUUID(), stage: 'setup', status: 'failed', reason: 'No data folder selected' });
  assert.equal(f.values[KEY].entries[0].report.destinationUnassigned, true); assert.equal(f.files.size, 0);
  const selected = 'applicantally-file:' + randomUUID(); f.changeDestination(selected);
  assert.equal((await f.create().flush()).written, 1);
  assert.equal(f.calls[0].persisted.entries[0].report.destination, selected);
});

test('transient pending and unconfirmed reports become saved with preserved failure history', async () => {
  for (const status of ['pending', 'save-unconfirmed']) {
    const f = fixture(), reports = f.create(), requestId = randomUUID();
    await reports.record(job(), { requestId, stage: 'save', status, reason: 'Awaiting confirmation', willRetry: true,
      research: { result: { decision: 'save', reason: 'Verified route' } } });
    assert.equal(f.values[KEY].entries[0].written, true); assert.equal(f.alarms.size, 0);
    const resolved = await f.create().resolve(requestId); assert.equal(resolved.resolved, true); assert.equal(resolved.written, true);
    const latest = [...f.files.values()][0]; assert.equal(latest.status, 'saved'); assert.equal(latest.willRetry, false);
    assert.equal(latest.history[0].status, status); assert.equal(latest.history[0].reason, 'Awaiting confirmation');
    assert.equal(latest.research.result.reason, 'Verified route'); assert.equal(f.values[KEY].entries.length, 0);
    assert.equal(f.files.size, 1);
  }
});

test('storage persistence outage never writes an undurable report and can retry in the same worker', async () => {
  const f = fixture(), reports = f.create(); f.failStorage();
  const queued = await reports.record(job(), { requestId: randomUUID(), stage: 'research', status: 'failed', reason: 'Model failed' });
  assert.equal(queued.queued, true); assert.equal(f.calls.length, 0); assert.match(queued.warning, /Storage quota/u);
  f.restoreStorage(); assert.equal((await reports.flush()).written, 1); assert.equal(f.files.size, 1);
});

test('explicit whitelist omits private data and redacts tokens from errors, prompts and URLs', async () => {
  const f = fixture(), captureRef = 'a'.repeat(64), apiKey = 'sk-proj-' + 'S'.repeat(24), requestId = randomUUID();
  await f.create().record({ ...job(), privateProfile: 'PRIVATE_RESUME', sourceUrl: 'https://example.com/job?job=123&access_token=SECRET#access=SECRET' },
    { requestId, stage: 'research', status: 'failed', reason: `Invalid captureRef ${captureRef}`, client: 'PRIVATE_CLIENT',
      error: { code: 'CALLBACK_INVALID', message: `Bearer SECRET_TOKEN and ${apiKey}`, stack: 'PRIVATE_STACK' },
      research: { captureRef, client: 'PRIVATE_CLIENT', profileData: 'PRIVATE_RESUME', diagnostics: { prompt: `Use captureRef ${captureRef}`, privateProfile: 'PRIVATE_RESUME',
        events: [{ type: 'callback-rejected', reason: 'Invalid evidence', result: { decision: 'save', captureRef, candidate: 'PRIVATE_RESUME' } }] } } });
  const report = [...f.files.values()][0], raw = JSON.stringify(report);
  for (const secret of [captureRef, apiKey, 'PRIVATE_RESUME', 'PRIVATE_CLIENT', 'PRIVATE_STACK', 'SECRET_TOKEN', 'access_token', '#access']) assert.equal(raw.includes(secret), false);
  assert.equal(report.job.sourceUrl, 'https://example.com/job?job=123'); assert.match(report.error.message, /\[redacted\]/u);
  assert.equal(report.research.diagnostics.events[0].result.decision, 'save');
});

test('capture verification reports retain the actual readiness reason and tracker version', async () => {
  const f = fixture(), captured = { ...job(), verificationReason: 'The rendered metadata identifies another job while the selected card is unmounted.', trackerVersion: '0.8.6',
    documentTitle: 'Platform Engineer | US | Remote | Grafana Labs | LinkedIn',
    descriptionDiagnostics: JSON.stringify({ root: { tag: 'DIV', ariaBusy: 'true' }, readySource: 'about-section-not-ready' }) };
  await f.create().record(captured, { stage: 'capture', status: 'failed', reason: 'Selected job details could not be confirmed.',
    error: { code: 'DETAILS_NOT_CONFIRMED', message: 'Selected job details could not be confirmed.' } });
  const report = [...f.files.values()][0];
  assert.equal(report.job.verificationReason, captured.verificationReason);
  assert.equal(report.job.trackerVersion, '0.8.6');
  assert.equal(report.job.descriptionDiagnostics, captured.descriptionDiagnostics);
  assert.equal(report.job.documentTitle, captured.documentTitle);
  assert.equal(report.error.code, 'DETAILS_NOT_CONFIRMED');
  assert.equal(report.stage, 'capture');
});

test('verification reason and tracker version stay bounded and redact secrets before writing', async () => {
  const f = fixture(), captureRef = 'f'.repeat(64), apiKey = 'sk-proj-' + 'K'.repeat(24);
  const reason = `Rendered metadata mismatch; captureRef=${captureRef} client_nonce=TEST_PRIVATE_NONCE ${apiKey}; ${'diagnostic '.repeat(500)}`;
  const version = `0.8.6 Bearer TEST_VERSION_SECRET ${'v'.repeat(200)}`;
  const descriptionDiagnostics = `layout captureRef=${captureRef} ${apiKey} ${'x'.repeat(7000)}`;
  await f.create().record({ ...job(), verificationReason: reason, trackerVersion: version, descriptionDiagnostics, privateReadiness: 'PRIVATE_DIAGNOSTICS' },
    { stage: 'capture', status: 'failed', reason: 'Details not confirmed.', research: { diagnostics: { job: { verificationReason: reason, trackerVersion: version, descriptionDiagnostics } } } });
  const report = [...f.files.values()][0], raw = JSON.stringify(report);
  assert.ok(report.job.verificationReason.length <= 2000);
  assert.ok(report.job.trackerVersion.length <= 64);
  assert.equal(report.job.descriptionDiagnostics.length, 6000);
  assert.match(report.job.descriptionDiagnostics, /^layout captureRef=\[redacted\]/u);
  assert.match(report.job.verificationReason, /^Rendered metadata mismatch/u);
  assert.match(report.job.verificationReason, /\[redacted\]/u);
  assert.match(report.job.trackerVersion, /^0\.8\.6 Bearer \[redacted\]/u);
  assert.equal(report.research.diagnostics.job.verificationReason, report.job.verificationReason);
  assert.equal(report.research.diagnostics.job.trackerVersion, report.job.trackerVersion);
  assert.equal(report.research.diagnostics.job.descriptionDiagnostics, report.job.descriptionDiagnostics);
  for (const secret of [captureRef, apiKey, 'TEST_PRIVATE_NONCE', 'TEST_VERSION_SECRET', 'PRIVATE_DIAGNOSTICS']) assert.equal(raw.includes(secret), false);
});

test('verification diagnostics accept only strings and omit nested or scalar non-text data', async () => {
  for (const invalid of [{ reason: 'private nested detail' }, ['nested detail'], 42, true, null]) {
    const f = fixture();
    await f.create().record({ ...job(), verificationReason: invalid, trackerVersion: invalid, descriptionDiagnostics: invalid },
      { stage: 'capture', status: 'failed', reason: 'Details not confirmed.', research: { job: { verificationReason: invalid, trackerVersion: invalid, descriptionDiagnostics: invalid } } });
    const report = [...f.files.values()][0];
    assert.equal(report.job.verificationReason, undefined);
    assert.equal(report.job.trackerVersion, undefined);
    assert.equal(report.job.descriptionDiagnostics, undefined);
    assert.equal(report.research.job.verificationReason, undefined);
    assert.equal(report.research.job.trackerVersion, undefined);
    assert.equal(report.research.job.descriptionDiagnostics, undefined);
  }
});

test('retry history stays bounded without repeating full descriptions and prompts', async () => {
  const f = fixture(), reports = f.create(), requestId = randomUUID();
  for (let retryCount = 1; retryCount <= 55; retryCount++) await reports.record(job(), { requestId, stage: 'research', status: 'pending',
    reason: 'Model at capacity', willRetry: true, research: { retryCount, diagnostics: { prompt: 'Classify this full captured job.' } } });
  const report = [...f.files.values()][0];
  assert.equal(report.history.length, 50);
  assert.equal(report.research.retryCount, 55);
  assert.equal(report.history[0].retryCount, 5);
  assert.ok(report.history.every(entry => entry.job === undefined && entry.research === undefined));
  assert.equal(f.values[KEY].entries.length, 1);
});

test('deferred report recording acknowledges the durable outbox before slow filesystem delivery', async t => {
  const f = fixture(), reports = f.create(), requestId = randomUUID(), barrier = f.holdNextWrite();
  t.after(() => barrier.release());
  let acknowledgement;
  const recorded = reports.record(job(), { requestId, stage: 'capture', status: 'skipped', reason: 'Company already recorded.' },
    { deferDelivery: true }).then(result => { acknowledgement = result; return result; });
  await settleDelivery();
  assert.ok(acknowledgement, 'a pending optional file write must not hold the durable enqueue acknowledgement');
  assert.equal(acknowledgement.reportId, requestId); assert.equal(acknowledgement.queued, true); assert.equal(acknowledgement.written, false);
  assert.equal(f.values[KEY].entries[0].report.requestId, requestId);
  assert.equal(f.values[KEY].entries[0].report.destination, f.destination());
  assert.equal(f.values[KEY].entries[0].written, false); assert.equal(f.alarms.has(f.alarm), true);
  assert.equal(f.files.size, 0);
  const flushed = reports.flush(); await settleDelivery();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].persisted.entries[0].report.reportId, requestId);
  barrier.release(); await recorded; await flushed; await reports.flush();
  assert.equal(f.files.size, 1); assert.equal(f.values[KEY].entries.length, 0);
});

test('a hanging flush leaves the state queue available for a second durable report and coalesces concurrent flushes', async t => {
  const f = fixture(), reports = f.create(), firstId = randomUUID(), secondId = randomUUID(), barrier = f.holdNextWrite();
  t.after(() => barrier.release());
  let firstAcknowledgement, secondAcknowledgement;
  const first = reports.record(job(), { requestId: firstId, stage: 'capture', status: 'skipped', reason: 'First skipped job.' },
    { deferDelivery: true }).then(result => { firstAcknowledgement = result; return result; });
  await settleDelivery();
  assert.ok(firstAcknowledgement, 'the first record must be durably queued without waiting for delivery');
  const flushA = reports.flush(), flushB = reports.flush(); await settleDelivery();
  assert.equal(f.calls.length, 1, 'only one filesystem delivery may be in flight for the same queued report');
  const second = reports.record({ ...job(), company: 'Next Review Company' },
    { requestId: secondId, stage: 'capture', status: 'skipped', reason: 'Second skipped job.' }, { deferDelivery: true })
    .then(result => { secondAcknowledgement = result; return result; });
  await settleDelivery();
  assert.ok(secondAcknowledgement, 'delivery of the first report cannot hold the next durable enqueue');
  assert.equal(secondAcknowledgement.queued, true); assert.equal(secondAcknowledgement.written, false);
  assert.deepEqual(f.values[KEY].entries.map(entry => entry.report.requestId), [firstId, secondId]);
  assert.ok(f.values[KEY].entries.every(entry => entry.written === false));
  assert.equal(f.calls.length, 1, 'a second enqueue must not start a competing filesystem writer');
  assert.equal(f.files.size, 0); assert.equal(f.alarms.has(f.alarm), true);
  barrier.release(); await Promise.all([first, second, flushA, flushB]); await reports.flush();
  assert.equal(f.files.size, 2); assert.equal(f.values[KEY].entries.length, 0); assert.equal(f.alarms.size, 0);
  assert.equal(f.calls.filter(call => call.report.reportId === firstId).length, 1);
  assert.equal(f.calls.filter(call => call.report.reportId === secondId).length, 1);
});

test('acknowledging an older in-flight revision cannot remove or mark a newer report revision written', async t => {
  const f = fixture(), reports = f.create(), requestId = randomUUID(), firstBarrier = f.holdNextWrite();
  t.after(() => firstBarrier.release());
  let firstAcknowledgement, newerAcknowledgement;
  const first = reports.record(job(), { requestId, stage: 'save', status: 'pending', reason: 'Awaiting confirmation.' },
    { deferDelivery: true }).then(result => { firstAcknowledgement = result; return result; });
  await settleDelivery(); assert.ok(firstAcknowledgement);
  const firstFlush = reports.flush(); await settleDelivery(); assert.equal(f.calls.length, 1);
  const secondBarrier = f.holdNextWrite(); t.after(() => secondBarrier.release());
  const newer = reports.record(job(), { requestId, stage: 'save', status: 'failed', reason: 'The latest write could not be confirmed.' },
    { deferDelivery: true }).then(result => { newerAcknowledgement = result; return result; });
  await settleDelivery(); assert.ok(newerAcknowledgement, 'a newer revision must persist while the old write is pending');
  assert.equal(f.values[KEY].entries.length, 1); assert.equal(f.values[KEY].entries[0].report.status, 'failed');
  firstBarrier.release(); await settleDelivery();
  const secondFlush = reports.flush(); await settleDelivery();
  assert.equal(f.calls.length, 2);
  assert.equal(f.values[KEY].entries.length, 1, 'the old delivery acknowledgement must retain the newer queued revision');
  assert.equal(f.values[KEY].entries[0].written, false);
  assert.equal(f.values[KEY].entries[0].report.reason, 'The latest write could not be confirmed.');
  assert.equal(f.calls[1].report.status, 'failed');
  secondBarrier.release(); await Promise.all([first, newer, firstFlush, secondFlush]); await reports.flush();
  const written = [...f.files.values()][0];
  assert.equal(written.status, 'failed'); assert.equal(written.history[0].status, 'pending');
  assert.equal(f.files.size, 1); assert.equal(f.values[KEY].entries.length, 0);
});

test('a deferred delivery failure retains its original destination and eventually flushes the same UUID after recovery', async () => {
  const f = fixture(), reports = f.create(), original = f.destination(), requestId = randomUUID(); f.deny();
  const queued = await reports.record(job(), { requestId, sheetUrl: original, stage: 'capture', status: 'failed', reason: 'Details unavailable.' },
    { deferDelivery: true });
  assert.equal(queued.queued, true); assert.equal(queued.written, false);
  await reports.flush();
  assert.equal(f.values[KEY].entries.length, 1); assert.equal(f.values[KEY].entries[0].written, false);
  assert.equal(f.values[KEY].entries[0].report.destination, original); assert.equal(f.files.size, 0);
  f.allow(); f.changeDestination('applicantally-file:' + randomUUID());
  const restarted = f.create(); await restarted.flush();
  assert.equal(f.files.size, 0); assert.equal(f.values[KEY].entries[0].report.destination, original);
  f.changeDestination(original); assert.equal((await restarted.flush()).written, 1);
  assert.equal(f.files.size, 1); assert.equal([...f.files.values()][0].reportId, requestId);
  assert.equal(f.values[KEY].entries.length, 0); assert.equal((await restarted.flush()).written, 0);
});

test('deferred resolution acknowledges the saved revision durably before its report file can be rewritten', async t => {
  const f = fixture(), reports = f.create(), requestId = randomUUID();
  await reports.record(job(), { requestId, stage: 'save', status: 'pending', reason: 'Awaiting confirmation.', willRetry: true });
  const barrier = f.holdNextWrite(); t.after(() => barrier.release());
  let acknowledgement;
  const resolved = reports.resolve(requestId, { deferDelivery: true }).then(result => { acknowledgement = result; return result; });
  await settleDelivery();
  assert.ok(acknowledgement, 'updating a saved report must not delay the already accepted job outcome');
  assert.equal(acknowledgement.resolved, true); assert.equal(acknowledgement.queued, true); assert.equal(acknowledgement.written, false);
  assert.equal(f.values[KEY].entries[0].report.status, 'saved'); assert.equal(f.values[KEY].entries[0].written, false);
  assert.equal(f.values[KEY].entries[0].report.history[0].status, 'pending');
  const flushed = reports.flush(); await settleDelivery();
  barrier.release(); await resolved; await flushed; await reports.flush();
  assert.equal([...f.files.values()][0].status, 'saved'); assert.equal(f.values[KEY].entries.length, 0);
});

test('default report recording retains its immediate-delivery acknowledgement semantics', async t => {
  const f = fixture(), reports = f.create(), requestId = randomUUID(), barrier = f.holdNextWrite();
  t.after(() => barrier.release());
  let acknowledgement;
  const recorded = reports.record(job(), { requestId, stage: 'capture', status: 'failed', reason: 'Details unavailable.' })
    .then(result => { acknowledgement = result; return result; });
  await settleDelivery();
  assert.equal(acknowledgement, undefined); assert.equal(f.calls.length, 1);
  assert.equal(f.values[KEY].entries[0].report.reportId, requestId); assert.equal(f.files.size, 0);
  barrier.release(); const result = await recorded;
  assert.equal(result.written, true); assert.equal(result.queued, false); assert.equal(f.values[KEY].entries.length, 0);
});
