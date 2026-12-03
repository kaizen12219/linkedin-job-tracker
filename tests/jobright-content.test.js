const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const fixture = require("./fixtures/jobright-page.js");
const collectionLocks = require("./fixtures/collection-locks.js");
function setup(t, { jobs = [fixture.job(), fixture.job(fixture.B)], autoStart = true, lazy = null, lazyDelay = 1200, lazyBatches = null, initialScrollHeight = 700, nestedResultsScroller = false, outerResultsScroller = false, ignoreScrollRequests = false, scrollBlockedFor = 0, lazyRequiresScrollEvent = false, lazyReadyDelay = 0, stale = false, resultsNavigation = false, hidden = false, blocked = new Set(), notSavedReplyDelay = 0, changedFilterAt = 0, listLeaveOnSelect = false, initialListDelay = 0, closeFadeDelay = 0, closeBehavior = "restore", afterClose = null, changedCountryInDetail = false, matchScores = false, resultsLoader = "", loaderDelay = 8000, replaceCardOnOpen = null, removeCardOnOpen = false, detailsOnOpen = null, revealError = "", locks = collectionLocks(), runId = "jobright-run" } = {}) {
  const dom = new JSDOM(fixture.page(jobs, null), { url: "https://jobright.ai/jobs/recommend", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close()); const window = dom.window, document = window.document;
  let time = 0, timerId = 0, scrollTop = 0, scrollHeight = initialScrollHeight, batchIndex = 0, pendingBatch = false, state = null, clickHandler;
  const timers = new Map(), captures = [], selections = [], messages = [], actions = [], detailCloses = [], closeAttempts = [], resultNavigations = [], resultNavigationTimes = [];
  const scrollAttempts = [], scrollEvents = [], bottomEntries = [], batchArrivals = [], runEnds = [], detailCloseTimes = [];
  const pendingNotSavedReplies = [];
  let firstBottomEntryAt = null, firstMovingScrollRequestAt = null;
  const batches = lazyBatches || (lazy ? [{ job: lazy, delay: resultsLoader ? loaderDelay : lazyDelay }] : []);
  const removedCards = new Map();
  let detachedHeader = null;
  window.Date.now = () => time; window.Math.random = () => .5;
  window.setTimeout = (callback, delay) => { timers.set(++timerId, { callback, at: time + Number(delay || 0) }); return timerId; };
  window.clearTimeout = (id) => timers.delete(id); window.setInterval = () => 0; window.MutationObserver = class { observe() {} };
  // JSDOM has no layout. Model a rendered scrollport so end evidence must
  // survive the same geometry and clipping checks as the actual browser.
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const width = this.style.width ? parseFloat(this.style.width) : 600;
    const height = this.style.height ? parseFloat(this.style.height) : 300;
    return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 };
  };
  Object.defineProperty(document, "hidden", { get: () => hidden });
  const listeners = [];
  const addEventListener = document.addEventListener.bind(document);
  document.addEventListener = (name, listener, options) => { if (name === "click") clickHandler = listener; addEventListener(name, listener, options); };
  Object.defineProperty(window.navigator, "locks", { value: locks });
  const scroller = document.querySelector("main");
  let list;
  if (listLeaveOnSelect) {
    // Jobright keeps the committed filters and cards mounted under its list
    // transition wrapper when the selected job's detail view covers them.
    const left = document.createElement("div"); left.className = "index_jobs-page-main-left__left";
    list = document.createElement("div"); list.className = "index_jobs-list__CM7kJ";
    list.append(document.querySelector("header"), ...scroller.childNodes);
    left.append(list); scroller.append(left);
    if (initialListDelay) {
      document.body.prepend(list.querySelector("header"));
      list.classList.add("index_jobs-list-leave___nSi4"); list.style.opacity = "0";
      window.setTimeout(() => { list.classList.remove("index_jobs-list-leave___nSi4"); list.style.removeProperty("opacity"); }, initialListDelay);
    }
  }
  let outer;
  if (outerResultsScroller) {
    outer = document.createElement("div"); outer.className = "results-scroll-owner";
    outer.style.overflowY = "auto"; outer.style.height = "300px";
    scroller.replaceWith(outer); outer.append(scroller);
  }
  const scrollTarget = outer || (nestedResultsScroller ? list : scroller);
  if (!scrollTarget) throw new Error("A nested scroll fixture requires the results-list wrapper.");
  if (nestedResultsScroller || outerResultsScroller) {
    scroller.style.overflowY = "hidden";
    if (nestedResultsScroller) { list.style.overflowY = "auto"; list.style.height = "300px"; }
    Object.defineProperties(scroller, { scrollTop: { get: () => 0 }, clientHeight: { get: () => 300 }, scrollHeight: { get: () => 300 } });
    scroller.scrollTo = ({ top }) => scrollAttempts.push({ owner: "main", requestedTop: top, top: 0, at: time, height: 300 });
  }
  Object.defineProperties(scrollTarget, { scrollTop: { get: () => scrollTop }, clientHeight: { get: () => 300 }, scrollHeight: { get: () => scrollHeight } });
  scrollTarget.scrollTo = ({ top }) => {
    if (listLeaveOnSelect && window.location.pathname.startsWith("/jobs/info/")) actions.push("scroll-detail");
    const before = scrollTop, threshold = Math.max(0, scrollHeight - 300 - 80);
    if (top > before) firstMovingScrollRequestAt ??= time;
    const temporarilyBlocked = firstMovingScrollRequestAt !== null && time - firstMovingScrollRequestAt < scrollBlockedFor;
    if (!ignoreScrollRequests && !temporarilyBlocked) scrollTop = Math.max(0, Math.min(top, scrollHeight - 300));
    scrollAttempts.push({ owner: outerResultsScroller ? "outer-results" : nestedResultsScroller ? "results-list" : "main", requestedTop: top, top: scrollTop, at: time, height: scrollHeight });
    const changed = before !== scrollTop;
    if (changed) scrollEvents.push({ before, top: scrollTop, at: time });
    const enteredBottom = changed && before < threshold && scrollTop >= threshold;
    if (enteredBottom) { bottomEntries.push({ before, top: scrollTop, at: time }); firstBottomEntryAt ??= time; }
    const requestReady = !lazyRequiresScrollEvent || (enteredBottom && time >= firstBottomEntryAt + lazyReadyDelay);
    if (!pendingBatch && batchIndex < batches.length && scrollTop >= Math.max(0, scrollHeight - 300) && requestReady) {
      const batch = batches[batchIndex++], next = batch.job;
      pendingBatch = true;
      const loader = resultsLoader ? document.createElement("div") : null;
      if (loader) {
        if (resultsLoader === "busy") loader.setAttribute("aria-busy", "true");
        else loader.setAttribute("role", "progressbar");
        (list || scroller).append(loader);
      }
      if (batch.delay !== Infinity) window.setTimeout(() => {
        loader?.remove(); pendingBatch = false; jobs.push(next);
        if (lazyBatches) scrollHeight = batch.height ?? scrollHeight + 400;
        (list || scroller).insertAdjacentHTML("beforeend", fixture.card(next)); wire();
        batchArrivals.push({ id: next.id, at: time, height: scrollHeight });
      }, batch.delay);
    }
  };
  window.HTMLElement.prototype.scrollIntoView = function () {
    if (revealError) throw new Error(revealError);
    if (listLeaveOnSelect && window.location.pathname.startsWith("/jobs/info/")) actions.push("reveal-detail");
    scrollTop = 0;
  };
  const wired = new WeakSet();
  function wire() {
    for (const card of document.querySelectorAll(".job-card-flag-classname")) {
      const link = card.querySelector("a");
      if (wired.has(card) || !link) continue; wired.add(card);
      if (matchScores) card.insertAdjacentHTML("beforeend", '<div class="ant-progress" role="progressbar" aria-valuenow="95" aria-valuemin="0" aria-valuemax="100"><span>95%</span></div>');
      for (const button of card.querySelectorAll("button")) button.addEventListener("click", () => actions.push(button.dataset.action));
      link.addEventListener("click", (event) => {
        event.preventDefault(); const value = jobs.find((item) => item.id === card.id); selections.push(value.id);
        window.history.replaceState({}, "", `/jobs/info/${value.id}`);
        if (list) { list.classList.add("index_jobs-list-leave___nSi4"); list.style.opacity = "0"; }
        const missingDetails = typeof stale === "function" ? stale(value, selections.length) : stale;
        if (!missingDetails) window.setTimeout(() => {
          const details = document.querySelector("#details"); details.innerHTML = fixture.details(value);
          if (detailsOnOpen) detailsOnOpen(details, value, selections.length);
          for (const button of details.querySelectorAll("button[id*='job-detail-close-button']")) {
            const click = button.click.bind(button);
            button.click = () => { closeAttempts.push({ id: button.id, at: time }); click(); };
          }
          if (replaceCardOnOpen) {
            const replacement = document.createElement("template"); replacement.innerHTML = fixture.card(replaceCardOnOpen(value));
            card.replaceWith(replacement.content.firstElementChild); wire();
          }
          if (typeof removeCardOnOpen === "function" ? removeCardOnOpen(value, selections.length) : removeCardOnOpen) {
            const selected = document.getElementById(value.id);
            if (selected) { removedCards.set(value.id, { value, parent: selected.parentElement, next: selected.nextElementSibling }); selected.remove(); }
          }
        }, 450);
        if (changedCountryInDetail && selections.length === 1) window.setTimeout(() => {
          const country = document.querySelector("[data-preference-key='country'] span");
          country.setAttribute("title", "United Kingdom"); country.textContent = "United Kingdom";
        }, 1500);
      });
    }
  }
  function restoreResults() {
    window.history.replaceState({}, "", "/jobs/recommend");
    document.querySelector("#details").replaceChildren();
    if (detachedHeader) { (list || document.body).prepend(detachedHeader); detachedHeader = null; }
    for (const [id, removed] of removedCards) {
      if (!document.getElementById(id)) {
        const replacement = document.createElement("template"); replacement.innerHTML = fixture.card(removed.value);
        removed.parent.insertBefore(replacement.content.firstElementChild, removed.next?.isConnected ? removed.next : null);
      }
    }
    removedCards.clear(); wire();
    if (list) {
      list.classList.remove("index_jobs-list-leave___nSi4");
      if (!closeFadeDelay) list.style.removeProperty("opacity");
      else if (closeFadeDelay !== Infinity) window.setTimeout(() => list.style.removeProperty("opacity"), closeFadeDelay);
    }
  }
  document.querySelector("#details").addEventListener("click", (event) => {
    if (event.target.id !== "job-detail-close-button") return;
    const closedId = window.location.pathname.split("/").at(-1);
    detailCloses.push(closedId);
    detailCloseTimes.push({ id: closedId, at: time });
    if (closeBehavior === "restore") restoreResults();
    else if (closeBehavior === "route-only") window.history.replaceState({}, "", "/jobs/recommend");
    else if (closeBehavior === "filters-missing") {
      restoreResults();
      detachedHeader = document.querySelector("header"); detachedHeader.remove();
    }
    if (afterClose) afterClose(document, closedId, detailCloses.length);
  });
  if (resultsNavigation) {
    const results = document.createElement("a"); results.href = typeof resultsNavigation === "string" ? resultsNavigation : "/jobs/recommend"; results.textContent = "Recommended jobs";
    results.addEventListener("click", event => { event.preventDefault(); resultNavigations.push(window.location.pathname); resultNavigationTimes.push(time); restoreResults(); });
    document.body.prepend(results);
  }
  wire();
  window.chrome = { runtime: { getManifest() { return { version: "0.8.6" }; }, onMessage: { addListener(listener) { listeners.push(listener); } }, async sendMessage(value) {
    messages.push(structuredClone(value));
    if (value.type === "KAI_TRACKER_RUN_STATE") return { ok: true, result: { state: structuredClone(state) } };
    if (value.type === "KAI_TRACKER_RUN_WAIT") return new Promise((resolve) => { window.setTimeout(() => resolve({ ok: true, result: { stopped: state?.id !== value.runId } }), value.milliseconds); });
    if (value.type === "KAI_TRACKER_RUN_CHECKPOINT") { if (state?.id === value.runId) state = structuredClone(value.state); return { ok: true, result: { stopped: state?.id !== value.runId } }; }
    if (value.type === "KAI_TRACKER_RUN_END") { runEnds.push({ at: time, ...structuredClone(value) }); if (state?.id === value.runId) state = null; return { ok: true, result: {} }; }
    if (value.type === "KAI_TRACKER_CLASSIFY_COMPANIES") return { ok: true, result: { companies: value.companies.map((company) => ({ company, banned: blocked.has(company), duplicate: false })) } };
    if (value.type === "KAI_TRACKER_CAPTURE") { captures.push(structuredClone(value)); return { ok: true, result: { status: "researching" } }; }
    if (value.type === "KAI_TRACKER_NOT_SAVED") {
      if (notSavedReplyDelay) return new Promise(resolve => {
        const reply = () => resolve({ ok: true, result: { reported: true } });
        if (notSavedReplyDelay === Infinity) pendingNotSavedReplies.push(reply);
        else window.setTimeout(reply, notSavedReplyDelay);
      });
      return { ok: true, result: { reported: true } };
    }
    throw new Error(`Unexpected message ${value.type}`);
  } } };
  for (const file of ["capture-policy.js", "jobright-scraper.js", "job-collector.js"]) window.eval(fs.readFileSync(require.resolve(`../src/${file}`), "utf8"));
  function newState() { return { id: runId, searchKey: window.LinkedInJobCollector.searchKey(window.location.href), filterKey: window.JobrightJobScraper.searchContext().filterKey, visited: [], pages: [], counts: {} }; }
  if (autoStart) state = newState();
  window.eval(fs.readFileSync(require.resolve("../src/jobright-content.js"), "utf8"));
  if (changedFilterAt) window.setTimeout(() => document.querySelector("[data-preference-key='workLocation'] span").setAttribute("title", "Hybrid"), changedFilterAt);
  return { document, window, messages, captures, selections, actions, detailCloses, closeAttempts, resultNavigations, resultNavigationTimes, scrollAttempts, scrollEvents, bottomEntries, batchArrivals, runEnds, detailCloseTimes,
    get now() { return time; },
    jump(amount) { time += amount; },
    setHidden(value) { hidden = value; document.dispatchEvent(new window.Event("visibilitychange")); },
    get state() { return state; },
    resolveNotSavedReplies() { for (const reply of pendingNotSavedReplies.splice(0)) reply(); },
    click(target) { clickHandler({ target, isTrusted: true, button: 0, defaultPrevented: false }); },
    async request(value) { return new Promise((resolve) => listeners[0](value, {}, resolve)); },
    async start() { state = newState(); return this.request({ type: "KAI_TRACKER_RUN_START", state }); },
    async advance(amount) {
      const until = time + amount; await new Promise((resolve) => setImmediate(resolve));
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break; timers.delete(next[0]); time = Math.max(time, next[1].at); next[1].callback(); await new Promise((resolve) => setImmediate(resolve));
      }
      time = until;
    }
  };
}
test("Jobright infinite collection captures exact loaded jobs in background and leaves native controls untouched", async (t) => {
  const h = setup(t, { hidden: true, lazy: fixture.job("68c123456789abcdef012303") });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B, "68c123456789abcdef012303"]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, "68c123456789abcdef012303"]);
  assert.ok(h.captures.every((capture) => capture.runId === "jobright-run" && capture.job.selectedRegion === "us"));
  assert.deepEqual(h.actions, []); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const lazyDelay of [8000, 15000]) test(`Jobright waits long enough to collect a no-loader batch delayed ${lazyDelay} milliseconds`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, lazy: fixture.job(last), lazyDelay });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.equal(h.runEnds.length, 0);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright probes an already-bottom short list and waits for delayed jobs without a loader", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, initialScrollHeight: 300,
    lazy: fixture.job(last), lazyDelay: 25_000 });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, last]);
  assert.ok(h.scrollAttempts.filter(attempt => attempt.top === 0 && attempt.at < h.batchArrivals[0].at).length >= 2,
    "a list with no scroll range still needs bottom probes while waiting for the next batch");
  assert.equal(h.runEnds.length, 0);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright scrolls the nested results overflow owner before confirming the feed end", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, nestedResultsScroller: true, lazy: fixture.job(last), lazyDelay: 8000 });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.ok(h.scrollAttempts.some(attempt => attempt.owner === "results-list" && attempt.top > 0),
    "a non-scrolling outer main cannot request the nested list's next batch");
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright uses an outer results scroll owner when the main results node has no scroll range", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, outerResultsScroller: true,
    lazy: fixture.job(last), lazyDelay: 20_000 });
  await h.advance(240_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.ok(h.scrollAttempts.some(attempt => attempt.owner === "outer-results" && attempt.top > 0));
  assert.equal(h.scrollAttempts.some(attempt => attempt.owner === "main" && attempt.requestedTop > 0), false);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("revisiting an earlier mounted Jobright card set is virtualization rather than repeated pagination", async (t) => {
  const last = "68c123456789abcdef012303";
  let recycled = false;
  const h = setup(t, { jobs: [fixture.job()], hidden: true, listLeaveOnSelect: true,
    lazyBatches: [{ job: fixture.job(fixture.B), delay: 8000, height: 1100 }, { job: fixture.job(last), delay: 65_000, height: 1500 }],
    afterClose(document, closedId) {
      if (closedId !== fixture.B) return;
      document.getElementById(fixture.A).remove();
      h.window.setTimeout(() => {
        document.getElementById(fixture.B).remove();
        document.querySelector("[class*='index_jobs-list__']").insertAdjacentHTML("beforeend", fixture.card(fixture.job()));
        recycled = true;
      }, 20_000);
    } });
  await h.advance(300_000);
  assert.equal(recycled, true, "the results mount an earlier already-visited set before the next batch arrives");
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("a hidden previous-list card cannot replace the current nested results scroll owner", async (t) => {
  const last = "68c123456789abcdef012303", stale = fixture.job("68c123456789abcdef012399");
  let mounted = false;
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, nestedResultsScroller: true, lazy: fixture.job(last), lazyDelay: 8000,
    afterClose(document) {
      if (mounted) return;
      mounted = true;
      const previousList = document.createElement("div"); previousList.hidden = true;
      previousList.innerHTML = fixture.card(stale);
      document.querySelector("#jobs-page-main-content").append(previousList);
    } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.equal(h.selections.includes(stale.id), false);
  assert.ok(h.scrollAttempts.some(attempt => attempt.owner === "results-list" && attempt.top > 0));
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright does not report endless scrolling when scroll requests never move the results", async (t) => {
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, ignoreScrollRequests: true });
  for (let elapsed = 0; elapsed < 180_000 && !h.runEnds.length; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(h.scrollAttempts.some(attempt => attempt.requestedTop > attempt.top), "the requested offset was not applied");
  assert.equal(h.scrollEvents.length, 0);
  assert.equal(h.runEnds.length, 1, "an immovable result list must produce a bounded, actionable failure");
  assert.equal(h.state, null);
  const notice = h.document.querySelector("[data-job-tracker-collection]");
  assert.equal(notice?.getAttribute("role"), "alert");
  assert.match(notice?.textContent || "", /scroll|mov/iu);
  assert.doesNotMatch(notice?.textContent || "", /^Finished/u);
  assert.deepEqual(h.actions, []);
});

test("Jobright waits through a temporary ten-second no-op scroll and continues collecting", async (t) => {
  const last = "68c123456789abcdef012303", blockedFor = 10_000;
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, scrollBlockedFor: blockedFor, lazy: fixture.job(last), lazyDelay: 8000 });
  await h.advance(240_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  const firstIgnored = h.scrollAttempts.find(attempt => attempt.requestedTop > attempt.top);
  assert.ok(firstIgnored, "the fixture must actually defer a requested movement");
  assert.ok(h.scrollEvents[0].at >= firstIgnored.at + blockedFor, "no visible observer action is needed to release the delayed scroll");
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright rearms the bottom threshold when lazy loading requires a changed scroll event", async (t) => {
  const last = "68c123456789abcdef012303", readyDelay = 12_000, loadDelay = 8000;
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, lazy: fixture.job(last), lazyDelay: loadDelay,
    lazyRequiresScrollEvent: true, lazyReadyDelay: readyDelay });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.ok(h.bottomEntries.length >= 2, "a repeated same-offset scrollTo emits no native scroll event or new threshold entry");
  assert.ok(h.batchArrivals[0].at >= h.bottomEntries[0].at + readyDelay + loadDelay,
    "the missed initial bottom entry cannot load until the request gate is ready and the threshold is crossed again");
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("a hidden Jobright feed waits for a no-loader batch delayed beyond one minute", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, lazy: fixture.job(last), lazyDelay: 65_000 });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.equal(h.batchArrivals.length, 1);
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("a hidden Jobright results loader can settle after one minute without stopping collection", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, lazy: fixture.job(last), resultsLoader: "indeterminate", loaderDelay: 65_000 });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.equal(h.batchArrivals.length, 1);
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("making Jobright visible during a hidden end check cannot shorten the pending batch window", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job()], hidden: true, listLeaveOnSelect: true, lazy: fixture.job(last), lazyDelay: 65_000 });
  for (let elapsed = 0; elapsed < 60_000 && !h.document.querySelector("[data-job-tracker-collection]")?.textContent.includes("Checking for more"); elapsed += 1000) await h.advance(1000);
  assert.match(h.document.querySelector("[data-job-tracker-collection]")?.textContent || "", /Checking for more/u);
  h.setHidden(false);
  await h.advance(240_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, last]);
  assert.equal(h.batchArrivals.length, 1);
  assert.equal(h.runEnds.length, 0); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright continues across repeated slow batches and keeps awaiting a confirmed feed end", async (t) => {
  const extra = ["68c123456789abcdef012303", "68c123456789abcdef012304", "68c123456789abcdef012305"];
  const h = setup(t, { hidden: true, listLeaveOnSelect: true, lazyBatches: extra.map((id, index) => ({
    job: fixture.job(id), delay: index === 1 ? 15000 : 8000, height: 1100 + index * 400
  })) });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, ...extra]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, ...extra]);
  assert.deepEqual(h.batchArrivals.map(arrival => arrival.height), [1100, 1500, 1900]);
  assert.equal(h.runEnds.length, 0);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
  assert.deepEqual(h.actions, []);
});

test("Jobright does not declare an unconfirmed quiet feed finished", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  for (let elapsed = 0; !h.detailCloses.length && elapsed < 60_000; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.detailCloses, [fixture.A]);
  await h.advance(240_000);
  assert.ok(h.state, "even four minutes of quiet is not an explicit exhausted-feed signal");
  assert.equal(h.runEnds.length, 0);
  assert.doesNotMatch(h.document.querySelector("[data-job-tracker-collection]")?.textContent || "", /^Finished/u);
  assert.ok(h.bottomEntries.length >= 3, "the collector must keep retriggering the lazy-load threshold while waiting");
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(2000);
  assert.equal(h.state, null);
  assert.equal(h.runEnds.length, 1);
  assert.doesNotMatch(h.runEnds[0].reason || "", /^Finished/u);
  assert.deepEqual(h.actions, []);
});

for (const hidden of [false, true]) test(`Jobright keeps collecting repeated no-loader batches delayed beyond two minutes (${hidden ? "hidden" : "visible"})`, async (t) => {
  const extra = ["68c123456789abcdef012303", "68c123456789abcdef012304"];
  const h = setup(t, { jobs: [fixture.job()], hidden, listLeaveOnSelect: true,
    lazyBatches: extra.map((id, index) => ({ job: fixture.job(id), delay: index ? 140_000 : 130_000, height: 1100 + index * 400 })) });
  await h.advance(420_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, ...extra]);
  assert.deepEqual(h.batchArrivals.map(arrival => arrival.id), extra);
  assert.ok(h.batchArrivals[0].at - h.bottomEntries[0].at >= 130_000, "the first batch must genuinely arrive after the previous maximum confirmation window");
  assert.ok(h.state, "after those batches, a quiet feed still needs positive end evidence");
  assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("Jobright finishes only after an explicit visible result-list end notice arrives", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  assert.ok(h.state, "a missing end notice cannot be replaced by a quiet timeout");
  const marker = h.document.createElement("div");
  marker.setAttribute("role", "status"); marker.textContent = "No more jobs";
  h.document.querySelector("[class*='index_jobs-list__']").append(marker);
  await h.advance(2000);
  assert.ok(h.state, "an end notice must remain stable rather than ending on one sample");
  for (let elapsed = 0; h.state && elapsed < 120_000; elapsed += 1000) await h.advance(1000);
  assert.equal(h.state, null);
  assert.equal(h.runEnds.length, 1);
  assert.match(h.runEnds[0].reason, /^Finished/u);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
});

test("a transient Jobright end notice does not finish while a later batch can still arrive", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const marker = h.document.createElement("div"); marker.setAttribute("role", "status"); marker.textContent = "No more jobs";
  h.document.querySelector("[class*='index_jobs-list__']").append(marker);
  await h.advance(2000); marker.remove();
  await h.advance(60_000);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
});

test("a Jobright end notice cannot finish while a real results loader is still mounted", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const list = h.document.querySelector("[class*='index_jobs-list__']");
  const marker = h.document.createElement("div"); marker.setAttribute("role", "status"); marker.textContent = "No more jobs";
  const loader = h.document.createElement("div"); loader.setAttribute("role", "progressbar");
  list.append(marker, loader);
  await h.advance(150_000);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  loader.remove();
  await h.advance(60_000);
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1);
  assert.match(h.runEnds[0].reason, /^Finished/u);
});

for (const location of ["hidden", "inside card", "details", "outside results", "unrelated text", "wrapped hidden child", "wrapped control", "clipped to zero height"]) test(`Jobright rejects an apparent end notice ${location}`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const marker = h.document.createElement("div"); marker.setAttribute("role", "status");
  marker.textContent = location === "unrelated text" ? "No more jobs are expected to need this deprecated API." : "No more jobs";
  if (location === "hidden") marker.hidden = true;
  if (location.startsWith("wrapped")) {
    const child = h.document.createElement(location === "wrapped control" ? "button" : "span");
    child.textContent = marker.textContent; child.hidden = location === "wrapped hidden child";
    marker.replaceChildren(child);
  }
  if (location === "clipped to zero height") {
    const child = h.document.createElement("span"); child.textContent = marker.textContent;
    marker.replaceChildren(child); marker.style.height = "0px"; marker.style.overflow = "hidden";
  }
  const parent = location === "inside card" ? h.document.getElementById(fixture.A)
    : location === "details" ? h.document.querySelector("#details")
    : location === "outside results" ? h.document.body
    : h.document.querySelector("[class*='index_jobs-list__']");
  parent.append(marker);
  await h.advance(180_000);
  assert.ok(h.state, "a stale, unrelated or hidden message cannot authorize a successful end");
  assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
});

for (const axis of ["vertical", "horizontal"]) test(`Jobright rejects an end notice behind disjoint positive ${axis} clipping bounds`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const outer = h.document.createElement("div"), inner = h.document.createElement("div"), marker = h.document.createElement("span");
  outer.style.overflow = "hidden"; inner.style.overflow = "hidden"; marker.textContent = "No more jobs";
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top });
  outer.getBoundingClientRect = () => axis === "vertical" ? rect(0, 0, 600, 100) : rect(0, 0, 100, 300);
  inner.getBoundingClientRect = () => axis === "vertical" ? rect(0, 200, 600, 300) : rect(200, 0, 300, 300);
  marker.getBoundingClientRect = () => rect(0, 0, 600, 300);
  outer.append(inner); inner.append(marker);
  h.document.querySelector("[class*='index_jobs-list__']").append(outer);
  await h.advance(30_000);
  assert.ok(h.state, "pairwise overlap with the marker does not make the intersection of all clips visible");
  assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
});

test("Jobright rejects an end notice inside the browser viewport but outside the results scrollport", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const marker = h.document.createElement("span"); marker.textContent = "No more jobs";
  marker.getBoundingClientRect = () => ({ left: 0, right: 100, top: 350, bottom: 400, width: 100, height: 50, x: 0, y: 350 });
  h.document.querySelector("[class*='index_jobs-list__']").append(marker);
  await h.advance(30_000);
  assert.ok(h.state, "the fallback results owner still bounds end-of-feed evidence even without overflow styling");
  assert.equal(h.runEnds.length, 0);
});

for (const axis of ["x", "y"]) test(`Jobright only clips a visible end notice on the configured overflow-${axis} axis`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  await h.advance(180_000);
  const wrapper = h.document.createElement("div"), marker = h.document.createElement("span");
  wrapper.style.overflowX = axis === "x" ? "clip" : "visible";
  wrapper.style.overflowY = axis === "y" ? "clip" : "visible";
  marker.textContent = "No more jobs";
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top });
  wrapper.getBoundingClientRect = () => axis === "x" ? rect(0, 200, 600, 300) : rect(200, 0, 300, 300);
  marker.getBoundingClientRect = () => rect(0, 0, 100, 100);
  wrapper.append(marker); h.document.querySelector("[class*='index_jobs-list__']").append(wrapper);
  await h.advance(30_000);
  assert.equal(h.state, null, "overflow:visible on the other axis must not hide the otherwise visible end notice");
  assert.equal(h.runEnds.length, 1); assert.match(h.runEnds[0].reason, /^Finished/u);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
});

test("Jobright does not mistake a late wake during feed-end confirmation for observed quiet time", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.document.querySelector("[data-job-tracker-collection]")?.textContent.includes("Checking for more"); elapsed += 1000) await h.advance(1000);
  assert.match(h.document.querySelector("[data-job-tracker-collection]")?.textContent || "", /Checking for more/);
  assert.ok(h.state);
  h.jump(70_000);
  await h.advance(0);
  assert.ok(h.state, "a late wake resumes checking; it cannot prove completion or an error");
  const notice = h.document.querySelector("[data-job-tracker-collection]");
  assert.notEqual(notice?.getAttribute("role"), "alert");
  assert.doesNotMatch(notice?.textContent || "", /^Finished/);
  const before = h.scrollAttempts.length;
  await h.advance(15_000);
  assert.ok(h.scrollAttempts.length > before, "after the late wake, bottom polling must actually continue");
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.runEnds.length, 0);
});

for (const interruption of ["Stop", "filter change"]) test(`Jobright ${interruption} during feed-end confirmation prevents delayed capture`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, lazy: fixture.job(last), lazyDelay: 25_000 });
  for (let elapsed = 0; !h.detailCloses.length && elapsed < 60_000; elapsed += 1000) await h.advance(1000);
  await h.advance(10_000);
  assert.ok(h.state, "the run must still be confirming the feed end");
  assert.deepEqual(h.batchArrivals, []);
  if (interruption === "Stop") await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  else {
    const country = h.document.querySelector("[data-preference-key='country'] span");
    country.setAttribute("title", "United Kingdom"); country.textContent = "United Kingdom";
  }
  await h.advance(120_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.runEnds.length, 1);
  assert.equal(h.state, null);
  assert.deepEqual(h.actions, []);
});

test("restarting a Jobright collector on the same page reports already submitted jobs as skipped without another capture", async (t) => {
  const h = setup(t);
  for (let elapsed = 0; !h.captures.length && elapsed < 30000; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  await h.request({ type: 'KAI_TRACKER_RUN_STOP' });
  await h.advance(0);
  const restarted = h.start();
  await h.advance(0); await restarted;
  await h.advance(180000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.equal(h.selections.filter(id => id === fixture.A).length, 1);
  const reports = h.messages.filter(message => message.type === 'KAI_TRACKER_NOT_SAVED' && message.job.jobId === fixture.A);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reasonCode, 'ALREADY_CAPTURED');
  assert.equal(reports[0].job.verificationReason, 'Skipped: this job was already submitted from this page.');
  assert.equal(h.messages.some(message => message.type === 'KAI_TRACKER_NOT_SAVED' && message.reasonCode === 'CARD_UNAVAILABLE'), false);
  assert.deepEqual(h.actions, []);
});

test("a genuinely changed uncaptured Jobright card remains unavailable rather than already submitted", async (t) => {
  const h = setup(t);
  const sendMessage = h.window.chrome.runtime.sendMessage;
  let changed = false;
  h.window.chrome.runtime.sendMessage = async message => {
    if (!changed && message.type === 'KAI_TRACKER_CLASSIFY_COMPANIES' && message.companies.length === 1 && message.companies[0] === 'Company 1') {
      changed = true;
      h.document.getElementById(fixture.A).querySelector('h2').textContent = 'Different vacancy';
    }
    return sendMessage(message);
  };
  await h.advance(180000);
  assert.equal(changed, true);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.B]);
  const report = h.messages.find(message => message.type === 'KAI_TRACKER_NOT_SAVED' && message.job.jobId === fixture.A);
  assert.equal(report.reasonCode, 'CARD_UNAVAILABLE');
  assert.equal(h.messages.some(message => message.type === 'KAI_TRACKER_NOT_SAVED' && message.reasonCode === 'ALREADY_CAPTURED'), false);
});

test("opening Jobright details preserves the committed US search through the list leave transition", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { listLeaveOnSelect: true, lazy: fixture.job(last) });
  const committed = h.window.JobrightJobScraper.searchContext().filterKey;
  await h.advance(180_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.deepEqual(h.detailCloses, [fixture.A, fixture.B, last]);
  assert.ok(h.captures.every((capture) => capture.job.selectedRegion === "us" &&
    capture.job.selectedRegionSource === "search-control" && capture.job.searchContextKey === committed));
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const change of ["removed", "changed title", "ambiguous", "unusable link"]) test(`Jobright skips an unselected card ${change} while closing the prior job and continues with the next exact job`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job(), fixture.job(fixture.B), fixture.job(last)], listLeaveOnSelect: true,
    afterClose(document, closedId) {
      if (closedId !== fixture.A) return;
      const next = document.getElementById(fixture.B);
      if (change === "removed") next.remove();
      else if (change === "changed title") next.querySelector("h2").textContent = "A different vacancy";
      else if (change === "ambiguous") next.after(next.cloneNode(true));
      else next.querySelector("a").href = "https://unrelated.example/jobs/another-vacancy";
    } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, last]);
  assert.deepEqual(h.selections, [fixture.A, last], "the stale candidate never receives a native selection click");
  const reports = h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].job.jobId, fixture.B); assert.equal(reports[0].reasonCode, "CARD_UNAVAILABLE");
  assert.match(reports[0].job.verificationReason, /card.*changed|unavailable|identity/iu);
  assert.ok(h.captures.every(capture => capture.job.selectedRegion === "us"));
  const checkpoint = h.messages.filter(message => message.type === "KAI_TRACKER_RUN_CHECKPOINT").at(-1);
  assert.equal(checkpoint.state.counts.skipped, 1); assert.equal(checkpoint.state.counts.researching, 2);
  assert.deepEqual(h.actions, []); assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("Jobright still stops if the committed country changes while closing the prior job", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job(), fixture.job(fixture.B), fixture.job(last)], listLeaveOnSelect: true,
    afterClose(document, closedId) {
      if (closedId !== fixture.A) return;
      document.getElementById(fixture.B).remove();
      const country = document.querySelector("[data-preference-key='country'] span");
      country.title = "United Kingdom"; country.textContent = "United Kingdom";
    } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.state, null); assert.deepEqual(h.actions, []);
});

test("React replacing a selected Jobright card with the same job does not lose its capture", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, replaceCardOnOpen: value => ({ ...value }) });
  const original = h.document.querySelector(".job-card-flag-classname");
  await h.advance(180_000);
  assert.equal(original.isConnected, false, "selection replaces the actual card node");
  assert.notEqual(h.document.querySelector(".job-card-flag-classname"), original);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.deepEqual(h.actions, []);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
});

test("an authorized Jobright selection can capture exact loaded details after its entire card unmounts", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, removeCardOnOpen: true });
  const original = h.document.querySelector(".job-card-flag-classname");
  await h.advance(4500);
  assert.equal(original.isConnected, false);
  assert.equal(h.document.getElementById(fixture.A), null);
  await h.advance(180_000);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.equal(h.captures[0].job.company, "Company 1");
  assert.equal(h.captures[0].job.title, "Software Engineer 1");
  assert.equal(h.captures[0].job.selectedRegion, "us");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const failure of ["wrong metadata", "stale job detail", "missing description"]) test(`an unmounted Jobright card cannot authorize ${failure}`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, removeCardOnOpen: true,
    detailsOnOpen(details) {
      if (failure === "wrong metadata") for (const node of details.querySelectorAll("[data-time-filter-job]")) node.setAttribute("data-time-filter-job", fixture.B);
      else if (failure === "stale job detail") details.innerHTML = fixture.details(fixture.job(fixture.B));
      else details.querySelector("#overview-1").remove();
    } });
  await h.advance(95_000);
  assert.equal(h.captures.length, 0);
  assert.deepEqual(h.selections, [fixture.A, fixture.A], "one readiness window permits only one pre-capture reopening");
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false, "the bounded second wait has not expired");
  await h.advance(95_000);
  assert.equal(h.captures.length, 0);
  const reports = h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 1);
  const report = reports[0];
  assert.equal(report?.job.jobId, fixture.A);
  assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.equal(report?.job.trackerVersion, "0.8.6");
  assert.ok(report.job.verificationReason.length > 0 && report.job.verificationReason.length <= 2000);
  assert.match(report.job.verificationReason, /180-second/);
  assert.deepEqual(h.selections, [fixture.A, fixture.A], "readiness expiry never creates another retry");
  assert.deepEqual(h.actions, []);
  await h.advance(45_000); // A reported bad detail does not prove that the feed has ended.
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("an unmounted selected Jobright card cannot bypass a committed country change", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, removeCardOnOpen: true, changedCountryInDetail: true });
  await h.advance(4500);
  assert.equal(h.document.getElementById(fixture.A), null);
  await h.advance(80_000);
  assert.equal(h.captures.length, 0);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.actions, []);
  assert.equal(h.state, null);
});

test("one bounded Jobright detail retry rebinds a fresh same-job card before the single capture", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, replaceCardOnOpen: value => ({ ...value }),
    detailsOnOpen(details, _value, opens) {
      if (opens === 1) for (const node of details.querySelectorAll("[data-time-filter-job]")) node.setAttribute("data-time-filter-job", fixture.B);
    } });
  const original = h.document.querySelector(".job-card-flag-classname");
  await h.advance(180_000);
  assert.equal(original.isConnected, false);
  assert.deepEqual(h.selections, [fixture.A, fixture.A]);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  assert.deepEqual(h.actions, []);
});

for (const invalid of ["duplicate selected card", "duplicate selected ID with a different employer", "changed linked job ID"]) test(`a present ${invalid} cannot use the absent-card detail authority`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true,
    detailsOnOpen(details, value) {
      const card = details.ownerDocument.getElementById(value.id);
      if (invalid.startsWith("duplicate")) {
        const duplicate = card.cloneNode(true);
        if (invalid.includes("different employer")) duplicate.querySelector("[class*='index_company-name__']").textContent = "Different Employer";
        card.after(duplicate);
      }
      else card.querySelector("a").href = `/jobs/info/${fixture.B}`;
    } });
  await h.advance(180_000);
  assert.equal(h.captures.length, 0);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.equal(report?.job.jobId, fixture.A);
  assert.ok(report.job.verificationReason.length > 0);
  assert.deepEqual(h.actions, []);
});

for (const changed of [{ company: "Different Employer" }, { title: "Different Vacancy" }]) test(`a replacement card with a changed ${Object.keys(changed)[0]} cannot authorize the original capture`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, replaceCardOnOpen: value => ({ ...value, ...changed }) });
  await h.advance(180_000);
  assert.equal(h.captures.length, 0);
  const report = h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report?.job.jobId, fixture.A);
  assert.equal(report?.reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.deepEqual(h.actions, []);
});

test("case-only company and title changes in a replacement card and its detail retain the same job", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true,
    replaceCardOnOpen: value => ({ ...value, company: value.company.toUpperCase(), title: value.title.toUpperCase() }),
    detailsOnOpen(details) {
      details.querySelector("h1").textContent = "SOFTWARE ENGINEER 1";
      details.querySelector(".index_company-job__header h2").textContent = "COMPANY 1 · 5 minutes ago";
    } });
  await h.advance(180_000);
  assert.equal(h.captures.length, 1);
  assert.equal(h.captures[0].job.jobId, fixture.A);
  assert.equal(h.captures[0].job.company.toLowerCase(), "company 1");
  assert.equal(h.captures[0].job.title.toLowerCase(), "software engineer 1");
  assert.deepEqual(h.actions, []);
});

test("a verified external original job remains collectible when Jobright's Apply widget is absent", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], detailsOnOpen(details) { details.querySelector("#apply-now-button-id").remove(); } });
  await h.advance(180_000);
  assert.equal(h.captures.length, 1);
  assert.equal(h.captures[0].job.jobId, fixture.A);
  assert.equal(h.captures[0].job.isEasyApply, false);
  assert.equal(h.captures[0].job.applicationsAvailable, true);
  assert.equal(h.captures[0].job.applyUrl, `https://careers.example.com/${fixture.A}`);
  assert.deepEqual(h.actions, []);
});

test("a portal fallback with no Apply widget cannot reach downstream capture", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], detailsOnOpen(details) {
    details.querySelector("#apply-now-button-id").remove();
    details.querySelector("a[href^='https://careers']").remove();
  } });
  await h.advance(95_000);
  assert.equal(h.captures.length, 0);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  assert.deepEqual(h.selections, [fixture.A, fixture.A]);
  await h.advance(95_000);
  assert.equal(h.captures.length, 0);
  const reports = h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.match(reports[0].job.verificationReason, /application control|Apply/);
  assert.match(reports[0].job.verificationReason, /180-second/);
  assert.deepEqual(h.actions, []);
});

test("a Jobright detail that fails to render initially can reopen once and queue the verified job", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, resultsNavigation: true, stale: (_value, opens) => opens === 1 });
  await h.advance(180_000);
  assert.deepEqual(h.selections, [fixture.A, fixture.A]);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.resultNavigations, [`/jobs/info/${fixture.A}`]);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("a permanently missing Jobright detail is reported after bounded recovery and the next job can queue", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true, stale: value => value.id === fixture.A });
  await h.advance(95_000);
  assert.deepEqual(h.selections, [fixture.A, fixture.A]);
  assert.equal(h.captures.length, 0);
  assert.equal(h.messages.some(message => message.type === "KAI_TRACKER_NOT_SAVED"), false);
  await h.advance(130_000);
  assert.deepEqual(h.selections, [fixture.A, fixture.A, fixture.B]);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.B]);
  const reports = h.messages.filter(message => message.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].job.jobId, fixture.A);
  assert.equal(reports[0].reasonCode, "DETAILS_NOT_CONFIRMED");
  assert.match(reports[0].job.verificationReason, /180-second/);
  assert.deepEqual(h.resultNavigations, [`/jobs/info/${fixture.A}`, `/jobs/info/${fixture.A}`]);
  assert.deepEqual(h.actions, []);
  await h.advance(45_000); // The next job is queued while the feed remains available for later batches.
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("Jobright waits for the result list to fade back in after the detail route closes", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { listLeaveOnSelect: true, closeFadeDelay: 450, lazy: fixture.job(last) });
  const committed = h.window.JobrightJobScraper.searchContext().filterKey;
  await h.advance(180_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.deepEqual(h.detailCloses, [fixture.A, fixture.B, last]);
  assert.ok(h.captures.every((capture) => capture.job.searchContextKey === committed && capture.job.selectedRegion === "us"));
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("Jobright waits beyond fifteen seconds for the original result filters to hydrate before continuing", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeFadeDelay: 20_000 });
  const committed = h.window.JobrightJobScraper.searchContext().filterKey;
  for (let elapsed = 0; elapsed < 60_000 && !h.detailCloses.length; elapsed += 1000) await h.advance(1000);
  await h.advance(16_000);
  assert.deepEqual(h.selections, [fixture.A], "a hidden result list is not ready for the next selection");
  assert.ok(h.state, "slow hydration stays within the bounded return window");
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(h.captures.every(capture => capture.job.searchContextKey === committed && capture.job.selectedRegion === "us"));
  assert.deepEqual(h.detailCloses, [fixture.A, fixture.B]);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("a resumed Jobright results route waits for its collapsed list before selecting any job", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, initialListDelay: 20_000 });
  const committed = h.window.JobrightJobScraper.searchContext().filterKey;
  assert.ok(committed, "the committed country controls remain readable outside the collapsing list");
  await h.advance(16_000);
  assert.equal(h.window.location.pathname, "/jobs/recommend");
  assert.deepEqual(h.selections, []); assert.deepEqual(h.closeAttempts, []);
  assert.ok(h.state, "resuming must wait through a slow result-list transition");
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(h.captures.every(capture => capture.job.searchContextKey === committed));
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

function missingFiltersDuringLease(t, { afterRecovery = null, ...options } = {}) {
  const locks = collectionLocks(), request = locks.request.bind(locks);
  let h, detachedHeader, originalParent, lostAt;
  locks.request = (...args) => {
    // The committed controls were readable when resume validated the run.
    // React then unmounts them while the async lease is being acquired,
    // before returnToResults sees the already-open recommendations route.
    if (!detachedHeader) {
      detachedHeader = h.document.querySelector("header"); originalParent = detachedHeader.parentElement;
      lostAt = h.now; detachedHeader.remove();
    }
    return request(...args);
  };
  h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true, locks, ...options });
  const link = h.document.querySelector("a[href='/jobs/recommend']");
  link.addEventListener("click", () => {
    originalParent.prepend(detachedHeader);
    if (afterRecovery) afterRecovery(h.document, h.window);
  });
  return { h, link, get detachedHeader() { return detachedHeader; }, get lostAt() { return lostAt; } };
}

test("Jobright recovers verified results when filters disappear during lease acquisition before any detail close", async (t) => {
  const { h } = missingFiltersDuringLease(t);
  await h.advance(4000);
  assert.equal(h.window.location.pathname, "/jobs/recommend");
  assert.equal(h.document.querySelector("header"), null);
  assert.deepEqual(h.closeAttempts, []); assert.deepEqual(h.selections, []); assert.deepEqual(h.captures, []);
  assert.deepEqual(h.resultNavigations, [], "the already-open results route first gets time to hydrate");
  await h.advance(96_000);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"], h.runEnds[0]?.reason || "the verified results link should recover the missing topbar");
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.ok(h.captures.every(capture => capture.job.selectedRegion === "us" && capture.job.selectedRegionSource === "search-control"));
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("Jobright validates the restored country after missing-filter recovery before selecting any job", async (t) => {
  const { h } = missingFiltersDuringLease(t, { afterRecovery(document) {
    const country = document.querySelector("[data-preference-key='country'] span");
    country.title = "United Kingdom"; country.textContent = "United Kingdom";
  } });
  await h.advance(100_000);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"]);
  assert.deepEqual(h.selections, []); assert.deepEqual(h.captures, []);
  assert.equal(h.state, null);
  assert.match(h.runEnds.at(-1)?.reason || "", /search changed/iu);
  assert.deepEqual(h.actions, []);
});

test("Jobright preserves a fresh verified search when decorative country-button text changes", async (t) => {
  let observed;
  const h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true,
    afterClose(document, closedId) {
      if (closedId !== fixture.A) return;
      const scraper = document.defaultView.JobrightJobScraper;
      const before = scraper.searchContext(document, document.defaultView.location.href);
      const country = document.querySelector("[data-preference-key='country'] button");
      country.append(" 0");
      const after = scraper.searchContext(document, document.defaultView.location.href);
      observed = { before: before.filterKey, after: after.filterKey, region: after.selectedRegion,
        source: after.selectedRegionSource, text: country.textContent };
    } });
  await h.advance(140_000);
  assert.ok(observed?.before);
  assert.equal(observed.after, observed.before, "the authoritative selected span still describes the same frozen search");
  assert.equal(observed.region, "us"); assert.equal(observed.source, "search-control");
  assert.match(observed.text, /United States 0$/u);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B], h.runEnds.at(-1)?.reason || "decorative text must not invalidate a fully reverified search");
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.deepEqual(h.resultNavigations, []);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

for (const change of ["query", "country", "work location", "Stop"]) test(`Jobright rejects ${change} changes while the previously verified filters are unmounted`, async (t) => {
  const transition = missingFiltersDuringLease(t), h = transition.h;
  await h.advance(1000);
  if (change === "query") h.window.history.replaceState({}, "", "/jobs/recommend?country=Canada");
  else if (change === "Stop") await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  else {
    const key = change === "country" ? "country" : "workLocation";
    const replacement = transition.detachedHeader.querySelector(`[data-preference-key='${key}']`).cloneNode(true);
    const label = replacement.querySelector("span"); label.title = change === "country" ? "United Kingdom" : "Hybrid"; label.textContent = label.title;
    h.document.body.prepend(replacement);
  }
  await h.advance(100_000);
  assert.deepEqual(h.resultNavigations, [], "changed or stopped runs cannot use the preserved results link");
  assert.deepEqual(h.selections, []); assert.deepEqual(h.captures, []);
  assert.equal(h.state, null);
  if (change !== "Stop") assert.match(h.runEnds.at(-1)?.reason || "", /search changed/iu);
  assert.deepEqual(h.actions, []);
});

for (const change of ["replaced", "retargeted", "hidden"]) test(`Jobright rejects a ${change} cached results link when filters disappeared before return recovery`, async (t) => {
  const { h, link } = missingFiltersDuringLease(t);
  await h.advance(1000);
  const unexpected = [];
  if (change === "replaced") {
    const replacement = link.cloneNode(true); replacement.addEventListener("click", event => { event.preventDefault(); unexpected.push("replacement clicked"); });
    link.replaceWith(replacement);
  } else if (change === "retargeted") link.href = "/jobs/recommend?country=Canada";
  else link.hidden = true;
  await h.advance(100_000);
  assert.deepEqual(unexpected, []); assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, []); assert.deepEqual(h.captures, []);
  assert.equal(h.state, null);
  assert.doesNotMatch(h.runEnds.at(-1)?.reason || "", /^Finished/u);
  assert.deepEqual(h.actions, []);
});

function automaticResultsReturnAfterCapture(t, { afterRecovery = null, duringTransition = null, transitionOnWait = false, hidden = false } = {}) {
  const h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true, hidden });
  const send = h.window.chrome.runtime.sendMessage;
  let detachedHeader, originalParent;
  h.window.chrome.runtime.sendMessage = async value => {
    const response = await send(value);
    const trigger = transitionOnWait ? value.type === "KAI_TRACKER_RUN_WAIT" : value.type === "KAI_TRACKER_CAPTURE";
    if (!detachedHeader && trigger && h.captures.length === 1) {
      // The site's async transition closes details after the accepted write,
      // outside the adapter's own close call and its per-call close proof.
      h.window.history.replaceState({}, "", "/jobs/recommend");
      h.document.querySelector("#details").replaceChildren();
      const list = h.document.querySelector("[class*='index_jobs-list__']");
      list.classList.remove("index_jobs-list-leave___nSi4"); list.style.removeProperty("opacity");
      detachedHeader = h.document.querySelector("header"); originalParent = detachedHeader.parentElement; detachedHeader.remove();
      if (duringTransition) await duringTransition(h);
    }
    return response;
  };
  h.document.querySelector("a[href='/jobs/recommend']").addEventListener("click", () => {
    if (detachedHeader) originalParent.prepend(detachedHeader);
    if (afterRecovery) afterRecovery(h);
  });
  return h;
}

test("Jobright recovers an automatic results return with missing filters after an accepted capture", async (t) => {
  const h = automaticResultsReturnAfterCapture(t);
  await h.advance(140_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B], h.runEnds.at(-1)?.reason || "collection should recover after the accepted first capture");
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"]);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("Jobright recovers missing filters when the site returns during a worker timer gap", async (t) => {
  const h = automaticResultsReturnAfterCapture(t, { transitionOnWait: true });
  await h.advance(140_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B], h.runEnds.at(-1)?.reason || "the timer gap must rehydrate before the strict guard resumes");
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"]);
  assert.ok(h.state); assert.equal(h.state.counts.researching, 2); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("an uncertain Jobright capture does not navigate for reconciliation or retry its write", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true });
  const send = h.window.chrome.runtime.sendMessage;
  let attemptedAt;
  h.window.chrome.runtime.sendMessage = async value => {
    if (value.type !== "KAI_TRACKER_CAPTURE") return send(value);
    await send(value); attemptedAt = h.now;
    h.window.history.replaceState({}, "", "/jobs/recommend");
    h.document.querySelector("#details").replaceChildren();
    const list = h.document.querySelector("[class*='index_jobs-list__']");
    list.classList.remove("index_jobs-list-leave___nSi4"); list.style.removeProperty("opacity");
    h.document.querySelector("header").remove();
    throw new Error("The capture acknowledgement was lost; the write is uncertain.");
  };
  await h.advance(140_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A], "an uncertain write is attempted exactly once");
  assert.deepEqual(h.selections, [fixture.A]); assert.deepEqual(h.resultNavigations, []);
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1);
  assert.match(h.runEnds[0].reason, /acknowledgement was lost/iu);
  assert.equal(h.runEnds[0].counts.researching, 0, "an unacknowledged capture is not counted as accepted");
  assert.ok(h.runEnds[0].at - attemptedAt < 5000, "finalizing the failure must not enter another results-return timeout");
  assert.deepEqual(h.actions, []);
});

function deferFirstCaptureReply(h) {
  const send = h.window.chrome.runtime.sendMessage;
  let acknowledge, attemptedAt;
  h.window.chrome.runtime.sendMessage = async value => {
    const response = await send(value);
    if (value.type !== "KAI_TRACKER_CAPTURE" || acknowledge) return response;
    attemptedAt = h.now;
    return new Promise(resolve => { acknowledge = () => resolve(response); });
  };
  return { get attemptedAt() { return attemptedAt; }, acknowledge() { acknowledge?.(); } };
}

async function reachPendingCapture(h, pending) {
  for (let elapsed = 0; elapsed < 30_000 && pending.attemptedAt === undefined; elapsed += 100) await h.advance(100);
  assert.notEqual(pending.attemptedAt, undefined, "the first exact job must reach its capture acknowledgment wait");
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
}

test("a fulfilled Jobright capture reply survives a later page-clock jump", async (t) => {
  const h = setup(t, { hidden: true });
  const pending = deferFirstCaptureReply(h);
  await reachPendingCapture(h, pending);
  pending.acknowledge();
  await h.advance(0); // The reply promise has actually fulfilled before the page sleeps.
  h.jump(70_000);
  await h.advance(60_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.equal(h.state.counts.researching, 2);
  assert.deepEqual(h.actions, []);
});

test("an overdue Jobright watchdog drains a queued capture reply without resending", async (t) => {
  const h = setup(t, { hidden: true });
  const pending = deferFirstCaptureReply(h);
  await reachPendingCapture(h, pending);
  // The background reply is not yet delivered to this page. Its overdue
  // watchdog task runs first when the page wakes, before the reply task.
  h.jump(70_000);
  await h.advance(0);
  assert.ok(h.state, "a late watchdog must allow a bounded reply-drain grace");
  assert.equal(h.runEnds.length, 0);
  pending.acknowledge();
  await h.advance(60_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_CAPTURE").length, 2, "each job is sent exactly once");
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.equal(h.state.counts.researching, 2);
  assert.deepEqual(h.actions, []);
});

for (const lateWake of [false, true]) test(`a genuinely missing Jobright capture reply stops as uncertain ${lateWake ? "after a bounded late-wake grace" : "at the normal deadline"}`, async (t) => {
  const h = setup(t, { hidden: true });
  const pending = deferFirstCaptureReply(h);
  await reachPendingCapture(h, pending);
  if (lateWake) {
    h.jump(70_000); await h.advance(0);
    await h.advance(4999);
    assert.ok(h.state); assert.equal(h.runEnds.length, 0, "the one reply-drain grace remains bounded to five seconds");
    await h.advance(1);
  } else await h.advance(40_000);
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A], "an uncertain capture must never be retried");
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_CAPTURE").length, 1);
  assert.match(h.runEnds[0].reason, /acknowledg.*uncertain/iu);
  assert.match(h.runEnds[0].reason, /operation: CAPTURE/iu);
  assert.match(h.runEnds[0].reason, /hidden: true/iu);
  assert.match(h.runEnds[0].reason, new RegExp(`reply grace: ${lateWake ? 5000 : 0} ms`, "iu"));
  assert.ok(h.runEnds[0].at - pending.attemptedAt <= (lateWake ? 75_000 : 40_000));
  assert.equal(h.runEnds[0].counts.researching, 0, "a missing acknowledgment cannot be counted as accepted");
  pending.acknowledge(); await h.advance(60_000);
  assert.equal(h.runEnds.length, 1); assert.equal(h.captures.length, 1, "a late acknowledgment cannot restart the stopped run");
  assert.deepEqual(h.actions, []);
});

for (const lateWake of [false, true]) test(`Stop cancels a Jobright capture reply ${lateWake ? "during its late-wake grace" : "before its deadline"}`, async (t) => {
  const locks = collectionLocks(), h = setup(t, { hidden: true, locks });
  const pending = deferFirstCaptureReply(h);
  await reachPendingCapture(h, pending);
  if (lateWake) { h.jump(70_000); await h.advance(0); }
  const stoppedAt = h.now;
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(1000);
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1);
  assert.ok(h.runEnds[0].at - stoppedAt <= 1000, "Stop must not wait for a reply or watchdog deadline");
  assert.match(h.runEnds[0].reason, /^Job collection stopped\./u);
  assert.equal(h.runEnds[0].counts.researching, 0, "a truly pending acknowledgment is not known to be accepted");
  assert.equal(locks.held, false);
  pending.acknowledge(); await h.advance(120_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.selections, [fixture.A]); assert.equal(h.runEnds.length, 1);
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_CAPTURE").length, 1);
  assert.deepEqual(h.actions, []);
});

for (const hidden of [false, true]) test(`Stop preserves an already-settling accepted Jobright capture without another selection (${hidden ? "hidden" : "visible"})`, async (t) => {
  const h = automaticResultsReturnAfterCapture(t, {
    hidden,
    async duringTransition(current) { await current.request({ type: "KAI_TRACKER_RUN_STOP" }); }
  });
  await h.advance(60_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_CAPTURE").length, 1);
  assert.deepEqual(h.selections, [fixture.A]); assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.detailCloses, [], "Stop cannot initiate another detail-return navigation");
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1);
  assert.equal(h.runEnds[0].counts.researching, 1, "an acknowledgment already settling at Stop retains its accepted count");
  assert.equal(h.runEnds[0].hidden, hidden);
  assert.match(h.runEnds[0].reason, /^Job collection stopped\./u);
  assert.equal(h.window.navigator.locks.held, false);
  assert.deepEqual(h.actions, []);
});

for (const change of ["restored country", "query", "Stop"]) test(`Jobright prevents further captures after an automatic return when ${change} changes`, async (t) => {
  const h = automaticResultsReturnAfterCapture(t, {
    afterRecovery(current) {
      if (change !== "restored country") return;
      const label = current.document.querySelector("[data-preference-key='country'] span");
      label.title = "United Kingdom"; label.textContent = "United Kingdom";
    },
    async duringTransition(current) {
      if (change === "query") current.window.history.replaceState({}, "", "/jobs/recommend?country=Canada");
      else if (change === "Stop") await current.request({ type: "KAI_TRACKER_RUN_STOP" });
    }
  });
  await h.advance(140_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A], "the accepted write is preserved once and no next job is captured");
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.resultNavigations, change === "restored country" ? ["/jobs/recommend"] : []);
  assert.equal(h.state, null);
  assert.equal(h.runEnds.at(-1)?.counts?.researching, 1, "the run summary must retain the already accepted first capture");
  if (change !== "Stop") assert.match(h.runEnds.at(-1)?.reason || "", /search changed/iu);
  assert.deepEqual(h.actions, []);
});

test("Jobright can reopen exact results after the close changes route before its collapsed list restores", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "route-only", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  const closedAt = h.closeAttempts[0].at;
  assert.equal(h.window.location.pathname, "/jobs/recommend");
  assert.equal(h.window.JobrightJobScraper.searchContext().filterKey, "");
  assert.ok(h.document.querySelector("[class*='index_jobs-list-leave__']"));
  await h.advance(Math.max(0, closedAt + 4900 - h.now));
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.resultNavigations, []);
  await h.advance(1000);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"]);
  assert.ok(h.resultNavigationTimes[0] - closedAt >= 5000);
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.detailCloses, [fixture.A, fixture.B]);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend", "/jobs/recommend"]);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("Jobright reopens only its pre-close observed results link when its own close unmounts the filters", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "filters-missing", resultsNavigation: true });
  const committed = h.window.JobrightJobScraper.searchContext().filterKey;
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  const closedAt = h.closeAttempts[0].at;
  assert.equal(h.window.location.pathname, "/jobs/recommend");
  assert.equal(h.document.querySelector("[class*='index_jobs-list-leave__']"), null);
  assert.equal(h.document.querySelector("header"), null);
  assert.equal(h.window.JobrightJobScraper.searchContext().filterKey, "");
  await h.advance(Math.max(0, closedAt + 4900 - h.now));
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A], "missing controls never authorize selecting the next job");
  await h.advance(1000);
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend"]);
  assert.ok(h.resultNavigationTimes[0] - closedAt >= 5000);
  assert.equal(h.window.JobrightJobScraper.searchContext().filterKey, committed);
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(h.captures.every(capture => capture.job.searchContextKey === committed && capture.job.selectedRegion === "us"));
  assert.deepEqual(h.resultNavigations, ["/jobs/recommend", "/jobs/recommend"]);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const change of ["replaced", "retargeted", "hidden"]) test(`Jobright rejects a ${change} results link after its own close removes the filters`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, closeBehavior: "filters-missing", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  const link = h.document.querySelector("a[href='/jobs/recommend']");
  const unexpected = [];
  if (change === "replaced") {
    const replacement = link.cloneNode(true);
    replacement.addEventListener("click", event => { event.preventDefault(); unexpected.push("replaced link clicked"); });
    link.replaceWith(replacement);
  } else if (change === "retargeted") link.href = "/jobs/recommend?country=Canada";
  else link.hidden = true;
  await h.advance(95_000);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(h.closeAttempts.map(attempt => attempt.id), ["job-detail-close-button"]);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 1);
  assert.equal(h.state, null);
});

test("Jobright does not use the cached results link after a readable changed country returns", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "filters-missing", resultsNavigation: true });
  const country = h.document.querySelector("[data-preference-key='country']").cloneNode(true);
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  const label = country.querySelector("span"); label.title = "United Kingdom"; label.textContent = "United Kingdom";
  h.document.body.prepend(country);
  await h.advance(6000);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 1);
  assert.equal(h.state, null);
});

test("Jobright does not use the cached results link after the current search query changes", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "filters-missing", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  h.window.history.replaceState({}, "", "/jobs/recommend?country=Canada");
  await h.advance(6000);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.state, null);
});

test("stopping Jobright after its own close unmounts filters prevents cached-link recovery", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "filters-missing", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(95_000);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 1);
  assert.equal(h.state, null);
});

test("missing initial Jobright search controls cannot authorize an observed results-link recovery", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, resultsNavigation: true });
  h.document.querySelector("header").remove();
  await h.advance(95_000);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.closeAttempts, []);
  assert.deepEqual(h.selections, []);
  assert.equal(h.captures.length, 0);
});

for (const staleControl of ["hidden", "inert", "disabled"]) test(`Jobright never clicks a ${staleControl} stale close ahead of the enabled close`, async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, detailsOnOpen(details) {
    const stale = details.querySelector("#job-detail-close-button"), enabled = stale.cloneNode(true);
    stale.id = "stale-job-detail-close-button";
    if (staleControl === "hidden") stale.hidden = true;
    else if (staleControl === "inert") { const parent = details.ownerDocument.createElement("div"); parent.setAttribute("inert", ""); stale.replaceWith(parent); parent.append(stale); }
    else stale.disabled = true;
    if (staleControl === "inert") stale.parentElement.after(enabled);
    else stale.after(enabled);
  } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.closeAttempts.map(attempt => attempt.id), ["job-detail-close-button", "job-detail-close-button"]);
  assert.deepEqual(h.resultNavigations, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("ambiguous enabled Jobright close controls use the observed exact results link without guessing a close", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, resultsNavigation: true, detailsOnOpen(details) {
    const close = details.querySelector("#job-detail-close-button"), second = close.cloneNode(true);
    second.id = "second-job-detail-close-button"; close.after(second);
  } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.closeAttempts, []);
  assert.deepEqual(h.resultNavigations, [`/jobs/info/${fixture.A}`]);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("an enabled no-op Jobright close falls back once to the observed exact search after five seconds", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, closeBehavior: "noop", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  assert.equal(h.closeAttempts.length, 1);
  const closedAt = h.closeAttempts[0].at;
  await h.advance(Math.max(0, closedAt + 4900 - h.now));
  assert.deepEqual(h.resultNavigations, [], "do not navigate while the selected close may still be completing");
  await h.advance(1000);
  assert.deepEqual(h.resultNavigations, [`/jobs/info/${fixture.A}`]);
  assert.ok(h.resultNavigationTimes[0] - closedAt >= 5000 && h.resultNavigationTimes[0] - closedAt <= 5400);
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A]);
  assert.equal(h.closeAttempts.length, 1); assert.equal(h.resultNavigations.length, 1);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const href of ["https://unrelated.example/jobs/recommend", "/jobs/recommend?country=Canada"]) test(`a no-op Jobright close never follows the unsafe results link ${href}`, async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, closeBehavior: "noop", resultsNavigation: href });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  await h.advance(95_000);
  assert.deepEqual(h.closeAttempts.map(attempt => attempt.id), ["job-detail-close-button"]);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.state, null);
});

test("a committed country change while a no-op Jobright close waits blocks the fallback link", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "noop", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  const country = h.document.querySelector("[data-preference-key='country'] span");
  country.setAttribute("title", "United Kingdom"); country.textContent = "United Kingdom";
  await h.advance(6000);
  assert.deepEqual(h.closeAttempts.map(attempt => attempt.id), ["job-detail-close-button"]);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.state, null);
});

test("missing committed Jobright filters never authorize the no-op close fallback", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "noop", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  h.document.querySelector("header").remove();
  await h.advance(95_000);
  assert.equal(h.closeAttempts.length, 1);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 1, "the missing filters cannot authorize another job capture");
  assert.equal(h.state, null);
});

test("stopping during Jobright's return wait prevents its delayed fallback and next selection", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeBehavior: "noop", resultsNavigation: true });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(0);
  assert.match(h.document.querySelector("[data-job-tracker-collection]").textContent, /stopped/iu);
  assert.deepEqual(h.resultNavigations, []);
  await h.advance(250);
  assert.equal(h.state, null);
  await h.advance(95_000);
  assert.deepEqual(h.closeAttempts.map(attempt => attempt.id), ["job-detail-close-button"]);
  assert.deepEqual(h.resultNavigations, []);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 1);
});

test("Jobright's return deadline uses wall time even if a background timer resumes late", async (t) => {
  const h = setup(t, { jobs: [fixture.job()], listLeaveOnSelect: true, closeBehavior: "noop" });
  for (let elapsed = 0; elapsed < 60_000 && !h.closeAttempts.length; elapsed += 1000) await h.advance(1000);
  assert.ok(h.state);
  h.jump(91_000);
  await h.advance(0);
  assert.equal(h.state, null, "a resumed callback must not start another ninety seconds of polling");
  assert.equal(h.closeAttempts.length, 1);
  assert.deepEqual(h.resultNavigations, []);
});

test("Jobright stops after a bounded wait when the closed detail never restores the result list", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, closeFadeDelay: Infinity });
  for (let elapsed = 0; elapsed < 60_000 && !h.detailCloses.length; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.detailCloses, [fixture.A]);
  await h.advance(1000);
  assert.ok(h.state, "the closing transition must have time to restore the verified search");
  await h.advance(95_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A]);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.actions, []);
  assert.equal(h.state, null);
  assert.equal(h.runEnds.length, 1);
  assert.match(h.runEnds[0].reason, /did not return within 90 seconds/iu);
  assert.ok(h.runEnds[0].at - h.detailCloseTimes[0].at <= 90_000,
    "reporting or finalizing a failed return must not start another recovery deadline");
  assert.equal(h.runEnds[0].counts.researching, 1, "the accepted first job remains counted after the later return fails");
});

test("Jobright match-score progressbars do not block lazy loading or completion", async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { listLeaveOnSelect: true, matchScores: true, lazy: fixture.job(last) });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.deepEqual(h.detailCloses, [fixture.A, fixture.B, last]);
  assert.equal(h.document.querySelectorAll("[role='progressbar'][aria-valuenow='95']").length, 3);
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

for (const indicator of ["indeterminate progressbar", "aria-busy widget"]) test(`a recognized Jobright card's ${indicator} cannot block the next feed batch or confirmed end`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { listLeaveOnSelect: true, lazy: fixture.job(last), afterClose(document, id) {
    if (id !== fixture.A) return;
    const widget = document.createElement("div"); widget.textContent = "Updating company score";
    if (indicator === "indeterminate progressbar") widget.setAttribute("role", "progressbar");
    else widget.setAttribute("aria-busy", "true");
    document.getElementById(fixture.A).append(widget);
  } });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.batchArrivals.map(arrival => arrival.id), [last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  const end = h.document.createElement("div"); end.setAttribute("role", "status"); end.textContent = "No more jobs";
  h.document.querySelector("[class*='index_jobs-list__']").append(end);
  await h.advance(15_000);
  assert.equal(h.state, null); assert.equal(h.runEnds.length, 1); assert.match(h.runEnds[0].reason, /^Finished/u);
  assert.deepEqual(h.actions, []);
});

test("an unreadable Jobright skeleton card remains genuine feed-loading evidence until it clears", async (t) => {
  const last = "68c123456789abcdef012303";
  let skeleton;
  const h = setup(t, { listLeaveOnSelect: true, lazy: fixture.job(last), afterClose(document, id) {
    if (id !== fixture.A) return;
    skeleton = document.createElement("div"); skeleton.className = "job-card-flag-classname"; skeleton.id = "68c123456789abcdef012399";
    skeleton.innerHTML = '<div role="progressbar"></div>';
    document.querySelector("[class*='index_jobs-list__']").append(skeleton);
  } });
  await h.advance(60_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.batchArrivals, []);
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  skeleton.remove();
  await h.advance(120_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.batchArrivals.map(arrival => arrival.id), [last]);
  assert.deepEqual(h.actions, []);
});

for (const resultsLoader of ["busy", "indeterminate"]) test(`Jobright waits for a genuine ${resultsLoader} results loader before collecting the next jobs`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { listLeaveOnSelect: true, lazy: fixture.job(last), resultsLoader, loaderDelay: 8000 });
  await h.advance(180_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B, last]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B, last]);
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "an exhausted mounted list still requires explicit feed-end evidence");
});

test("Jobright keeps waiting for a genuine results loader until the user stops", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, lazy: fixture.job("68c123456789abcdef012303"), resultsLoader: "indeterminate", loaderDelay: Infinity });
  for (let elapsed = 0; elapsed < 60_000 && !h.document.querySelector("[role='progressbar']:not([aria-valuenow])"); elapsed += 1000) await h.advance(1000);
  assert.ok(h.document.querySelector("[role='progressbar']:not([aria-valuenow])"));
  await h.advance(5000);
  assert.ok(h.state, "a genuine loader must not be mistaken for the end of results");
  await h.advance(240_000);
  assert.deepEqual(h.captures.map((capture) => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.deepEqual(h.actions, []);
  assert.ok(h.state, "a slow loader is not proof that the feed is exhausted or broken");
  assert.equal(h.runEnds.length, 0);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(2000);
  assert.equal(h.state, null);
  assert.equal(h.runEnds.length, 1);
  assert.doesNotMatch(h.runEnds[0].reason, /^Finished/u);
});

for (const hidden of [false, true]) test(`Jobright collects a results batch whose loader settles after two minutes (${hidden ? "hidden" : "visible"})`, async (t) => {
  const last = "68c123456789abcdef012303";
  const h = setup(t, { jobs: [fixture.job()], hidden, listLeaveOnSelect: true,
    lazy: fixture.job(last), resultsLoader: "indeterminate", loaderDelay: 135_000 });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, last]);
  assert.equal(h.batchArrivals.length, 1);
  assert.ok(h.batchArrivals[0].at - h.bottomEntries[0].at >= 135_000);
  assert.ok(h.state);
  assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("a country change under Jobright's detail transition stops before saving the reviewed job", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true, changedCountryInDetail: true });
  await h.advance(80_000);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 0);
  assert.equal(h.state, null);
  assert.deepEqual(h.actions, []);
});

test("stopping while Jobright details cover the results prevents capture and further navigation", async (t) => {
  const h = setup(t, { listLeaveOnSelect: true });
  await h.advance(4500);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.document.querySelector("[class*='index_jobs-list-leave__']")?.style.opacity, "0");
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(80_000);
  assert.equal(h.captures.length, 0);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.deepEqual(h.detailCloses, []);
  assert.deepEqual(h.actions, []);
  assert.equal(h.state, null);
});
test("independent Jobright runs can collect in background on the same origin", async (t) => {
  const locks = collectionLocks();
  const first = setup(t, { jobs: [fixture.job()], hidden: true, locks, runId: "first-run" });
  const second = setup(t, { jobs: [fixture.job(fixture.B)], hidden: true, locks, runId: "second-run" });
  await first.advance(1000); await second.advance(1000);
  assert.deepEqual(locks.heldNames.sort(), ["job-tracker-collection:first-run", "job-tracker-collection:second-run"]);
  assert.ok(locks.requests.every((request) => request.ifAvailable === true));
  await first.advance(180_000); await second.advance(180_000);
  assert.deepEqual(first.captures.map((capture) => capture.job.jobId), [fixture.A]);
  assert.deepEqual(second.captures.map((capture) => capture.job.jobId), [fixture.B]);
  assert.ok(first.state); assert.ok(second.state);
  assert.equal(locks.acquired, 2); assert.equal(locks.released, 0);
  await first.request({ type: "KAI_TRACKER_RUN_STOP" }); await first.advance(2000);
  assert.equal(locks.held, true, "stopping the first collector leaves its peer running");
  await second.request({ type: "KAI_TRACKER_RUN_STOP" }); await second.advance(2000);
  assert.equal(locks.released, 2); assert.equal(locks.held, false);
});
test("a replacement Jobright document cannot collect or end an owned run and resumes after release", async (t) => {
  const locks = collectionLocks();
  const first = setup(t, { jobs: [fixture.job()], locks, runId: "same-run" }); await first.advance(1000);
  const replacement = setup(t, { jobs: [fixture.job(fixture.B)], locks, runId: "same-run" }); await replacement.advance(1000);
  assert.equal(replacement.captures.length, 0); assert.equal(replacement.selections.length, 0);
  assert.equal(replacement.messages.some((message) => message.type === "KAI_TRACKER_RUN_END"), false);
  assert.deepEqual(locks.heldNames, ["job-tracker-collection:same-run"]);
  await first.advance(180_000); assert.equal(locks.held, true);
  await first.request({ type: "KAI_TRACKER_RUN_STOP" }); await first.advance(2000);
  assert.equal(locks.held, false);
  const resumed = replacement.start(); await replacement.advance(0); await resumed; await replacement.advance(180_000);
  assert.deepEqual(replacement.captures.map((capture) => capture.job.jobId), [fixture.B]);
  assert.ok(replacement.state);
  await replacement.request({ type: "KAI_TRACKER_RUN_STOP" }); await replacement.advance(2000);
  assert.equal(locks.acquired, 2); assert.equal(locks.released, 2); assert.equal(locks.held, false);
});
test("changing committed filters stops before capture", async (t) => {
  const h = setup(t, { changedFilterAt: 3000 }); await h.advance(40_000);
  assert.equal(h.captures.length, 0); assert.equal(h.state, null);
});
test("unconfirmed stale details are reported and never saved", async (t) => {
  const h = setup(t, { stale: true, jobs: [fixture.job()] }); await h.advance(80_000);
  assert.equal(h.captures.length, 0);
  assert.equal(h.messages.some(value => value.type === "KAI_TRACKER_NOT_SAVED"), false);
  await h.advance(20_000);
  const report = h.messages.find((value) => value.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report.reasonCode, "DETAILS_NOT_CONFIRMED"); assert.equal(report.job.jobId, fixture.A);
  assert.match(report.reasonDetail, /details.*(?:not ready|changing|could not|unavailable)|detail view could not be closed/iu);
  assert.ok(report.reasonDetail.length <= 2000);
  assert.match(report.reasonDetail, /90-second/);
  assert.equal(report.job.detailAvailability, "unavailable");
  assert.deepEqual(h.selections, [fixture.A], "without a safe return control no second selection is attempted");
});
test("collector failure details preserve the actual cause and cap diagnostic text at 2000 characters", async (t) => {
  const reason = `The Jobright card could not be revealed: ${"x".repeat(2500)}`;
  const h = setup(t, { jobs: [fixture.job()], revealError: reason }); await h.advance(50_000);
  const report = h.messages.find((value) => value.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(report.reasonCode, "CARD_UNAVAILABLE"); assert.equal(report.reasonDetail, reason.slice(0, 2000));
  assert.equal(report.reasonDetail.length, 2000); assert.equal(h.captures.length, 0);
});
test("an unreadable Jobright description reports bounded selected-layout diagnostics and continues without capturing skills as duties", async (t) => {
  const h = setup(t, { hidden: true, detailsOnOpen(details, job) {
    if (job.id === fixture.A) details.querySelector('#overview-1').innerHTML = '<h2>Skills</h2><p>Java, React, SQL.</p><div class="ant-skeleton" aria-busy="true"></div>';
  } });
  await h.advance(300_000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.B]);
  const report = h.messages.find(value => value.type === 'KAI_TRACKER_NOT_SAVED' && value.job.jobId === fixture.A);
  assert.equal(report.reasonCode, 'DETAILS_NOT_CONFIRMED');
  assert.equal(report.job.detailAvailability, 'unavailable');
  assert.equal(report.job.description, undefined);
  const diagnostic = JSON.parse(report.job.descriptionDiagnostics);
  assert.equal(diagnostic.sourceJobId, fixture.A);
  assert.equal(diagnostic.selectedPanelCount, 1);
  assert.equal(diagnostic.descriptionLength, 0);
  assert.equal(diagnostic.counts.busy, 1);
  assert.equal(diagnostic.counts.skeletons, 1);
  assert.equal(diagnostic.viewport.documentHidden, true);
  assert.ok(diagnostic.headings.some(heading => heading.label === 'Skills'));
  assert.ok(report.job.descriptionDiagnostics.length <= 3900);
  assert.doesNotMatch(report.job.descriptionDiagnostics, /Java, React|Jane Doe|private@example/u);
});
for (const removeCardOnOpen of [false, true]) test(`the authorized Jobright qualification section hydrates after being revealed and receives a full review (card removed: ${removeCardOnOpen})`, async (t) => {
  let revealed = 0, hydratedAt = null;
  const captureTimes = [];
  const h = setup(t, { hidden: true, removeCardOnOpen, detailsOnOpen(details, job) {
    if (job.id !== fixture.A) return;
    const overview = details.querySelector('#overview-1'), ready = overview.innerHTML;
    overview.innerHTML = '<section id="skills-section" class="index_sectionContent__prVJT index_skills__8_eCj"><div class="index_main___BY9M"><h2>Qualification</h2></div></section>';
    const section = overview.querySelector('#skills-section');
    section.scrollIntoView = () => {
      if (revealed++) return;
      h.window.setTimeout(() => { overview.innerHTML = ready; hydratedAt = h.window.Date.now(); }, 10000);
    };
  } });
  const sendMessage = h.window.chrome.runtime.sendMessage;
  h.window.chrome.runtime.sendMessage = async value => {
    if (value.type === 'KAI_TRACKER_CAPTURE') captureTimes.push({ id: value.job.jobId, at: h.window.Date.now() });
    return sendMessage(value);
  };
  await h.advance(6000);
  assert.ok(revealed > 0, 'the actual selected empty Qualification section is revealed');
  assert.equal(h.captures.length, 0, 'a heading alone cannot authorize capture');
  await h.advance(180000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.ok(captureTimes.find(capture => capture.id === fixture.A).at >= hydratedAt + 5000, 'hydrated engineering duties receive a complete review');
  assert.equal(h.messages.some(value => value.type === 'KAI_TRACKER_NOT_SAVED'), false);
  assert.deepEqual(h.actions, []);
});
test("banned cards are reported without clicking any Jobright dismiss or like control", async (t) => {
  const h = setup(t, { blocked: new Set(["Company 1"]) }); await h.advance(100_000);
  assert.deepEqual(h.captures.map((value) => value.job.jobId), [fixture.B]);
  assert.deepEqual(h.actions, []);
  assert.equal(h.messages.find((value) => value.type === "KAI_TRACKER_NOT_SAVED").reasonCode, "BANNED_COMPANY");
});

test("a never-replying optional Jobright skip report does not block the next eligible job", async (t) => {
  const h = setup(t, { blocked: new Set(["Company 1"]), notSavedReplyDelay: Infinity });
  await h.advance(60_000);
  assert.deepEqual(h.captures.map(value => value.job.jobId), [fixture.B], "an optional report cannot indefinitely hold the collection loop");
  assert.deepEqual(h.selections, [fixture.B]);
  const reports = h.messages.filter(value => value.type === "KAI_TRACKER_NOT_SAVED");
  assert.equal(reports.length, 1, "the collector must not retry an uncertain optional report");
  assert.equal(reports[0].job.jobId, fixture.A); assert.equal(reports[0].reasonCode, "BANNED_COMPANY");
  assert.ok(h.captures.every(value => value.job.selectedRegion === "us" && value.job.selectedRegionSource === "search-control"));
  assert.ok(h.state); assert.equal(h.runEnds.length, 0);
  assert.deepEqual(h.actions, []);
});

test("Stop promptly finishes a Jobright run whose optional skip report never replies", async (t) => {
  const locks = collectionLocks();
  const h = setup(t, { blocked: new Set(["Company 1"]), notSavedReplyDelay: Infinity, locks });
  for (let elapsed = 0; elapsed < 20_000 && !h.messages.some(value => value.type === "KAI_TRACKER_NOT_SAVED"); elapsed += 100) await h.advance(100);
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_NOT_SAVED").length, 1);
  assert.deepEqual(h.captures, []); assert.deepEqual(h.selections, []);
  const stoppedAt = h.now;
  await h.request({ type: "KAI_TRACKER_RUN_STOP" });
  await h.advance(1000);
  assert.equal(h.state, null, "Stop must not wait for an optional report acknowledgement");
  assert.equal(h.runEnds.length, 1);
  assert.ok(h.runEnds[0].at - stoppedAt <= 1000);
  assert.doesNotMatch(h.runEnds[0].reason, /^Finished/u);
  assert.equal(locks.held, false, "the stopped run must release its collection lease promptly");
  h.resolveNotSavedReplies();
  await h.advance(120_000);
  assert.deepEqual(h.captures, []); assert.deepEqual(h.selections, []);
  assert.equal(h.runEnds.length, 1, "a late optional reply cannot restart or finish the run twice");
  assert.equal(h.messages.filter(value => value.type === "KAI_TRACKER_NOT_SAVED").length, 1);
  assert.deepEqual(h.actions, []);
});
test("manual capture requires trusted primary card selection and waits for exact settled details", async (t) => {
  const h = setup(t, { autoStart: false, jobs: [fixture.job()] }); const card = h.document.querySelector(".job-card-flag-classname");
  for (const target of [...card.querySelectorAll("button"), card.querySelector("[data-match]")]) h.click(target);
  await h.advance(3000); assert.equal(h.captures.length, 0);
  h.click(card.querySelector("h2")); card.querySelector("a").click();
  await h.advance(3000); assert.equal(h.captures.length, 1); assert.equal(h.captures[0].runId, undefined);
  assert.equal(h.captures[0].job.jobId, fixture.A);
});
test("a trusted manual Jobright selection waits for exact details after its card unmounts", async (t) => {
  const h = setup(t, { autoStart: false, jobs: [fixture.job()] });
  const card = h.document.querySelector(".job-card-flag-classname");
  h.click(card.querySelector("h2")); card.querySelector("a").click(); card.remove();
  await h.advance(200);
  assert.equal(h.captures.length, 0, "unmounting the card does not make unfinished details ready");
  await h.advance(3000);
  assert.equal(h.captures.length, 1);
  assert.equal(h.captures[0].runId, undefined);
  assert.equal(h.captures[0].job.jobId, fixture.A);
  assert.equal(h.captures[0].job.company, "Company 1");
  assert.equal(h.captures[0].job.title, "Software Engineer 1");
  assert.deepEqual(h.actions, []);
});

for (const failure of ["wrong metadata", "missing description"]) test(`a trusted manual selection with an unmounted card rejects ${failure}`, async (t) => {
  const h = setup(t, { autoStart: false, jobs: [fixture.job()], detailsOnOpen(details) {
    if (failure === "wrong metadata") for (const node of details.querySelectorAll("[data-time-filter-job]")) node.setAttribute("data-time-filter-job", fixture.B);
    else details.querySelector("#overview-1").remove();
  } });
  const card = h.document.querySelector(".job-card-flag-classname");
  h.click(card.querySelector("h2")); card.querySelector("a").click(); card.remove();
  await h.advance(16_000);
  assert.equal(h.captures.length, 0);
  assert.equal(h.messages.find(message => message.type === "KAI_TRACKER_NOT_SAVED")?.job.jobId, fixture.A);
  assert.deepEqual(h.actions, []);
});

test("manual popup scraping and search context use the same verified adapter", async (t) => {
  const h = setup(t, { autoStart: false, jobs: [fixture.job()] });
  assert.equal((await h.request({ type: "SCRAPE_LINKEDIN_JOB" })).ok, false);
  h.document.querySelector(".job-card-flag-classname a").click(); await h.advance(1000);
  assert.equal((await h.request({ type: "SCRAPE_LINKEDIN_JOB" })).data.jobId, fixture.A);
  const response = await h.request({ type: "KAI_TRACKER_SEARCH_CONTEXT" }); assert.equal(response.result.selectedRegion, "us"); assert.ok(response.result.filterKey);
});

for (const expected of ["same run", "unowned run"]) test(`a repeated Jobright Start for the ${expected} does not interrupt the current review`, async (t) => {
  const locks = collectionLocks();
  const h = setup(t, { listLeaveOnSelect: true, locks });
  await h.advance(5000);
  assert.deepEqual(h.selections, [fixture.A]);
  assert.equal(h.captures.length, 0, "the first job is still being reviewed");
  const repeated = h.request({ type: "KAI_TRACKER_RUN_START", state: expected === "same run" ? h.state : { id: "unowned-run" } });
  await h.advance(0);
  assert.equal((await repeated).ok, true);
  for (let elapsed = 0; h.state && elapsed < 180_000; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.equal(h.runEnds.length, 0); assert.ok(h.state);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" }); await h.advance(2000);
  assert.equal(h.runEnds.length, 1); assert.equal(h.state, null);
  assert.doesNotMatch(h.runEnds[0].reason, /^Finished/u);
  assert.equal(locks.acquired, 1);
  assert.equal(locks.released, 1);
});

test("a repeated Jobright Start while the results are preparing preserves the original run and lease", async (t) => {
  const locks = collectionLocks();
  const h = setup(t, { listLeaveOnSelect: true, initialListDelay: 8000, locks });
  await h.advance(1000);
  assert.deepEqual(h.selections, []);
  assert.equal(locks.acquired, 1);
  const repeated = h.request({ type: "KAI_TRACKER_RUN_START", state: h.state });
  await h.advance(0);
  assert.equal((await repeated).ok, true);
  for (let elapsed = 0; h.state && elapsed < 180_000; elapsed += 1000) await h.advance(1000);
  assert.deepEqual(h.captures.map(capture => capture.job.jobId), [fixture.A, fixture.B]);
  assert.deepEqual(h.selections, [fixture.A, fixture.B]);
  assert.equal(h.runEnds.length, 0); assert.ok(h.state);
  await h.request({ type: "KAI_TRACKER_RUN_STOP" }); await h.advance(2000);
  assert.equal(h.runEnds.length, 1); assert.equal(h.state, null);
  assert.doesNotMatch(h.runEnds[0].reason, /^Finished/u);
  assert.equal(locks.acquired, 1);
  assert.equal(locks.released, 1);
});

test("Jobright terminal messages retain the final reason, counts and background visibility without search data", async (t) => {
  for (const changedFilterAt of [0, 3000]) {
    const h = setup(t, { jobs: [fixture.job()], hidden: true, changedFilterAt });
    await h.advance(180_000);
    if (!changedFilterAt) {
      assert.ok(h.state);
      const marker = h.document.createElement("div"); marker.setAttribute("role", "status"); marker.textContent = "No more jobs";
      h.document.querySelector("main").append(marker);
      await h.advance(60_000);
    }
    assert.equal(h.runEnds.length, 1);
    const terminal = h.runEnds[0];
    assert.equal(terminal.hidden, true);
    assert.match(terminal.reason, changedFilterAt ? /search changed/ : /^Finished/);
    assert.ok(Number.isSafeInteger(terminal.visitedCount));
    assert.deepEqual(Object.keys(terminal.counts).sort(), ["researching", "saved", "skipped"]);
    for (const privateField of ["state", "searchKey", "filterKey", "client", "captureRef"]) assert.equal(terminal[privateField], undefined);
  }
});
