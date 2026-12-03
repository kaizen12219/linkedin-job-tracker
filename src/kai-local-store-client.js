(function registerKaiLocalStoreClient(root) {
  'use strict';
  const normalize = value => String(value || '').replace(/\s+/gu, ' ').trim();
  const companyKey = value => normalize(value).toLocaleLowerCase('en-US');
  const fail = (message, code = 'LOCAL_STORE_UNAVAILABLE', details) => Object.assign(new Error(message), { code, details });
  const recordName = /^(?:row-\d+|capture-[a-f0-9-]{36})\.json$/u;
  const nonBlockingStatuses = new Set(['trashed', 'deleted', 'restricted', 'clearance', 'location restriction', 'location-restriction',
    'on-site', 'onsite', 'language', 'not applicable', 'not-applicable']);
  const blocksCompany = job => !job.trashMarked && !nonBlockingStatuses.has(companyKey(job.status));
  const factText = value => typeof value === 'string' ? normalize(value).slice(0, 2000) : '';
  function profileFacts(snapshot) {
    const facts = [];
    for (const [index, entry] of (Array.isArray(snapshot.jobs) ? snapshot.jobs : []).entries()) {
      if (!entry || typeof entry !== 'object') continue;
      const company = factText(entry.company), title = factText(entry.title), dateRange = factText(entry.dateRange);
      const description = [entry.description, ...(Array.isArray(entry.bullets) ? entry.bullets : [])]
        .filter(value => typeof value === 'string').map(normalize).filter(Boolean).join('\n').slice(0, 4000);
      if (company || title || dateRange || description) facts.push({ id: `work:${index}`, type: 'employment', company, title, dateRange,
        ...(description ? { description } : {}) });
    }
    for (const [index, entry] of (Array.isArray(snapshot.education) ? snapshot.education : []).entries()) {
      if (!entry || typeof entry !== 'object') continue;
      const degree = factText(entry.degree), institution = factText(entry.institution);
      if (degree || institution) facts.push({ id: `education:${index}`, type: 'education', degree, institution });
    }
    for (const [index, entry] of (Array.isArray(snapshot.skills) ? snapshot.skills : []).entries()) {
      const name = factText(typeof entry === 'string' ? entry : entry?.name);
      if (name) facts.push({ id: `skill:${index}`, type: 'skill', name });
    }
    for (const [index, entry] of (Array.isArray(snapshot.certifications) ? snapshot.certifications : []).entries()) {
      const name = factText(typeof entry === 'string' ? entry : entry?.name ?? entry?.title), issuer = factText(entry?.issuer);
      if (name) facts.push({ id: `certification:${index}`, type: 'certification', name, issuer });
    }
    if (facts.length > 200) throw fail('The saved profile contains too many facts for this research request.', 'PROFILE_CONTEXT_UNAVAILABLE');
    return facts;
  }
  function create({ folderAccess = ApplicantAllyFolder, cryptoImpl = crypto, locks = navigator.locks, storage = globalThis.chrome?.storage.local } = {}) {
    let tail = Promise.resolve();
    let reportTail = Promise.resolve();
    let targetIdentity = '';
    async function init() { /* Folder handles are read afresh after worker restarts. */ }
    async function workspace() {
      const handle = await folderAccess.read();
      if (!handle) throw fail('Choose your ApplicantAlly data folder in Folder settings.', 'CONFIG_REQUIRED');
      if (await handle.queryPermission({ mode: 'readwrite' }) !== 'granted')
        throw fail('Allow access to your ApplicantAlly folder in Folder settings.');
      try {
        const result = await folderAccess.resolve(handle);
        let jobs = result.directory;
        for (const part of result.descriptor.jobsDirectory.split('/')) jobs = await jobs.getDirectoryHandle(part);
        return { ...result, jobs };
      } catch (error) { throw fail('The ApplicantAlly folder needs attention: ' + error.message, 'INVALID_FILE_STORE'); }
    }
    async function enabledProfilesAt(folder) {
      const library = await folder.directory.getDirectoryHandle('profile-library');
      // settings.json is authoritative; registry.json supports older app folders.
      let registry;
      try { registry = await folderAccess.readJson(library, 'settings.json'); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; registry = await folderAccess.readJson(library, 'registry.json'); }
      if (registry.version !== 1 || !Array.isArray(registry.profiles)) throw fail('The profile registry is invalid.', 'INVALID_FILE_STORE');
      if (registry.profiles.some(profile => !profile || typeof profile !== 'object' || Array.isArray(profile)))
        throw fail('The profile registry contains invalid profiles.', 'INVALID_FILE_STORE');
      const active = registry.profiles.filter(profile => profile.enabled !== false);
      if (active.some(profile => typeof profile.key !== 'string' || !profile.key.trim() || profile.key.length > 200 ||
          typeof profile.label !== 'string' || !profile.label.trim() || profile.label.length > 200) || new Set(active.map(profile => profile.key)).size !== active.length)
        throw fail('The profile registry contains invalid or duplicate profiles.', 'INVALID_FILE_STORE');
      return { library, active };
    }
    async function optionsAt(folder) {
      const { active } = await enabledProfilesAt(folder);
      return { profiles: active.map(profile => profile.key), profileLabels: Object.fromEntries(active.map(profile => [profile.key, profile.label])),
        statuses: ['added', 'validated', 'tailored', 'applied', 'interviewed', 'trashed'] };
    }
    // Load factual evidence only when automatic profile research asks for it.
    // Ordinary status/options and non-US capture retain their existing behavior.
    async function getProfileCandidates() {
      const folder = await workspace();
      let enabled;
      try { enabled = await enabledProfilesAt(folder); }
      catch { throw fail('The enabled registered profiles could not be read from ApplicantAlly.', 'PROFILE_CONTEXT_UNAVAILABLE'); }
      const candidates = [], unavailable = [];
      for (const entry of enabled.active) {
        const identity = { profileId: entry.key, label: entry.label };
        try {
          if (typeof entry.key !== 'string' || typeof entry.label !== 'string' ||
              !/^[a-f0-9]{64}$/u.test(entry.revision || ''))
            throw fail('The registered profile has no valid saved revision.', 'PROFILE_CONTEXT_UNAVAILABLE');
          const snapshots = await enabled.library.getDirectoryHandle('snapshots');
          let file;
          try { file = await (await snapshots.getFileHandle(entry.revision + '.json')).getFile(); }
          catch { throw fail('The registered profile’s saved revision is missing or unreadable.', 'PROFILE_CONTEXT_UNAVAILABLE'); }
          if (file.size > 1000000) throw fail('The saved profile revision exceeds the research size limit.', 'PROFILE_CONTEXT_UNAVAILABLE');
          const raw = await file.text();
          const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : new TextEncoder().encode(raw);
          const digest = await cryptoImpl.subtle.digest('SHA-256', bytes);
          const revision = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
          if (revision !== entry.revision) throw fail('The saved profile revision does not match its registered fingerprint.', 'PROFILE_CONTEXT_UNAVAILABLE');
          let snapshot;
          try { snapshot = JSON.parse(raw); }
          catch { throw fail('The saved profile revision is not valid JSON.', 'PROFILE_CONTEXT_UNAVAILABLE'); }
          if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || snapshot.id !== (entry.profileId || entry.key))
            throw fail('The saved profile identity does not match the registered profile.', 'PROFILE_CONTEXT_UNAVAILABLE');
          const facts = profileFacts(snapshot);
          if (!facts.length) throw fail('The saved profile contains no documented work, education, skills or certifications.', 'PROFILE_CONTEXT_UNAVAILABLE');
          candidates.push({ ...identity, revision, facts });
        } catch (error) {
          unavailable.push({ ...identity, reason: error.code === 'PROFILE_CONTEXT_UNAVAILABLE' ? error.message
            : 'The registered profile’s saved facts could not be verified.' });
        }
      }
      // A profile can be disabled or replaced while its snapshot is loading.
      // Do not freeze a context from a mixture of old and new library settings.
      const current = await enabledProfilesAt(folder);
      const revisionState = active => active.map(p => [p.key, p.label, p.profileId || p.key, p.revision]);
      if (JSON.stringify(revisionState(current.active)) !== JSON.stringify(revisionState(enabled.active)))
        throw fail('The registered profiles changed while their facts were loading. Retry this capture.', 'PROFILE_CONTEXT_UNAVAILABLE');
      return { candidates, unavailable };
    }
    async function recordsAt(folder, { includeDeleted = false } = {}) {
      const records = [];
      for await (const [name, handle] of folder.jobs.entries()) {
        if (handle.kind !== 'file' || !recordName.test(name)) continue;
        try {
          const raw = await (await handle.getFile()).text();
          if (!raw) continue;
          const record = JSON.parse(raw);
          if (record.version !== 1 || !['job', 'capture'].includes(record.kind) || !record.job) throw new Error('Invalid record.');
          if (!record.deleted || includeDeleted) records.push({ name, record });
        } catch (error) { throw fail(`Cannot read job file ${name}. Retry after the file has finished saving.`, 'LOCAL_STORE_UNAVAILABLE'); }
      }
      return records;
    }
    function duplicateIn(records, company) {
      const found = records.filter(value => !value.record.deleted).map(value => value.record.job).filter(job => blocksCompany(job) && companyKey(job.company) === companyKey(company))
        .sort((a, b) => (Number(b.rowNumber) || 0) - (Number(a.rowNumber) || 0))[0];
      return found ? { rowNumber: found.rowNumber || null, company: found.company, jobTitle: found.jobTitle, status: found.status,
        jobDescriptionPreview: String(found.jobDescription || '').slice(0, 280) } : null;
    }
    async function getOptions() { return optionsAt(await workspace()); }
    async function getStatus() {
      targetIdentity ||= (await storage?.get('applicantAllyFolderIdentity'))?.applicantAllyFolderIdentity || '';
      const configured = Boolean(await folderAccess.read());
      try {
        const folder = await workspace();
        targetIdentity = `applicantally-file:${folder.descriptor.storeId}`;
        await storage?.set({ applicantAllyFolderIdentity: targetIdentity });
        return { configured: true, connection: 'connected', mode: 'files', sheetTitle: 'ApplicantAlly data folder',
          sheetUrl: targetIdentity, entries: [], profileOptions: await optionsAt(folder) };
      } catch (error) { return { configured, connection: configured ? 'offline' : 'unconfigured', mode: 'files',
        sheetUrl: targetIdentity, entries: [], error: { code: error.code, message: error.message } }; }
    }
    async function configure() { return getStatus(); }
    async function clearConfiguration() { await folderAccess.clear(); targetIdentity = ''; await storage?.remove('applicantAllyFolderIdentity'); return getStatus(); }
    async function lookupDuplicate(company) { return { duplicate: duplicateIn(await recordsAt(await workspace()), company) }; }
    async function getCompanies({ revision = '' } = {}) {
      const records = await recordsAt(await workspace());
      const companies = [...new Map(records.filter(({ record }) => blocksCompany(record.job))
        .filter(({ record }) => normalize(record.job.company)).map(({ record }) => [companyKey(record.job.company), normalize(record.job.company)])).values()]
        .sort((a, b) => a.localeCompare(b));
      const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(companies)));
      const current = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      return current === revision ? { revision: current, unchanged: true } : { companies, revision: current, unchanged: false };
    }
    function saveJob(input, { profile = '', requestId = cryptoImpl.randomUUID(), sheetUrl = '', replayOnly = false } = {}) {
      const save = async () => {
        const folder = await workspace();
        if (sheetUrl && sheetUrl !== `applicantally-file:${folder.descriptor.storeId}`)
          throw fail('The ApplicantAlly destination changed after this job was captured. Nothing was saved.', 'SAVE_DESTINATION_CHANGED');
        if (!/^[a-f0-9-]{36}$/u.test(requestId)) throw fail('Invalid capture identity.', 'INVALID_CAPTURE_REQUEST');
        const name = `capture-${requestId}.json`;
        const records = await recordsAt(folder, { includeDeleted: true });
        const existing = records.find(value => value.name === name || value.record.job.captureRequestId === requestId);
        if (existing?.record.deleted) throw fail('This captured job was deleted in ApplicantAlly.', 'CAPTURE_DELETED');
        if (existing) return { inserted: false, replayed: true, job: existing.record.job, rowNumber: existing.record.job.rowNumber || null };
        if (replayOnly) throw fail('The research result expired before a job was saved. Nothing was added.', 'RESEARCH_RESULT_EXPIRED');
        const job = { company: normalize(input.company), jobTitle: normalize(input.jobTitle || input.title),
          jobDescription: String(input.jobDescription || input.description || '').trim(), applyUrl: normalize(input.applyUrl),
          info: String(input.info || ''), profile, status: 'added',
          date: '', addedBy: 'Job Tracker', captureRequestId: requestId };
        if (!job.company || !job.jobTitle || !job.jobDescription || job.company.length > 1000 || job.jobTitle.length > 1000 ||
          job.jobDescription.length > 49000 || job.applyUrl.length > 4096 || job.info.length > 49000)
          throw fail('Enter a complete job within the field limits.', 'INVALID_CAPTURE_REQUEST');
        if (profile && !(await optionsAt(folder)).profiles.includes(profile)) throw fail('Select an active profile from ApplicantAlly.', 'PROFILE_NOT_FOUND');
        const duplicate = duplicateIn(records, job.company);
        if (duplicate) throw fail('This company already has a recorded job.', 'DUPLICATE_COMPANY', { duplicate });
        const handle = await folder.jobs.getFileHandle(name, { create: true });
        const writable = await handle.createWritable({ mode: 'exclusive' });
        try {
          await writable.write(JSON.stringify({ version: 1, kind: 'capture', createdAt: new Date().toISOString(), job }));
          await writable.close();
        } catch (error) { await writable.abort().catch(() => {}); throw fail('The job file could not be saved: ' + error.message); }
        const confirmed = JSON.parse(await (await handle.getFile()).text());
        if (confirmed.job?.captureRequestId !== requestId || confirmed.deleted) throw fail('The file save was not confirmed.', 'TRACKER_SAVE_UNCONFIRMED');
        return { inserted: true, replayed: false, job: confirmed.job, rowNumber: confirmed.job.rowNumber || null };
      };
      const run = () => locks?.request ? locks.request('applicantally-job-save', save) : save();
      const result = tail.then(run, run); tail = result.catch(() => {}); return result;
    }
    function saveFailureReport(report, { sheetUrl } = {}) {
      const save = async () => {
        // Report identities are filenames, so accept only a canonical UUID.
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(report?.reportId || ''))
          throw fail('Invalid failure report identity.', 'INVALID_FAILURE_REPORT');
        if (!sheetUrl || report.destination !== sheetUrl) throw fail('The failure report has no original destination.', 'REPORT_DESTINATION_REQUIRED');
        const folder = await workspace();
        if (`applicantally-file:${folder.descriptor.storeId}` !== sheetUrl)
          throw fail('Choose the original ApplicantAlly data folder to save this failure report.', 'REPORT_DESTINATION_CHANGED');
        const reports = await folder.directory.getDirectoryHandle('job-tracker-reports', { create: true });
        const failures = await reports.getDirectoryHandle('not-saved', { create: true });
        const handle = await failures.getFileHandle(`${report.reportId}.json`, { create: true });
        const writable = await handle.createWritable({ mode: 'exclusive' });
        try {
          await writable.write(JSON.stringify(report, null, 2) + '\n');
          await writable.close();
        } catch (error) { await writable.abort().catch(() => {}); throw fail('The failure report could not be saved: ' + error.message, 'FAILURE_REPORT_WRITE_FAILED'); }
        const confirmed = JSON.parse(await (await handle.getFile()).text());
        if (confirmed.reportId !== report.reportId || confirmed.updatedAt !== report.updatedAt)
          throw fail('The failure report save was not confirmed.', 'FAILURE_REPORT_WRITE_FAILED');
        return { written: true, reportId: report.reportId };
      };
      const run = () => locks?.request ? locks.request('applicantally-failure-report-save', save) : save();
      const result = reportTail.then(run, run); reportTail = result.catch(() => {}); return result;
    }
    return Object.freeze({ init, configure, clearConfiguration, getOptions, getProfileCandidates, lookupDuplicate, getCompanies, saveJob, saveFailureReport, getStatus });
  }
  root.KaiLocalStoreClient = Object.freeze({ create });
})(globalThis);
