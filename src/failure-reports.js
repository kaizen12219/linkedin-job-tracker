(function exposeJobFailureReports(root) {
  'use strict';
  const STORAGE_KEY = 'jobTrackerFailureReportsV1';
  const ALARM = 'job-tracker-failure-reports';
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
  const statuses = new Set(['skipped', 'failed', 'cancelled', 'pending', 'save-unconfirmed']);
  const transient = new Set(['pending', 'save-unconfirmed']);
  const researchKeys = new Set(['schemaVersion', 'requestId', 'job', 'model', 'reasoningEffort', 'createdAt', 'updatedAt',
    'threadId', 'turnId', 'completedAt', 'state', 'result', 'error', 'reason', 'prompt', 'events', 'diagnostics',
    'retryAt', 'retryCount', 'retryableResearch', 'at', 'timestamp', 'type', 'status', 'code', 'message', 'decision',
    'company', 'title', 'description', 'jobTitle', 'jobDescription', 'sourceUrl', 'applyUrl', 'finalUrl', 'url', 'jobId',
    'isEasyApply', 'workplaceType', 'posterName', 'applicationsClosed', 'selectedRegion', 'selectedRegionSource',
    'profileRoutingVersion', 'eligible', 'category', 'evidence', 'role', 'experience', 'minimumYears', 'scope',
    'fullyRemote', 'remoteEvidence', 'application', 'emails', 'email', 'address', 'source', 'sourceType',
    'route', 'active', 'applicationsOpen', 'free', 'descriptionEvidence', 'sourceEvidence', 'sourceQuote', 'kind',
    'detailAvailability', 'applicationsAvailable', 'jobIdSource', 'rejectedCallbacks', 'verificationReason', 'trackerVersion', 'descriptionDiagnostics', 'documentTitle']);
  const jobKeys = ['company', 'title', 'description', 'jobTitle', 'jobDescription', 'sourceUrl', 'applyUrl', 'jobId',
    'isEasyApply', 'workplaceType', 'posterName', 'applicationsClosed', 'applicationsAvailable', 'detailAvailability', 'jobIdSource',
    'selectedRegion', 'selectedRegionSource', 'profileRoutingVersion', 'verificationReason', 'trackerVersion', 'descriptionDiagnostics', 'documentTitle'];
  const detailMetadataLimits = { verificationReason: 2000, trackerVersion: 64, descriptionDiagnostics: 6000, documentTitle: 1000 };
  function cleanText(value) {
    return String(value).replace(/\b[a-f0-9]{64}\b/giu, '[redacted]')
      .replace(/\bsk-(?:proj-|svcacct-)?[a-z0-9_-]{12,}\b/giu, '[redacted]')
      .replace(/\b(Bearer\s+)[a-z0-9._~-]+/giu, '$1[redacted]')
      .replace(/((?:captureRef|access_token|refresh_token|api[_-]?key|client[_-]?nonce)\s*[:=]\s*["']?)[^\s,"'}&]+/giu, '$1[redacted]');
  }
  function cleanUrl(value) {
    if (!/^https?:\/\//iu.test(value)) return '';
    try {
      const parsed = new URL(value);
      parsed.username = ''; parsed.password = ''; parsed.hash = '';
      for (const name of [...parsed.searchParams.keys()]) if (/token|secret|api.?key|capture.?ref|client|access|authorization/iu.test(name)) parsed.searchParams.delete(name);
      return cleanText(parsed.href);
    } catch { return ''; }
  }
  function sanitize(value, depth = 0) {
    if (depth > 14) return undefined;
    if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') return cleanText(value);
    if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitize(item, depth + 1)).filter(item => item !== undefined);
    if (!value || typeof value !== 'object') return undefined;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (!researchKeys.has(key)) continue;
      if (Object.hasOwn(detailMetadataLimits, key)) {
        if (typeof item === 'string') result[key] = cleanText(item).slice(0, detailMetadataLimits[key]);
        continue;
      }
      const safe = /(?:url|source)$/iu.test(key) && typeof item === 'string' && /^https?:\/\//iu.test(item)
        ? cleanUrl(item) : sanitize(item, depth + 1);
      if (safe !== undefined) result[key] = safe;
    }
    return result;
  }
  function publicJob(job) {
    const result = {};
    for (const key of jobKeys) if (job?.[key] !== undefined) {
      const value = job[key];
      if (Object.hasOwn(detailMetadataLimits, key)) {
        if (typeof value === 'string') result[key] = cleanText(value).slice(0, detailMetadataLimits[key]);
        continue;
      }
      if (typeof value === 'string') result[key] = /Url$/u.test(key) ? cleanUrl(value) : cleanText(value);
      else if (typeof value === 'boolean' || typeof value === 'number' || value === null) result[key] = value;
    }
    return result;
  }
  const destinationPattern = /^applicantally-file:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
  function historyEntry(report) {
    return { at: report.updatedAt, status: report.status, stage: report.stage, reason: report.reason,
      willRetry: report.willRetry, ...(report.error ? { error: report.error } : {}),
      ...(report.research?.retryCount ? { retryCount: report.research.retryCount, retryAt: report.research.retryAt } : {}) };
  }
  function create({ storage = root.chrome?.storage.local, alarms = root.chrome?.alarms, sheetClient, cryptoImpl = root.crypto } = {}) {
    let tail = Promise.resolve(), deliveryTail = Promise.resolve(), state, flushing = null;
    const deliveries = new Map();
    const serial = operation => { const result = tail.then(operation, operation); tail = result.catch(() => {}); return result; };
    async function load() {
      if (state) return state;
      const saved = (await storage.get(STORAGE_KEY))[STORAGE_KEY];
      if (saved !== undefined && (saved?.version !== 1 || !Array.isArray(saved.entries))) throw new Error('The failure report outbox could not be read.');
      state = saved || { version: 1, entries: [] };
      return state;
    }
    async function persist() {
      try { await storage.set({ [STORAGE_KEY]: state }); }
      finally {
        try {
          if (state.entries.some(entry => !entry.written)) await alarms?.create(ALARM, { periodInMinutes: 0.5 });
          else await alarms?.clear(ALARM);
        } catch { /* Logging alarms cannot change a capture result. */ }
      }
    }
    const warning = error => cleanText(error?.message || 'The failure report could not be written.');
    const currentRevision = (entry, report) => state.entries.includes(entry) && entry.report === report;
    const pendingReport = reportId => state.entries.some(entry => entry.report.reportId === reportId && !entry.written);
    async function prepareWrite(entry, report) {
      let destination;
      if (!report.destination && report.destinationUnassigned) {
        try { destination = (await sheetClient.getStatus()).sheetUrl; }
        catch { /* Await the first folder selection; known identities never move. */ }
      }
      return serial(async () => {
        await load();
        if (!currentRevision(entry, report) || entry.written) return { result: {
          reportId: report.reportId, written: currentRevision(entry, report) && entry.written, queued: pendingReport(report.reportId) } };
        if (!report.destination && report.destinationUnassigned && destinationPattern.test(destination || '')) {
          report.destination = destination;
          delete report.destinationUnassigned;
          await persist();
        }
        if (!report.destination) return { result: { reportId: report.reportId, written: false, queued: true,
          warning: 'Choose the original ApplicantAlly data folder to write this report.' } };
        return { destination: report.destination };
      });
    }
    function writeEntry(entry, report) {
      if (deliveries.has(report)) return deliveries.get(report);
      // Filesystem delivery has its own queue. A hung writer must never hold
      // the durable state queue used by later reports or saved-job outcomes.
      const operation = deliveryTail.then(async () => {
        try {
          const prepared = await prepareWrite(entry, report);
          if (prepared.result) return prepared.result;
          await sheetClient.saveFailureReport(report, { sheetUrl: prepared.destination });
          return await serial(async () => {
            // Recording/resolving the same UUID can replace its report while
            // this write is pending. Its newer revision still needs delivery.
            if (!currentRevision(entry, report)) return { reportId: report.reportId, written: true, queued: pendingReport(report.reportId) };
            entry.written = true;
            if (!transient.has(report.status)) state.entries = state.entries.filter(value => value !== entry);
            try {
              await persist();
              return { reportId: report.reportId, written: true, queued: false };
            } catch (error) {
              // A completed file write remains unacknowledged if storage
              // fails. Retain its UUID so a later flush safely rewrites it.
              entry.written = false;
              if (!state.entries.includes(entry)) state.entries.push(entry);
              try { await persist(); } catch { /* Keep the in-memory retry available. */ }
              return { reportId: report.reportId, written: false, queued: true, warning: warning(error) };
            }
          });
        } catch (error) {
          return serial(async () => {
            if (currentRevision(entry, report)) {
              entry.written = false;
              try { await persist(); } catch { /* Keep the in-memory retry available. */ }
            }
            return { reportId: report.reportId, written: false, queued: pendingReport(report.reportId), warning: warning(error) };
          });
        }
      });
      const result = operation.finally(() => { if (deliveries.get(report) === result) deliveries.delete(report); });
      deliveries.set(report, result);
      deliveryTail = result.catch(() => {});
      return result;
    }
    function finishQueued(queued, deferDelivery, extra = {}) {
      if (queued.result) return queued.result;
      if (deferDelivery) {
        void flush().catch(() => {});
        return { ...extra, reportId: queued.report.reportId, written: false, queued: true };
      }
      return writeEntry(queued.entry, queued.report).then(result => ({ ...extra, ...result }));
    }
    function record(job, details = {}, { deferDelivery = false } = {}) {
      return serial(async () => {
        let reportId;
        try {
          await load();
          const requestId = typeof details.requestId === 'string' ? cleanText(details.requestId) : '';
          let entry = requestId ? state.entries.find(value => value.report.requestId === requestId) : null;
          reportId = entry?.report.reportId || (uuid.test(requestId) ? requestId : cryptoImpl.randomUUID());
          let destination = entry?.report.destination || (typeof details.sheetUrl === 'string' ? details.sheetUrl : '');
          if (!destination && details.sheetUrl === undefined) {
            try { destination = (await sheetClient.getStatus()).sheetUrl || ''; } catch { /* Keep the report queued without moving it to a later workspace. */ }
          }
          if (!destinationPattern.test(destination)) destination = '';
          const timestamp = new Date().toISOString();
          const report = { version: 1, kind: 'job-tracker-not-saved', reportId,
            ...(requestId ? { requestId } : {}), destination, ...(!destination ? { destinationUnassigned: true } : {}), createdAt: entry?.report.createdAt || timestamp, updatedAt: timestamp,
            status: statuses.has(details.status) ? details.status : 'failed', stage: cleanText(details.stage || 'capture'),
            reason: cleanText(details.reason || 'The job was not saved.'), job: publicJob(job),
            ...(typeof details.model === 'string' ? { model: cleanText(details.model) } : {}),
            ...(typeof details.reasoningEffort === 'string' ? { reasoningEffort: cleanText(details.reasoningEffort) } : {}),
            ...(typeof details.profile === 'string' ? { profile: cleanText(details.profile) } : {}),
            ...(details.research ? { research: sanitize(details.research) } : {}),
            ...(details.error ? { error: sanitize({ code: details.error.code, message: details.error.message }) } : {}),
            ...(typeof details.willRetry === 'boolean' ? { willRetry: details.willRetry } : {}),
            history: entry?.report.history || [] };
          if (entry) report.history = [...report.history, historyEntry(entry.report)].slice(-50);
          else { entry = { report, written: false }; state.entries.push(entry); }
          entry.report = report; entry.written = false;
          await persist(); // Always persist before attempting a filesystem write.
          return { entry, report };
        } catch (error) { return { result: { reportId: reportId || null, written: false, queued: true, warning: warning(error) } }; }
      }).then(queued => finishQueued(queued, deferDelivery));
    }
    function flush() {
      if (flushing) return flushing;
      const operation = (async () => {
        try {
          const results = [], attempted = new Set();
          for (;;) {
            const pending = await serial(async () => {
              await load(); await persist();
              return state.entries.filter(entry => !entry.written && !attempted.has(entry.report)).map(entry => ({ entry, report: entry.report }));
            });
            if (!pending.length) break;
            for (const { entry, report } of pending) {
              attempted.add(report);
              results.push(await writeEntry(entry, report));
            }
          }
          return { written: results.filter(value => value.written).length, queued: state.entries.filter(value => !value.written).length,
            warnings: results.filter(value => value.warning).map(value => value.warning) };
        } catch (error) { return { written: 0, queued: state?.entries.length || 0, warnings: [warning(error)] }; }
      })();
      const result = operation.finally(() => { if (flushing === result) flushing = null; });
      flushing = result;
      return result;
    }
    function resolve(requestId, { deferDelivery = false } = {}) {
      return serial(async () => {
        try {
          await load();
          const entry = state.entries.find(value => value.report.requestId === requestId && ['pending', 'save-unconfirmed'].includes(value.report.status));
          if (!entry) return { result: { resolved: false } };
          const previous = entry.report;
          entry.report = { ...previous, updatedAt: new Date().toISOString(), status: 'saved', stage: 'saved',
            reason: 'The job was saved successfully after retry.', willRetry: false,
            history: [...previous.history, historyEntry(previous)].slice(-50) };
          entry.written = false;
          await persist();
          return { entry, report: entry.report };
        } catch (error) { return { result: { resolved: false, queued: true, warning: warning(error) } }; }
      }).then(queued => finishQueued(queued, deferDelivery, { resolved: true }));
    }
    return Object.freeze({ record, flush, resolve });
  }
  root.JobFailureReports = Object.freeze({ create, ALARM });
})(globalThis);
