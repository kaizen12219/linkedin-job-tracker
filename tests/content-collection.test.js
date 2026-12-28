const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const collectionLocks = require("./fixtures/collection-locks.js");
const root = path.resolve(__dirname, "..");
const SEARCH = "https://www.linkedin.com/jobs/search-results/?keywords=developer";
const item = (id, extra = {}) => ({ id: String(id), company: `Company ${id}`, title: `Engineer ${id}`, description: `Job ${id}. ` + "Build useful software for our customers. ".repeat(15), ...extra });
function fixture(t, pages, { modern = false, nextLoads = true, lazy = null, covered = false, restoredVisited = [], renderDelay = 0, holdCapture = false,
  standaloneTitle = false, dismissRemovesCard = false, reportError = false, holdReport = false, detailTransition = null, detailRenderDelay = 450,
  dismissCancelsDetails = false, lazyDescriptionDelay = null, publicDescription = null, holdPublicDescription = false,
  locks = collectionLocks(), runId = "authorized-run", initialJob = null } = {}) {
  const dom = new JSDOM("<html><body><div class='jobs-search-results-list' style='overflow-y:auto'><ul></ul><nav class='jobs-search-pagination'></nav></div><div class='jobs-details'></div></body></html>", { url: SEARCH, runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const window = dom.window, document = window.document;
  let time = 0, timerId = 0, page = 0, scrollTop = 0, hidden = false;
  const timers = new Map(), captures = [], selections = [], dismissals = [], nextClicks = [], messages = [], listeners = [], notices = [];
  const detailRenders = [];
  const detailReveals = [];
  let pendingDescription = null;
  const dismissedIds = new Set();
  const append = document.documentElement.append.bind(document.documentElement);
  document.documentElement.append = (...nodes) => {
    for (const node of nodes) if (node.dataset?.collectionNotice) notices.push({ text: node.textContent, tone: node.dataset.collectionNotice, time });
    append(...nodes);
  };
  const tracked = new Set();
  let releaseCapture;
  let releaseReport;
  let releasePublicDescription;
  const publicAttempts = new Map();
  let state = { id: runId, searchKey: window.location.href, visited: [...restoredVisited], pages: [], counts: { saved: 0, researching: 0, skipped: 0 } };
  window.Date.now = () => time; window.Math.random = () => 0.5;
  window.setTimeout = (callback, delay) => { timers.set(++timerId, { callback, at: time + Number(delay || 0) }); return timerId; };
  window.clearTimeout = (id) => timers.delete(id); window.setInterval = () => 0;
  window.MutationObserver = class { observe() {} };
  Object.defineProperty(document, "hidden", { get: () => hidden });
  const leases = locks;
  Object.defineProperty(window.navigator, "locks", { value: locks });
  const scroller = document.querySelector(".jobs-search-results-list");
  Object.defineProperties(scroller, { scrollTop: { get: () => scrollTop, set: (value) => { scrollTop = value; } }, clientHeight: { get: () => 300 }, scrollHeight: { get: () => 700 } });
  scroller.scrollTo = ({ top }) => {
    scrollTop = top;
    if (lazy && page === 0 && top >= 400 && !pages[0].some((job) => job.id === lazy.id)) {
      window.setTimeout(() => { pages[0].push(lazy); render(); }, 700);
    }
  };
  window.HTMLElement.prototype.scrollIntoView = function () {
    if (this.closest(".jobs-details")) {
      detailReveals.push({ time });
      if (pendingDescription && !pendingDescription.started) {
        const pending = pendingDescription; pending.started = true;
        window.setTimeout(() => { if (pending.body.isConnected) pending.body.textContent = pending.job.description; }, lazyDescriptionDelay);
      }
      return;
    }
    scrollTop = this.matches("[data-job-id], [componentkey]") ? 0 : 400;
  };
  const rect = (left, top, width, height) => ({ left, right: left + width, top, bottom: top + height, width, height, x: left, y: top });
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.matches("[data-job-id], [componentkey]")) return rect(20, 100 + Number(this.dataset.index) * 80 - scrollTop, 320, 75);
    if (this.matches("button[aria-label^='Dismiss '], button[aria-label^='Undo']")) {
      const bounds = this.parentElement.getBoundingClientRect(); return rect(bounds.right - 26, bounds.top + 6, 20, 20);
    }
    if (this.getAttribute("aria-label") === "View next page") return rect(260, 650 - scrollTop, 80, 35);
    if (this.matches(".job-card-list__title--link")) { const bounds = this.parentElement.getBoundingClientRect(); return rect(bounds.left, bounds.top, 300, 25); }
    if (this === scroller) return rect(0, 100, 360, 300);
    if (this.closest("[data-job-tracker-collection]")) return rect(680, 18, 300, 100);
    return rect(0, 0, 0, 0);
  };
  document.elementFromPoint = (x, y) => covered ? document.body : [...document.querySelectorAll("button[aria-label^='Dismiss '], button[aria-label^='Undo']"), ...document.querySelectorAll("[data-job-id], [componentkey], button[aria-label='View next page']")].find((node) => {
    const bounds = node.getBoundingClientRect(); return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
  }) || document.body;
  function details(job) {
    document.title = `${job.title} | ${job.company} | LinkedIn`;
    const target = document.querySelector(".jobs-details");
    if (job.descriptionComponentKey) target.setAttribute("data-sdui-screen", "com.linkedin.sdui.flagshipnav.jobs.SemanticJobDetails");
    else target.removeAttribute("data-sdui-screen");
    const heading = standaloneTitle ? "p" : "h1";
    const apply = job.applyUrl ? `<a href='${job.applyUrl}'>Apply</a>` : `<button>${job.easy ? "Easy Apply" : "Apply"}</button>`;
    const about = job.descriptionComponentKey
      ? `<div componentkey='${job.descriptionComponentKey}'><div><div><h2>About the job</h2></div><div data-testid='expandable-text-box'></div></div></div>`
      : "<section componentkey='JobDetails_AboutTheJob'><h2>About the job</h2><div class='jobs-description__content'><div class='jobs-box__html-content' data-testid='expandable-text-box'></div></div></section>";
    target.innerHTML = `<div class='job-details-jobs-unified-top-card'><${heading}><a href='/jobs/view/${job.id}/'>${job.title}</a></${heading}><a href='/company/${job.id}/'>${job.company}</a><button>${job.workplace || "Remote"}</button>${apply}</div>${about}`;
    const body = target.querySelector("[data-testid='expandable-text-box']");
    body.textContent = lazyDescriptionDelay === null ? job.description : "";
    pendingDescription = lazyDescriptionDelay === null ? null : { body, job, started: false };
    detailRenders.push({ id: job.id, time });
  }
  function render() {
    const list = document.querySelector("ul"); list.replaceChildren();
    pages[page].forEach((job, index) => {
      const card = document.createElement(modern ? "div" : "li"); card.dataset.index = index;
      if (modern) {
        card.setAttribute("role", "button"); card.setAttribute("componentkey", `job-card-component-ref-${job.id}`);
        card.innerHTML = `<p><span aria-hidden='true'>${job.title}</span></p><p>${job.company}</p><p>United Kingdom (Remote)</p>`;
      } else {
        card.setAttribute("data-occludable-job-id", job.id); card.dataset.jobId = job.id;
        card.innerHTML = `<a class='job-card-list__title--link' href='/jobs/view/${job.id}/'>${job.title}</a><p data-test-job-card-company-name>${job.company}</p>`;
      }
      const button = document.createElement("button"); button.textContent = job.dismissed ? "Undo" : "×";
      button.setAttribute("aria-label", job.dismissed ? `Undo dismissal of ${job.title} job` : `Dismiss ${job.title} job`);
      if (job.dismissed) { const hint = document.createElement("span"); hint.textContent = "We won’t recommend this job anymore."; card.append(hint); }
      button.addEventListener("click", (event) => {
        event.stopPropagation(); dismissals.push(job.id);
        assert.equal(button.textContent, "×", "collection must never click Undo");
        job.dismissed = true;
        dismissedIds.add(job.id);
        button.textContent = "Undo"; button.setAttribute("aria-label", `Undo dismissal of ${job.title} job`);
        card.setAttribute("aria-disabled", "true"); card.style.opacity = "0.5";
        const hint = document.createElement("span"); hint.textContent = "We won’t recommend this job anymore."; card.append(hint);
        if (dismissRemovesCard) card.remove();
      });
      if (!job.dismissed || !job.dismissalNoticeOnly) card.append(button);
      card.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        event.preventDefault(); selections.push({ id: job.id, time, target: event.target.tagName });
        window.history.replaceState({}, "", `${SEARCH}&start=${page * 25}&currentJobId=${job.id}`);
        window.setTimeout(() => {
          if (dismissCancelsDetails && dismissedIds.has(job.id)) return;
          if (detailTransition) detailTransition(job, { document, window, renderDetails: details });
          else details(job);
        }, detailRenderDelay);
      }); list.append(card);
    });
    const pagination = document.querySelector("nav"); pagination.innerHTML = `<button aria-current='page'>${page + 1}</button><button aria-label='View next page'>Next</button>`;
    const next = pagination.querySelector("button[aria-label]"); next.disabled = page === pages.length - 1;
    next.addEventListener("click", () => {
      nextClicks.push(page);
      if (nextLoads) window.setTimeout(() => { page++; scrollTop = 0; window.history.replaceState({}, "", `${SEARCH}&start=${page * 25}`); render(); }, 800);
    });
  }
  if (renderDelay) window.setTimeout(render, renderDelay); else render();
  if (initialJob) window.history.replaceState({}, "", `${SEARCH}&currentJobId=${initialJob.id}`);
  details(initialJob || item(999));
  window.chrome = { runtime: {
    onMessage: { addListener(listener) { listeners.push(listener); } },
    async sendMessage(message) {
      messages.push(structuredClone(message));
      if (message.type === "KAI_TRACKER_NOT_SAVED") {
        if (reportError) throw new Error("The report folder is unavailable.");
        if (holdReport) { holdReport = false; await new Promise(resolve => { releaseReport = resolve; }); }
        return { ok: true, result: { reported: true } };
      }
      if (message.type === "KAI_TRACKER_DESCRIPTION") {
        const selected = pages.flat().find(job => job.id === message.job.jobId);
        const attempt = (publicAttempts.get(selected.id) || 0) + 1; publicAttempts.set(selected.id, attempt);
        const reply = typeof publicDescription === "function" ? publicDescription(selected, attempt) : publicDescription;
        if (!reply) return { ok: false, error: { message: "No public description is available in this fixture." } };
        if (holdPublicDescription) { holdPublicDescription = false; await new Promise(resolve => { releasePublicDescription = resolve; }); }
        if (reply.error) return { ok: false, error: { message: reply.error } };
        const body = { ...selected, ...reply };
        const html = reply.html || `<html><head><link rel='canonical' href='https://www.linkedin.com/jobs/view/${body.id}/'></head><body><main>
          <section class='top-card-layout'><h1 class='top-card-layout__title'>${body.title}</h1><a class='topcard__org-name-link' href='/company/test/'>${body.company}</a></section>
          ${reply.closed ? '<p>No longer accepting applications</p>' : ''}<section class='description'><div class='description__text'><div class='show-more-less-html__markup'>${body.description}</div></div></section>
          </main></body></html>`;
        return { ok: true, result: { jobId: reply.responseJobId || selected.id,
          sourceUrl: reply.sourceUrl || `https://www.linkedin.com/jobs/view/${selected.id}/`, html } };
      }
      if (message.type === "KAI_TRACKER_RUN_STATE") return { ok: true, result: { state: structuredClone(state) } };
      if (message.type === "KAI_TRACKER_RUN_WAIT") return new Promise((resolve) => {
        const senderSearchKey = window.JobCapturePolicy.sourceSearchKey(window.location.href);
        timers.set(++timerId, { at: time + message.milliseconds,
          callback: () => resolve({ ok: true, result: { stopped: state?.id !== message.runId || state.searchKey !== senderSearchKey } }) });
      });
      if (message.type === "KAI_TRACKER_RUN_CHECKPOINT") { const stopped = state?.id !== message.runId; if (!stopped) state = structuredClone(message.state); return { ok: true, result: { stopped } }; }
      if (message.type === "KAI_TRACKER_RUN_END") { if (state?.id === message.runId) state = null; return { ok: true, result: { stopped: true } }; }
      if (message.type === "KAI_TRACKER_CAPTURE") {
        captures.push({ job: structuredClone(message.job), time, runId: message.runId });
        if (holdCapture) { holdCapture = false; await new Promise((resolve) => { releaseCapture = resolve; }); }
        if (window.JobCapturePolicy.roleSkipReason(message.job)) return { ok: true, result: { status: "skipped" } };
        if (!message.job.isEasyApply && message.job.workplaceType === "remote") tracked.add(message.job.company);
        return { ok: true, result: { status: message.job.isEasyApply || message.job.workplaceType !== "remote" ? "researching" : "inserted" } };
      }
      if (message.type === "KAI_TRACKER_CLASSIFY_COMPANIES") return { ok: true, result: { companies: message.companies.map((company) => ({ company, banned: company === "Blocked", duplicate: tracked.has(company) ? { company } : null })) } };
      throw new Error(`Unexpected message: ${message.type}`);
    }
  } };
  for (const file of ["capture-policy.js", "scraper.js", "job-collector.js", "content.js"]) window.eval(fs.readFileSync(path.join(root, "src", file), "utf8"));
  return { document, window, captures, selections, dismissals, nextClicks, messages, listeners, timers, notices, leases, detailRenders, detailReveals,
    releaseCapture() { releaseCapture(); },
    releaseReport() { releaseReport(); },
    releasePublicDescription() { releasePublicDescription(); },
    restart(id = "new-run") {
      state = { id, searchKey: SEARCH, visited: [], pages: [], counts: { saved: 0, researching: 0, skipped: 0 } };
      return new Promise((resolve) => listeners[0]({ type: "KAI_TRACKER_RUN_START", state }, {}, resolve));
    },
    hide(value) { hidden = value; },
    async advance(amount) {
      const until = time + amount; await new Promise((resolve) => setImmediate(resolve));
      for (;;) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]); time = next[1].at; next[1].callback(); await new Promise((resolve) => setImmediate(resolve));
      }
      time = until;
    }
  };
}
function changeDetailHeader(document, job) {
  document.title = `${job.title} | ${job.company} | LinkedIn`;
  const header = document.querySelector(".job-details-jobs-unified-top-card");
  const title = header.querySelector("a[href*='/jobs/view/']");
  title.href = `/jobs/view/${job.id}/`; title.textContent = job.title;
  const company = header.querySelector("a[href*='/company/']");
  company.href = `/company/${job.id}/`; company.textContent = job.company;
}

function coverCardAfterSelection(harness, id) {
  const hitTest = harness.document.elementFromPoint;
  harness.document.elementFromPoint = (x, y) => {
    const hit = hitTest(x, y);
    const card = hit?.closest("[data-job-id], [componentkey^='job-card-component-ref-']");
    if (harness.selections.some(selection => selection.id === id) &&
      (card?.dataset.jobId === id || card?.getAttribute("componentkey") === `job-card-component-ref-${id}`)) return harness.document.body;
    return hit;
  };
}

const identicalBigId = { company: "BigID", title: "Senior Software Engineer", easy: true,
  description: "Design and build production data services, maintain automated tests, and improve service reliability. ".repeat(2) };

test("LinkedIn continues collecting when a card changes only the search route and selection parameters", async t => {
  const h = fixture(t, [[item(1), item(2)]], { modern: true, detailTransition(job, { window, renderDetails }) {
    window.history.replaceState({}, "", `/jobs/search?keywords=developer&currentJobId=${job.id}&alternateChannel=search&isJobSearch=false`);
    renderDetails(job);
  } });
  await h.advance(100_000);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["1", "2"]);
});

test("LinkedIn waits for semantic search to restore the keyword after selecting a card", async t => {
  const h = fixture(t, [[item(1), item(2)]], { modern: true, detailTransition(job, { window, renderDetails }) {
    const url = `/jobs/search-results/?origin=SEMANTIC_SEARCH_LANDING_PAGE&currentJobId=${job.id}`;
    window.history.replaceState({}, "", url);
    renderDetails(job);
    window.setTimeout(() => window.history.replaceState({}, "", `${url}&keywords=developer`), 750);
  } });
  await h.advance(100_000);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["1", "2"]);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

for (const [description, nextParams] of [
  ["the keyword stays missing", null],
  ["a different keyword appears", { keywords: "designer" }],
  ["a filter changes", { f_WT: "2" }],
  ["the URL points to a different card while the keyword is missing", { currentJobId: "999" }]
]) test(`LinkedIn stops collecting when ${description} during a semantic search transition`, async t => {
  const h = fixture(t, [[item(1), item(2)]], { modern: true, detailTransition(job, { window, renderDetails }) {
    const url = new URL(`/jobs/search-results/?origin=SEMANTIC_SEARCH_LANDING_PAGE&currentJobId=${job.id}`, SEARCH);
    window.history.replaceState({}, "", url);
    renderDetails(job);
    if (nextParams) window.setTimeout(() => {
      for (const [key, value] of Object.entries(nextParams)) url.searchParams.set(key, value);
      window.history.replaceState({}, "", url);
    }, 750);
  } });
  await h.advance(8_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["1"]);
  assert.equal(h.captures.length, 0);
  assert.match(h.notices.at(-1).text, /The search changed/u);
});

const beaconCardTitle = 'Senior Authentication / Identity Security Engineer';
test("LinkedIn uses the entire pipe-separated role and company in the tab title", async t => {
  const title = "Senior Software Engineer - Platform InfraSec | US | Remote";
  const company = "Grafana Labs | Engineering";
  const h = fixture(t, [[item(1, { title, company })]], { detailTransition(job, { renderDetails }) {
    renderDetails({ ...job, id: "999" });
  } });
  await h.advance(100_000);
  assert.deepEqual(h.captures.map(({ job }) => [job.jobId, job.title, job.company]), [["1", title, company]]);
});

const beaconDetailTitle = 'Remote-Sr Authentication / Identity Security Engineer';
for (const fallback of [false, true]) test(`a verified LinkedIn job accepts the observed Senior/Remote-Sr title variation (public fallback: ${fallback})`, async (t) => {
  const job = item(4480735630, { company: 'Beacon Hill', title: beaconCardTitle, ...(fallback ? { description: '' } : {}) });
  const description = 'Build and maintain secure production authentication services and test enterprise identity integrations.';
  const h = fixture(t, [[job, item(2)]], { detailTransition(current, context) {
    context.renderDetails(current.id === job.id ? { ...current, title: beaconDetailTitle } : current);
  }, publicDescription: fallback ? { title: beaconDetailTitle, description } : null });
  await h.advance(100000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [job.id, '2']);
  assert.equal(h.captures[0].job.title, beaconDetailTitle, 'the actual title remains unchanged in captured job data');
  assert.equal(h.document.querySelector(`[data-job-id='${job.id}'] .job-card-list__title--link`).textContent, beaconCardTitle);
  if (fallback) {
    assert.equal(h.captures[0].job.description, description);
    assert.equal(h.captures[0].job.selectorsUsed.description, 'verified-public-job-page');
  }
  assert.equal(h.messages.some(message => message.type === 'KAI_TRACKER_NOT_SAVED'), false);
});

for (const changed of [{ company: 'Another employer' }, { title: 'Remote-Sr Frontend Engineer' },
  { title: 'Remote-Staff Authentication / Identity Security Engineer' }]) test(`a narrow title alias cannot bypass a different LinkedIn ${Object.keys(changed)[0]}: ${Object.values(changed)[0]}`, async (t) => {
  const job = item(4480735630, { company: 'Beacon Hill', title: beaconCardTitle });
  const h = fixture(t, [[job, item(2)]], { detailTransition(current, context) {
    context.renderDetails(current.id === job.id ? { ...current, title: beaconDetailTitle, ...changed } : current);
  } });
  coverCardAfterSelection(h, job.id);
  await h.advance(220000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), []);
  const report = h.messages.find(message => message.type === 'KAI_TRACKER_NOT_SAVED' && message.job.jobId === job.id);
  assert.equal(report.reasonCode, 'DETAILS_NOT_CONFIRMED');
  assert.equal(report.job.documentTitle, `${changed.title || beaconDetailTitle} | ${changed.company || job.company} | LinkedIn`);
  assert.deepEqual(h.selections.map(selection => selection.id), [job.id]);
  assert.match(h.notices.at(-1).text, /Stopped at Beacon Hill.*tab title/su);
  assert.match(h.document.querySelector('[data-job-tracker-collection]').textContent, /Stopped at Beacon Hill/u);
  const diagnostic = JSON.parse(report.job.descriptionDiagnostics);
  assert.equal(diagnostic.scrapedTitle, changed.title || beaconDetailTitle);
  assert.equal(diagnostic.scrapedCompany, changed.company || job.company);
  assert.ok(diagnostic.scrapedTitle.length <= 200 && diagnostic.scrapedCompany.length <= 200);
  assert.equal(h.messages.some(message => message.type === 'KAI_TRACKER_DESCRIPTION'), false);
});

test("collecting an already-open LinkedIn posting does not require its description to change", async t => {
  const aquia = item(4499700663, { company: "Aquia", title: "Senior Data Engineer" });
  const h = fixture(t, [[aquia, item(2)]], { modern: true, standaloneTitle: true, initialJob: aquia,
    detailTransition(job, { renderDetails }) { if (job.id !== aquia.id) renderDetails(job); } });
  await h.advance(100_000);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), [aquia.id, "2"]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_DESCRIPTION"), false);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

test("LinkedIn skips both Square Staff postings before reading their descriptions", async t => {
  const square = { company: "Square", title: "Staff Software Engineer, Payments Acquiring", description: identicalBigId.description };
  const first = item(4477478651, square), second = item(4477495091, square);
  const h = fixture(t, [[first, second, item(3)]], { modern: true, initialJob: first });
  await h.advance(40_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["3"]);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["3"]);
  const reports = h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.deepEqual(reports.map(({ job, reasonCode }) => [job.jobId, reasonCode]), [
    [first.id, "ROLE_TITLE_EXCLUDED"], [second.id, "ROLE_TITLE_EXCLUDED"]
  ]);
  assert.ok(reports.every(report => report.job.description === undefined));
  assert.match(h.notices.at(-1).text, /last results page/u);
});

for (const [transition, shouldCapture] of [["different posting", true], ["shared application link", true], ["loading About section", true],
  ["old About component", false], ["rekeyed old About component", false], ["wrong rendered ID", false]]) {
  test(`LinkedIn verifies NexHealth's identical text during the ${transition} transition`, async t => {
    const title = "Senior Software Engineer, Fullstack, Practice Engineer";
    const listing = { company: "NexHealth", title, description: identicalBigId.description, workplace: "Hybrid" };
    const apply = "https://www.nexhealth.com/careers/open-positions";
    const boston = item(4477870069, { ...listing, descriptionComponentKey: "ff527eb7-f1a3-4b9f-8233-75a0c747030b",
      applyUrl: `${apply}?gh_jid=6219644004&gh_src=a0dc4cd24us` });
    const sf = item(4477856755, { ...listing, descriptionComponentKey: "558a6b23-0682-44dd-9110-c24bec8b7440",
      applyUrl: transition === "shared application link" ? boston.applyUrl : `${apply}?gh_jid=6220068004&gh_src=a0dc4cd24us` });
    const h = fixture(t, [[boston, sf]], { modern: true, standaloneTitle: true, initialJob: boston,
      detailTransition(job, { document, window, renderDetails }) {
        if (job.id === sf.id && ["old About component", "rekeyed old About component"].includes(transition)) {
          changeDetailHeader(document, job);
          document.querySelector(".job-details-jobs-unified-top-card a[href*='gh_jid']").href = job.applyUrl;
          if (transition === "rekeyed old About component") {
            document.querySelector(".jobs-details [componentkey]").setAttribute("componentkey", sf.descriptionComponentKey);
          }
          return;
        }
        renderDetails(job.id === sf.id && transition === "wrong rendered ID" ? { ...job, id: "999" } : job);
        if (job.id === sf.id && transition === "loading About section") {
          const about = document.querySelector(".jobs-details [componentkey]");
          about.setAttribute("aria-busy", "true");
          window.setTimeout(() => about.removeAttribute("aria-busy"), 4_000);
        }
      } });
    if (!shouldCapture) coverCardAfterSelection(h, sf.id);
    await h.advance(200_000);
    const captured = h.captures.map(({ job }) => job.jobId);
    if (shouldCapture) {
      assert.deepEqual(captured, [boston.id, sf.id]);
      assert.equal(h.captures[1].job.applyUrl, sf.applyUrl);
      assert.equal(h.captures[1].job.description, h.captures[0].job.description);
      assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_DESCRIPTION"), false);
      assert.match(h.notices.at(-1).text, /last results page/u);
      if (transition === "loading About section") {
        const selected = h.detailRenders.find(({ id }) => id === sf.id);
        assert.ok(h.captures[1].time >= selected.time + 9_000, "the description loads before the full review");
      }
    } else {
      assert.deepEqual(captured, [boston.id]);
      assert.match(h.notices.at(-1).text, /could not be confirmed/u);
    }
  });
}

test("an unchanged previous description is never captured under a different job ID even after a new DOM render", async (t) => {
  const h = fixture(t, [[item(101, identicalBigId), item(102, { ...identicalBigId, company: "BIGID", title: "SENIOR SOFTWARE ENGINEER" }), item(103)]],
    { modern: true, standaloneTitle: true, dismissRemovesCard: true });
  coverCardAfterSelection(h, "102");
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["101"]);
  assert.equal(h.captures[0].job.jobIdSource, "card");
  assert.deepEqual(h.dismissals, ["101"]);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, "102");
  assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
});

test("a new LinkedIn header cannot authorize an identical description retained in the previous body node", async (t) => {
  const h = fixture(t, [[item(101, identicalBigId), item(102, identicalBigId)]], { detailTransition(job, context) {
    if (job.id === "102") changeDetailHeader(context.document, job);
    else context.renderDetails(job);
  } });
  coverCardAfterSelection(h, "102");
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["101"]);
  const current = h.window.LinkedInJobScraper.scrape(h.document, h.window.location.href);
  assert.equal(current.jobId, "102"); assert.equal(current.jobIdSource, "details");
  assert.equal(current.description, h.captures[0].job.description);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, "102"); assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
});

for (const changed of [{ company: "Different Employer" }, { title: "Different Vacancy" }]) test(`a fresh description render cannot override the wrong selected ${Object.keys(changed)[0]}`, async (t) => {
  const h = fixture(t, [[item(101, identicalBigId), item(102, identicalBigId)]], { detailTransition(job, context) {
    context.renderDetails(job.id === "102" ? { ...job, ...changed } : job);
  } });
  coverCardAfterSelection(h, "102");
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["101"]);
  const current = h.window.LinkedInJobScraper.scrape(h.document, h.window.location.href);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, "102"); assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
});

test("LinkedIn reopens the same card after consecutive load failures, then captures it once", async t => {
  const crewlia = item(4504979117, { company: "Crewlia", title: "Governance, Risk and Compliance Engineer (Remote)" });
  let opens = 0;
  const h = fixture(t, [[crewlia, item(2)]], { modern: true, detailTransition(job, { renderDetails }) {
    if (job.id === crewlia.id && ++opens < 3) {
      renderDetails({ ...item(999), company: "Approach Venture", title: "GNC Engineer", description: "" });
    } else renderDetails(job);
  } });
  await h.advance(400_000);
  assert.deepEqual(h.selections.map(({ id }) => id), [crewlia.id, crewlia.id, crewlia.id, "2"]);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), [crewlia.id, "2"]);
  const loaded = h.detailRenders.find(({ id }) => id === crewlia.id);
  assert.ok(h.captures[0].time >= loaded.time + 5000, "a late retry still gets its full review");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

for (const interruption of ["Stop", "search change"]) test(`LinkedIn retries stop on ${interruption}`, async t => {
  const h = fixture(t, [[item(1, { description: "" }), item(2)]]);
  await h.advance(195_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["1", "1"]);
  if (interruption === "Stop") h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  else h.window.history.replaceState({}, "", "/jobs/search-results/?keywords=different");
  await h.advance(400_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["1", "1"]);
  assert.equal(h.captures.length, 0);
  assert.match(h.notices.at(-1).text, interruption === "Stop" ? /stopped/u : /search changed/u);
});

test("a slow LinkedIn body replacement must change, settle and receive a full review before capture", async (t) => {
  const next = item(102, { ...identicalBigId, description: "Build different production software for the selected job. ".repeat(3) });
  const h = fixture(t, [[item(101, identicalBigId), next]], { detailTransition(job, context) {
    if (job.id !== "102") { context.renderDetails(job); return; }
    changeDetailHeader(context.document, job);
    context.window.setTimeout(() => context.renderDetails(job), 60000);
  } });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["101", "102"]);
  const committed = h.detailRenders.find(render => render.id === "102");
  assert.ok(h.captures[1].time >= committed.time + 5000, "the newly rendered body receives its own review delay");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("slow selected descriptions finish loading before native dismissal can cancel their request", async (t) => {
  const h = fixture(t, [[item(1), item(2, { easy: true })]], { modern: true, standaloneTitle: true,
    detailRenderDelay: 60000, dismissCancelsDetails: true, dismissRemovesCard: true });
  await h.advance(50000);
  assert.deepEqual(h.dismissals, [], "the selected card stays intact throughout the network wait");
  assert.equal(h.captures.length, 0);
  await h.advance(250000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["1", "2"]);
  assert.deepEqual(h.dismissals, ["1", "2"]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("a delayed capture acknowledgment cannot dismiss a card after Escape stops collection", async (t) => {
  const h = fixture(t, [[item(1)]], { holdCapture: true });
  await h.advance(35000);
  assert.equal(h.captures.length, 1);
  assert.deepEqual(h.dismissals, []);
  h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  h.releaseCapture(); await h.advance(10000);
  assert.deepEqual(h.dismissals, []);
  assert.equal(h.captures.length, 1, "the accepted capture is never retried after cancellation");
  assert.match(h.notices.at(-1).text, /stopped/);
});

test("a delayed failure report cannot dismiss a card after Escape stops collection", async (t) => {
  const h = fixture(t, [[item(1, { description: "" })]], { holdReport: true });
  coverCardAfterSelection(h, "1");
  await h.advance(195000);
  assert.equal(h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED").length, 1);
  assert.deepEqual(h.dismissals, []);
  h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  h.releaseReport(); await h.advance(10000);
  assert.deepEqual(h.dismissals, []);
  assert.equal(h.captures.length, 0);
  assert.match(h.notices.at(-1).text, /stopped/);
});

test("unreadable selected descriptions report bounded diagnostics when the card can't reopen", async (t) => {
  const h = fixture(t, [[item(1, { description: "" }), item(2)]]);
  coverCardAfterSelection(h, "1");
  await h.advance(100000);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  await h.advance(95000);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, "1");
  assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.ok(report.job.descriptionDiagnostics.length <= 6000);
  const diagnostics = JSON.parse(report.job.descriptionDiagnostics);
  assert.equal(diagnostics.descriptionLength, 0);
  assert.match(report.job.verificationReason, /description did not finish loading within 180 seconds/u);
  assert.ok(diagnostics.root);
  assert.equal(report.job.description, undefined);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), []);
  assert.deepEqual(h.selections.map(entry => entry.id), ["1"]);
});

test("hidden LinkedIn About skeletons use an exact public description and continue collecting", async (t) => {
  const description = "Design and build Java integration services. Requires five years of professional software engineering experience. ".repeat(3);
  const h = fixture(t, [[item(1, { description: "" }), item(2)]], { publicDescription: { description } });
  h.hide(true);
  await h.advance(7000);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_DESCRIPTION"), false, "normal hydration receives an initial wait");
  assert.equal(h.dismissals.length, 0);
  await h.advance(100000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["1", "2"]);
  assert.equal(h.captures[0].job.description, description.trim());
  assert.equal(h.captures[0].job.selectorsUsed.description, "verified-public-job-page");
  assert.equal(h.messages.filter(message => message.type === "KAI_TRACKER_DESCRIPTION").length, 1);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

for (const wrong of [{ responseJobId: "777" }, { company: "Unrelated Company" }, { title: "Another Vacancy" },
  { sourceUrl: "https://www.linkedin.com/jobs/view/777/" }]) test(`public fallback cannot authorize mismatched ${Object.keys(wrong)[0]}`, async (t) => {
  const h = fixture(t, [[item(1, { description: "" }), item(2)]], { publicDescription: { description: "Build the software for the selected role.", ...wrong } });
  coverCardAfterSelection(h, "1");
  await h.advance(195000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), []);
  assert.equal(h.messages.filter(message => message.type === "KAI_TRACKER_DESCRIPTION").length, 2, "pre-write description attempts remain bounded");
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, "1");
  assert.equal(JSON.parse(report.job.descriptionDiagnostics).publicDescription.state, "unavailable");
});

test("a public description response arriving after Stop cannot capture or dismiss a job", async (t) => {
  const h = fixture(t, [[item(1, { description: "" })]], { publicDescription: { description: "Build selected production software services." }, holdPublicDescription: true });
  await h.advance(15000);
  assert.equal(h.messages.filter(message => message.type === "KAI_TRACKER_DESCRIPTION").length, 1);
  h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  h.releasePublicDescription(); await h.advance(100000);
  assert.equal(h.captures.length, 0); assert.deepEqual(h.dismissals, []);
});

test("an independently verified public job may legitimately share the previous job's description", async (t) => {
  const first = item(1);
  const h = fixture(t, [[first, item(2, { description: "" }), item(3)]], { publicDescription: { description: first.description } });
  await h.advance(220000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["1", "2", "3"]);
  assert.equal(h.captures[1].job.description, first.description.trim());
  assert.equal(h.captures[1].job.selectorsUsed.description, "verified-public-job-page");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("a public selector marker alone cannot authorize a different job's unchanged body", async (t) => {
  const h = fixture(t, [[item(101, identicalBigId), item(102, identicalBigId), item(103)]]);
  coverCardAfterSelection(h, "102");
  const original = h.window.LinkedInJobScraper;
  h.window.LinkedInJobScraper = { ...original, scrape(...args) {
    const job = original.scrape(...args);
    return { ...job, selectorsUsed: { ...job.selectorsUsed, description: "verified-public-job-page" } };
  } };
  await h.advance(300000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["101"]);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.match(report.job.verificationReason, /matches the previous posting's text/u);
  assert.doesNotMatch(report.job.verificationReason, /description did not (?:become ready|finish loading)/u);
});

for (const virtualization of ["detached", "recycled"]) test(`owned exact LinkedIn details survive a ${virtualization} results card`, async (t) => {
  const h = fixture(t, [[item(4487041030, { company: "Serco", title: "Experienced Infrastructure Engineer" })]]);
  await h.advance(12000);
  assert.equal(h.captures.length, 0, "the selected description is still being reviewed");
  const card = h.document.querySelector("[data-job-id]");
  if (virtualization === "detached") card.remove();
  else {
    card.setAttribute("data-job-id", "777"); card.setAttribute("data-occludable-job-id", "777");
    card.querySelector("a").href = "/jobs/view/777/";
    card.querySelector("a").textContent = "Unrelated Vacancy";
    card.querySelector("p").textContent = "Unrelated Employer";
  }
  await h.advance(20000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["4487041030"]);
  assert.equal(h.captures[0].job.company, "Serco");
  assert.equal(h.captures[0].job.title, "Experienced Infrastructure Engineer");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED" && message.job.jobId === "4487041030"), false);
  assert.deepEqual(h.dismissals, [], "a removed or recycled list node is never dismissed as the original posting");
  h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
});

test("losing a selected card never authorizes details for another job", async (t) => {
  const target = item(4487041030, { company: "Serco", title: "Experienced Infrastructure Engineer" });
  const h = fixture(t, [[target]], { detailTransition(job, context) {
    context.renderDetails({ ...job, id: "777", company: "Other employer", title: "Other role" });
    context.document.querySelector("[data-job-id]").remove();
  } });
  await h.advance(200000);
  assert.equal(h.captures.length, 0);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report.job.jobId, target.id);
  assert.equal(report.job.description, undefined);
  assert.match(report.job.verificationReason, /removed or recycled.*identifies another job/u);
  assert.match(report.job.verificationReason, /timed out after 180 seconds/u);
  assert.doesNotMatch(report.job.verificationReason, /description did not (?:become ready|finish loading)/u);
});

for (const interruption of ["Stop", "search change"]) test(`a virtualized selected card cannot continue after ${interruption}`, async (t) => {
  const h = fixture(t, [[item(1)]]);
  await h.advance(12000);
  h.document.querySelector("[data-job-id]").remove();
  if (interruption === "Stop") h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  else h.window.history.replaceState({}, "", "https://www.linkedin.com/jobs/search-results/?keywords=another-search");
  await h.advance(200000);
  assert.equal(h.captures.length, 0);
  assert.deepEqual(h.dismissals, []);
  assert.match(h.notices.at(-1).text, /stopped/iu);
});

test("lazy descriptions below the viewport load when their selected About section is revealed", async (t) => {
  const h = fixture(t, [[item(1), item(2, { easy: true })]], { modern: true, standaloneTitle: true, lazyDescriptionDelay: 25000 });
  await h.advance(20000);
  assert.equal(h.captures.length, 0);
  assert.equal(h.dismissals.length, 0);
  assert.ok(h.detailReveals.length > 0, "the selected details pane is revealed without selecting another card");
  await h.advance(200000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["1", "2"]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("a description arriving near the readiness deadline still settles and receives a full review", async (t) => {
  const h = fixture(t, [[item(1)]], { lazyDescriptionDelay: 175000 });
  await h.advance(175000);
  assert.equal(h.captures.length, 0);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  await h.advance(100000);
  assert.deepEqual(h.captures.map(entry => entry.job.jobId), ["1"]);
  assert.ok(h.captures[0].time >= h.detailReveals[0].time + 175000 + 5000);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("legacy and modern result cards collect using actual scraper details, skip grey and banned cards, and stop at disabled Next", async (t) => {
  for (const modern of [false, true]) {
    const h = fixture(t, [[item(1), item(2, { workplace: "Hybrid" }), item(3, { dismissed: true }), item(4, { company: "Blocked" }), item(5, { company: "Company 1" })], [item(1), item(6, { easy: true })]], { modern });
    await h.advance(600_000);
    assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["1", "2", "6"], JSON.stringify({ selections: h.selections, notices: h.notices, scraped: h.window.LinkedInJobScraper.scrape(h.document, h.window.location.href) }));
    assert.equal(h.captures[1].job.workplaceType, "hybrid"); assert.equal(h.captures[2].job.isEasyApply, true);
    assert.deepEqual(h.selections.map((entry) => entry.id), ["1", "2", "6"]);
    assert.ok(h.selections.every((entry) => entry.target === (modern ? "DIV" : "A")), "selection activates the real control in each layout");
    assert.deepEqual(h.dismissals, ["1", "2", "6"], "each selected card closes with X and still submits once");
    assert.deepEqual(h.nextClicks, [0]);
    assert.match(h.notices.at(-1).text, /last results page/);
    assert.equal(h.notices.length, 2, "only start and completion alerts appear, without per-job progress");
    assert.equal(h.document.querySelector("[data-job-tracker-collection]"), null, "notices disappear and no persistent panel remains");
    for (const capture of h.captures) assert.ok(capture.time - h.selections.find((entry) => entry.id === capture.job.jobId).time >= 5_000);
  }
});

test("the SunBrowser standalone-title layout saves the selected job once after its own X greys or removes the card", async (t) => {
  for (const dismissRemovesCard of [false, true]) {
    const h = fixture(t, [[item(1, { easy: true }), item(2)], [item(3)]], { modern: true, standaloneTitle: true, dismissRemovesCard });
    await h.advance(300_000);
    assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["1", "2", "3"]);
    assert.ok(h.captures.every((entry) => entry.job.jobIdSource === "card"));
    assert.deepEqual(h.dismissals, ["1", "2", "3"]);
    assert.deepEqual(h.nextClicks, [0], "removing all current cards still reaches Next");
    assert.equal(h.messages.filter((message) => message.type === "KAI_TRACKER_CAPTURE").length, 3, "normal click behavior does not also fire a second capture");
    assert.ok(h.captures.every((entry) => entry.runId === "authorized-run"));
    assert.match(h.notices.at(-1).text, /last results page/);
  }
});

test("LinkedIn skips an already dismissed card even when the dismissal notice has no Undo button", async t => {
  const h = fixture(t, [[item(1, { company: "SoTalent", title: "Data Engineer", dismissed: true, dismissalNoticeOnly: true }), item(2)]],
    { modern: true });
  await h.advance(100_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["2"]);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["2"]);
  assert.deepEqual(h.dismissals, ["2"]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED" && message.job.jobId === "1"), false);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

test("lazy-loaded cards are collected before choosing Next, and a stopped run does not replay restored attempts", async (t) => {
  const h = fixture(t, [[item(1)], [item(3)]], { lazy: item(2), restoredVisited: ["1"] });
  await h.advance(600_000); assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["2", "3"]);
  const k = fixture(t, [[item(4), item(5)]]);
  await k.advance(0);
  assert.equal(k.document.querySelector("[data-collection-notice]")?.textContent, "Job collection started.");
  assert.equal(k.document.querySelector("[data-collection-counts], [data-job-tracker-collection] button"), null);
  await k.advance(5000); assert.equal(k.document.querySelector("[data-collection-notice]"), null);
  await k.advance(7000);
  k.document.dispatchEvent(new k.window.KeyboardEvent("keydown", { key: "Escape" })); await k.advance(600_000);
  assert.equal(k.captures.length, 0); assert.deepEqual(k.selections.map((entry) => entry.id), ["4"]);
  assert.match(k.notices.at(-1).text, /stopped/);
  assert.equal(k.notices.filter((notice) => /stopped/.test(notice.text)).length, 1, "a stop alert is not repeated when the run settles");
  assert.equal(k.document.querySelector("[data-collection-notice]"), null);
});
test("a failed Next transition or a covered card stops without selecting or saving unrelated jobs", async (t) => {
  const h = fixture(t, [[item(1)], [item(2)]], { nextLoads: false });
  await h.advance(600_000); assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["1"]); assert.deepEqual(h.nextClicks, [0]);
  assert.match(h.notices.at(-1).text, /next page did not load/); assert.equal(h.notices.at(-1).tone, "warning");
  assert.match(h.document.querySelector("[data-collection-notice]").textContent, /next page did not load/);
  const k = fixture(t, [[item(3)]], { covered: true }); await k.advance(600_000);
  assert.equal(k.captures.length, 0); assert.equal(k.selections.length, 0);
  assert.match(k.notices.at(-1).text, /covered/); assert.equal(k.notices.at(-1).tone, "warning");
  assert.match(k.document.querySelector("[data-collection-notice]").textContent, /covered/);
});
test("a resumed run waits for delayed result hydration and Escape cancels that wait", async (t) => {
  const h = fixture(t, [[item(1)]], { renderDelay: 2500 }); await h.advance(2000);
  assert.equal(h.document.querySelector("[data-job-tracker-collection]"), null, "waiting for results does not show a panel");
  assert.equal(h.captures.length, 0); await h.advance(300_000); assert.equal(h.captures.length, 1);
  const k = fixture(t, [[item(2)]], { renderDelay: 2500 }); await k.advance(1000);
  k.document.dispatchEvent(new k.window.KeyboardEvent("keydown", { key: "Escape" })); await k.advance(300_000);
  assert.equal(k.selections.length, 0); assert.equal(k.captures.length, 0);
  assert.match(k.notices.at(-1).text, /stopped/);
  assert.equal(k.document.querySelector("[data-collection-notice]"), null);
});
test("a rapid stop and restart waits for an accepted save to settle without leaving two collectors", async (t) => {
  const h = fixture(t, [[item(1), item(2)]], { holdCapture: true }); await h.advance(35_000);
  assert.equal(h.captures.length, 1);
  h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape" }));
  const restarted = h.restart(); await h.advance(1000);
  assert.equal(h.selections.length, 1);
  h.releaseCapture(); await h.advance(0); await restarted; await h.advance(300_000);
  assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["1", "2"]);
  assert.equal(h.captures[1].runId, "new-run");
});

test("hidden LinkedIn results still select, dismiss and capture once across pages, while Escape cancels review", async (t) => {
  for (const dismissRemovesCard of [false, true]) {
    const h = fixture(t, [[item(1)], [item(2, { easy: true })]], { modern: true, standaloneTitle: true, dismissRemovesCard });
    h.hide(true);
    assert.equal(h.document.hasFocus(), false, "collection does not require the LinkedIn document to have focus");
    await h.advance(300_000);
    assert.deepEqual(h.captures.map((entry) => entry.job.jobId), ["1", "2"]);
    assert.deepEqual(h.dismissals, ["1", "2"]);
    assert.deepEqual(h.nextClicks, [0]);
    assert.ok(h.messages.some((entry) => entry.type === "KAI_TRACKER_RUN_WAIT"));
    assert.equal(h.leases.acquired, 1);
    assert.equal(h.leases.released, 1);
    assert.equal(h.leases.held, false);
  }
  const stopped = fixture(t, [[item(3), item(4)]]);
  stopped.hide(true); await stopped.advance(12_000);
  stopped.document.dispatchEvent(new stopped.window.KeyboardEvent("keydown", { key: "Escape" }));
  await stopped.advance(300_000);
  assert.equal(stopped.captures.length, 0);
  assert.deepEqual(stopped.selections.map((entry) => entry.id), ["3"]);
  assert.equal(stopped.leases.held, false);
});

test("independent LinkedIn runs share an origin without blocking each other's background collection", async (t) => {
  const locks = collectionLocks();
  const first = fixture(t, [[item(1)]], { locks, runId: "first-run" });
  const second = fixture(t, [[item(2)]], { locks, runId: "second-run" });
  first.hide(true); second.hide(true);
  await first.advance(1000); await second.advance(1000);
  assert.deepEqual(locks.heldNames.sort(), ["job-tracker-collection:first-run", "job-tracker-collection:second-run"]);
  assert.ok(locks.requests.every((request) => request.ifAvailable === true));
  await first.advance(300_000); await second.advance(300_000);
  assert.deepEqual(first.captures.map((capture) => capture.job.jobId), ["1"]);
  assert.deepEqual(second.captures.map((capture) => capture.job.jobId), ["2"]);
  assert.equal(locks.acquired, 2); assert.equal(locks.released, 2); assert.equal(locks.held, false);
});

test("a replacement LinkedIn document cannot collect or end an owned run and can resume after its lock releases", async (t) => {
  const locks = collectionLocks();
  const first = fixture(t, [[item(1)]], { locks, runId: "same-run" });
  await first.advance(1000);
  const replacement = fixture(t, [[item(2)]], { locks, runId: "same-run" });
  await replacement.advance(1000);
  assert.equal(replacement.captures.length, 0); assert.equal(replacement.selections.length, 0);
  assert.equal(replacement.messages.some((message) => message.type === "KAI_TRACKER_RUN_END"), false);
  assert.deepEqual(locks.heldNames, ["job-tracker-collection:same-run"]);
  await first.advance(300_000); assert.equal(locks.held, false);
  const resumed = replacement.restart("same-run"); await replacement.advance(0); await resumed;
  await replacement.advance(300_000);
  assert.deepEqual(replacement.captures.map((capture) => capture.job.jobId), ["2"]);
  assert.equal(locks.acquired, 2); assert.equal(locks.released, 2); assert.equal(locks.held, false);
});

test("collection reports attempted banned and duplicate cards with card identity and no unrelated description", async (t) => {
  const h = fixture(t, [[item(1), item(2, { company: "Company 1" }), item(3, { company: "Blocked" })]]);
  await h.advance(300_000);
  const reports = h.messages.filter((message) => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.deepEqual(reports.map(({ job, reasonCode }) => [job.jobId, reasonCode]), [["2", "DUPLICATE_COMPANY"], ["3", "BANNED_COMPANY"]]);
  assert.ok(reports.every((report) => report.runId === "authorized-run" && report.job.detailAvailability === "unavailable" && !report.job.description));
  assert.equal(reports[0].job.sourceUrl, "https://www.linkedin.com/jobs/view/2/");
  assert.equal(reports[0].job.company, "Company 1"); assert.equal(reports[0].job.title, "Engineer 2");
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["1"]);
  assert.match(h.notices.at(-1).text, /last results page/);
});
test("a duplicate skip continues when its card is replaced while reporting", async t => {
  const h = fixture(t, [[item(1, { company: "TaskVerse" }), item(2, { company: "TaskVerse", title: "Android Engineer" }), item(3)]],
    { holdReport: true });
  await h.advance(20_000);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.reasonCode, "DUPLICATE_COMPANY");
  const card = h.document.querySelector("[data-job-id='2']");
  card.replaceWith(card.cloneNode(true));
  h.releaseReport();
  await h.advance(100_000);
  assert.deepEqual(h.selections.map(({ id }) => id), ["1", "3"]);
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["1", "3"]);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

test("a confirmed duplicate remains a skip when its card disappears during the company check", async t => {
  const h = fixture(t, [[item(1, { company: "TaskVerse" }), item(2, { company: "TaskVerse", title: "Android Engineer" }), item(3)]]);
  const send = h.window.chrome.runtime.sendMessage;
  h.window.chrome.runtime.sendMessage = async message => {
    const response = await send(message);
    if (message.type === "KAI_TRACKER_CLASSIFY_COMPANIES" && message.companies.length === 1 &&
      response.result.companies[0]?.duplicate?.company === "TaskVerse") h.document.querySelector("[data-job-id='2']")?.remove();
    return response;
  };
  await h.advance(100_000);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED" && message.job.jobId === "2");
  assert.equal(report?.reasonCode, "DUPLICATE_COMPANY");
  assert.deepEqual(h.captures.map(({ job }) => job.jobId), ["1", "3"]);
  assert.match(h.notices.at(-1).text, /last results page/u);
});

test("classification alone and restored visited cards do not produce failure reports", async (t) => {
  const h = fixture(t, [[item(1, { company: "Blocked" })]], { restoredVisited: ["1"] });
  await h.advance(300_000);
  assert.ok(h.messages.some((message) => message.type === "KAI_TRACKER_CLASSIFY_COMPANIES"));
  assert.equal(h.messages.filter((message) => message.type === "KAI_TRACKER_NOT_SAVED").length, 0);
});
test("changed descriptions during review settle and receive a new full review before capture", async (t) => {
  const current = item(1), original = current.description;
  const h = fixture(t, [[current]]);
  await h.advance(12_000);
  assert.equal(h.captures.length, 0);
  h.document.querySelector(".jobs-box__html-content").textContent = "Different description arrived while reviewing the selected job.";
  await h.advance(300_000);
  const reports = h.messages.filter((message) => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 0); assert.equal(h.captures.length, 1);
  assert.notEqual(h.captures[0].job.description, original.trim());
  assert.equal(h.captures[0].job.description, "Different description arrived while reviewing the selected job.");
  assert.ok(h.captures[0].time >= 12000 + 5000, "the new description receives a complete review");
});
test("a covered attempted card is reported and logging failure leaves collection behavior intact", async (t) => {
  const covered = fixture(t, [[item(1)]], { covered: true }); await covered.advance(300_000);
  const report = covered.messages.find((message) => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report.reasonCode, "CARD_UNAVAILABLE"); assert.equal(report.job.jobId, "1");
  assert.equal(report.job.detailAvailability, "unavailable"); assert.equal(covered.captures.length, 0);
  assert.match(covered.notices.at(-1).text, /covered/);
  const offline = fixture(t, [[item(2, { company: "Blocked" }), item(3)]], { reportError: true }); await offline.advance(300_000);
  assert.deepEqual(offline.captures.map(({ job }) => job.jobId), ["3"]);
  assert.match(offline.notices.at(-1).text, /last results page/);
});
