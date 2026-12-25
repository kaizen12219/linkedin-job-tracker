(function exposeProfileRouting(root) {
  "use strict";
  const VERSION = 2;
  const POLICY = "documented-relevance-overall-years-v1";
  const AUTOMATIC = "__automatic_profile__";
  const text = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
  const key = (value) => text(value).toLowerCase().replace(/[^a-z0-9]/gu, "");
  const GEO_REGIONS = Object.freeze({ "100876405": "colombia", "101165590": "uk", "103644278": "us" });
  const ALIASES = Object.freeze({
    jose: ["joseibero2page", "joseibero1page", "joseibero", "jose"], michal: ["michalstefanow2page", "michalstefanow1page", "michalstefanow", "michal"],
    kevin: ["kevinlee2page", "kevinlee1page", "kevinlee", "kevin"], jagjeet: ["jagjeetwani2page", "jagjeetwani1page", "jagjeetwani", "jagjeet"],
    miles: ["mileslacy2page", "mileslacy1page", "milesmlacy", "mileslacy", "miles"]
  });
  const NAMES = Object.freeze({ jose: "Jose Ibero", michal: "Michal Stefanow", kevin: "Kevin Lee", jagjeet: "Jagjeet Wani", miles: "Miles Lacy" });
  function region(value) {
    const normalized = key(text(value).normalize("NFD").replace(/[\u0300-\u036f]/gu, ""));
    if (["colombia"].includes(normalized)) return "colombia";
    if (["latam", "latinamerica", "latinamericaandthecaribbean", "americalatina", "latinoamerica"].includes(normalized)) return "latam";
    if (["uk", "gb", "unitedkingdom", "greatbritain", "reinounido"].includes(normalized)) return "uk";
    if (["us", "usa", "unitedstates", "unitedstatesofamerica", "estadosunidos"].includes(normalized)) return "us";
    return "";
  }
  function regionFromUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || !(url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) || !url.pathname.startsWith("/jobs")) return "";
      const ids = [...new Set(url.searchParams.getAll("geoId").flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean))];
      if (ids.length > 1) return "";
      if (ids.length === 1 && GEO_REGIONS[ids[0]]) return GEO_REGIONS[ids[0]];
      return region(url.searchParams.get("location"));
    } catch { return ""; }
  }
  function selectedSearchRegion(doc, sourceUrl) {
    try {
      const url = new URL(sourceUrl);
      if (url.protocol !== "https:" || !(url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) || !url.pathname.startsWith("/jobs")) return { region: "", source: "" };
      const ids = [...new Set(url.searchParams.getAll("geoId").flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean))];
      if (ids.length > 1) return { region: "", source: "url" };
      const fromUrl = regionFromUrl(sourceUrl);
      if (!/\/jobs\/(?:search|search-results)/u.test(url.pathname)) return { region: fromUrl, source: fromUrl ? "url" : "" };
      const countries = new Set();
      let locationControl = false;
      // The search header's country button is committed state. Exclude the
      // selected job, result cards and options in an open location menu.
      for (const node of doc.querySelectorAll?.("button, [role='button'], [role='combobox']") || []) {
        if (["INPUT", "TEXTAREA"].includes(node.tagName) || node.closest?.("[hidden], [aria-hidden='true'], [inert], [role='menu'], [role='listbox'], [role='dialog'], .jobs-details, .jobs-details__main-content, .job-view-layout, .jobs-search__job-details--container, [data-job-id], [componentkey='JobDetails_AboutTheJob'], [data-occludable-job-id], .job-card-container, [data-view-name='job-card'], [componentkey^='job-card-component-ref-']")) continue;
        const style = doc.defaultView?.getComputedStyle?.(node);
        if (style?.display === "none" || style?.visibility === "hidden") continue;
        const label = text(node.getAttribute?.("aria-label"));
        const content = text(node.textContent);
        const strip = (value) => value.replace(/^(?:(?:filter|search)\s+(?:by|in)\s+|(?:change|select)\s+)?(?:location|country)\s*[:,-]?\s*/iu, "").replace(/^search\s+in\s+/iu, "");
        const country = region(strip(content)) || region(strip(label));
        if (country) countries.add(country);
        if (country || (/^(?:(?:filter|search)\s+(?:by|in)\s+|(?:change|select)\s+)?(?:location|country)\b/iu.test(label) && (strip(label) || strip(content)))) locationControl = true;
      }
      if (locationControl) return { region: countries.size === 1 ? [...countries][0] : "", source: "search-control" };
      if (fromUrl) return { region: fromUrl, source: "url" };
      const input = doc.querySelector("#jobs-search-box-location-id, input[id*='jobs-search-box-location'], input.jobs-search-box__text-input[aria-label*='location' i], [data-test-search-bar-location-input]");
      return { region: region(input?.value), source: input ? "search-input" : "" };
    } catch { return { region: "", source: "" }; }
  }
  function selectedRegion(doc, sourceUrl) { return selectedSearchRegion(doc, sourceUrl).region; }
  function jobRegion(job) {
    try {
      if ([...new Set(new URL(job?.sourceUrl).searchParams.getAll("geoId").flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean))].length > 1) return "";
    } catch { /* Captured region also supports jobs without a search URL. */ }
    if (job?.selectedRegionSource === "search-control") return region(job?.selectedRegion);
    return regionFromUrl(job?.sourceUrl) || region(job?.selectedRegion);
  }
  function failure(code, message) { return Object.assign(new Error(message), { code }); }
  function resolveProfile(candidate, options = {}) {
    const profiles = [...new Set((options.profiles || []).filter((p) => typeof p === "string" && p.trim()))];
    // Prefer the current two-page id; older saved job IDs remain compatible.
    const canonical = profiles.filter((p) => key(p) === ALIASES[candidate][0]);
    if (canonical.length === 1) return canonical[0];
    const legacy = profiles.filter((p) => key(p) === ALIASES[candidate][1]);
    if (legacy.length === 1) return legacy[0];
    const matches = profiles.filter((p) => ALIASES[candidate].includes(key(p)) || ALIASES[candidate].includes(key(options.profileLabels?.[p])));
    if (matches.length !== 1) throw failure("PROFILE_ROUTING_UNAVAILABLE", `${NAMES[candidate]} ${matches.length ? "has more than one matching profile" : "is unavailable"} in Kai Flow. Check the profile settings before saving.`);
    return matches[0];
  }
  function snapshot(job, options, context) {
    const selected = jobRegion(job);
    if (!selected) return null;
    if (selected === "us") return { ...validateContext(context), region: selected };
    const candidates = [selected === "uk" ? "michal" : "jose"];
    const profiles = Object.fromEntries(candidates.map((candidate) => [candidate, resolveProfile(candidate, options)]));
    return { version: VERSION, region: selected, profiles };
  }
  const SENIOR_TITLE = /\b(?:senior|sr\.?|staff|principal|architect)\b/iu;
  const DATA_TITLE = /\b(?:(?:data|analytics)\s+(?:(?:platform|integration|pipeline|warehouse|warehousing)\s+)?engineer(?:ing)?|data\s*\/\s*(?:power\s*bi|bi)\s+engineer(?:ing)?|(?:etl|elt)\s+(?:developer|engineer)|dw\s+engineer)\b/iu;
  const ENGINEERING_CATEGORIES = Object.freeze(["software-development", "web-development", "mobile-development",
    "infrastructure-engineering", "data-engineering", "data-ai-engineering", "test-automation"]);
  const YEAR_WORDS = Object.freeze({ zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
    null: 0, ein: 1, eins: 1, eine: 1, einen: 1, einem: 1, einer: 1, eines: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, fünfzehn: 15, zwanzig: 20 });
  function isSourcingTarget(description, start, end) {
    const clauses = /[.!?;]\s+|[\r\n]+/u;
    const before = description.slice(0, start).split(clauses).at(-1);
    const [after, clarification = ""] = description.slice(end).split(clauses, 2);
    if (/\btarget(?:ing)?\s*:?\s*(?:(?:is|of|at|about|around|roughly|approximately)\s+)*$/iu.test(before)) return true;
    if (/(?:^|[,(])\s*(?:an?\s+)?(?:recommended\s+)?sourcing\s+target(?:\s+only)?\s*(?=$|[,)])/iu.test(after)) return true;
    return /^(?:(?:this|that|it)\s+is\s+(?:an?\s+)?(?:recommended\s+)?sourcing\s+target\b|(?:this\s+is\s+)?not\s+(?:an?\s+)?(?:(?:client|employer)[- ]stated\s+)?(?:minimum|requirement)\b)/iu.test(clarification.trim());
  }
  function quotedYears(evidence, include = () => true) {
    const number = String.raw`(?:\d+(?:\.\d+)?|${Object.keys(YEAR_WORDS).join("|")})`;
    const parenthetical = String.raw`(?:\s*\(\s*\d+\s*\))?`;
    const pattern = new RegExp(String.raw`\b(${number})${parenthetical}(?:\s*[-–—�]\s*${number}${parenthetical}|\s+(?:to|bis(?:\s+zu)?|und)\s+${number}${parenthetical})?(?:\s*\+|\s+(?:plus|or\s+more|oder\s+mehr))?\s*(?:years?|yrs?|jahr(?:e[ns]?)?)\b`, "giu");
    return [...text(evidence).matchAll(pattern)].filter(include).map((match) => YEAR_WORDS[match[1].toLowerCase()] ?? Number(match[1]));
  }
  function verifiedExperience(job, value) {
    if (!value || !Object.prototype.hasOwnProperty.call(value, "minimumYears")) return false;
    const years = value.minimumYears;
    const evidence = text(value.evidence).toLowerCase();
    const description = text(job?.description).toLowerCase();
    let offset = description.indexOf(evidence);
    if (evidence.length < 24 || evidence.length > 2000 || offset < 0) return false;
    if (years === null) return ["senior", "ordinary"].includes(value.scope);
    if (typeof years !== "number" || !Number.isFinite(years) || years < 0 || years > 50) return false;
    while (offset >= 0) {
      // Check the captured context even if the quote omits a qualifier.
      if (quotedYears(evidence, match => !isSourcingTarget(description, offset + match.index,
        offset + match.index + match[0].length)).includes(years)) return true;
      offset = description.indexOf(evidence, offset + evidence.length);
    }
    return false;
  }
  // Version 1 belongs only to captures already admitted with the former policy.
  // Never reinterpret an in-flight capture's frozen identity or routing snapshot.
  function chooseLegacy(job, routing, experience, role) {
    if (!routing || routing.version !== 1) return null;
    let candidate;
    let reason;
    if (routing.region === "us") {
      if (!verifiedExperience(job, experience)) throw failure("PROFILE_ROUTING_UNCONFIRMED", "US experience requirements could not be confirmed. This job has not been saved.");
      // Earlier workers use a combined data/AI category. A clear data title can
      // specialize an already verified engineering role, never approve a job.
      const dataEngineering = role?.category === "data-engineering" ||
        ENGINEERING_CATEGORIES.includes(role?.category) && DATA_TITLE.test(text(job.title).replace(/[-_]/gu, " "));
      if (dataEngineering) {
        const evidence = text(role.evidence);
        if (role.eligible !== true || evidence.length < 24 || evidence.length > 2000 ||
            !text(job?.description ?? job?.jobDescription).toLowerCase().includes(evidence.toLowerCase()))
          throw failure("PROFILE_ROUTING_UNCONFIRMED", "Data engineering work could not be confirmed from this job's description. This job has not been saved.");
        candidate = "miles";
        reason = "Verified data engineering role; selected Miles Lacy.";
      } else if (SENIOR_TITLE.test(text(job.title))) {
        candidate = "kevin";
        reason = `Senior-level job title: ${text(job.title)}.`;
      } else if (experience.minimumYears === null) {
        candidate = "kevin";
        reason = "No explicit required engineering experience years; selected Kevin Lee.";
      } else {
        candidate = experience.minimumYears >= 5 ? "kevin" : "jagjeet";
        reason = `Required engineering experience: ${experience.minimumYears}+ years.`;
      }
    } else {
      candidate = routing.region === "uk" ? "michal" : ["colombia", "latam"].includes(routing.region) ? "jose" : null;
      reason = `Selected region: ${routing.region}.`;
    }
    if (!candidate || !routing.profiles?.[candidate]) throw failure("PROFILE_ROUTING_UNAVAILABLE", candidate === "miles"
      ? routing.profileErrors?.miles || "Miles Lacy is unavailable in this capture's registered profiles. This job has not been saved."
      : "The automatic profile is unavailable. This job has not been saved.");
    return { profile: routing.profiles[candidate], candidate, label: NAMES[candidate], reason };
  }
  function validateContext(value) {
    const invalid = () => failure("PROFILE_CONTEXT_UNAVAILABLE", "The enabled registered profile facts could not be verified. Refresh ApplicantAlly’s profiles and retry this capture.");
    if (!value || value.version !== VERSION || value.policy !== POLICY || !/^\d{4}-\d{2}-\d{2}$/u.test(value.asOf || "") ||
        !Number.isFinite(Date.parse(value.asOf + "T00:00:00Z")) || new Date(value.asOf + "T00:00:00Z").toISOString().slice(0, 10) !== value.asOf ||
        Date.parse(value.asOf + "T00:00:00Z") > Date.now() + 86400000 || !Array.isArray(value.candidates) || value.candidates.length > 50) throw invalid();
    const bounded = (v, max, required = false) => {
      if (typeof v !== "string" || v.length > max || required && !text(v)) throw invalid();
      return v;
    };
    const candidates = value.candidates.map(candidate => {
      const profileId = bounded(candidate?.profileId, 200, true), label = bounded(candidate?.label, 200, true);
      if (!/^[a-f0-9]{64}$/u.test(candidate?.revision || "") || !Array.isArray(candidate.facts) || !candidate.facts.length || candidate.facts.length > 200) throw invalid();
      const facts = candidate.facts.map(fact => {
        const id = bounded(fact?.id, 100, true), type = fact?.type;
        const fields = { employment: ["company", "title", "dateRange", "description"], education: ["degree", "institution"], skill: ["name"], certification: ["name", "issuer"] }[type];
        if (!fields) throw invalid();
        return { id, type, ...Object.fromEntries(fields.filter(k => fact[k] !== undefined).map(k => [k, bounded(fact[k], k === "description" ? 4000 : 2000)])) };
      });
      if (new Set(facts.map(f => f.id)).size !== facts.length) throw invalid();
      return { profileId, label, revision: candidate.revision, facts };
    });
    if (new Set(candidates.map(c => c.profileId)).size !== candidates.length) throw invalid();
    if (value.unavailable !== undefined && !Array.isArray(value.unavailable)) throw invalid();
    const unavailable = (value.unavailable || []).map(p => ({ profileId: bounded(p?.profileId, 200, true), label: bounded(p?.label, 200, true), reason: bounded(p?.reason, 1000, true) }));
    if (unavailable.length > 50 || new Set(unavailable.map(c => c.profileId)).size !== unavailable.length || unavailable.some(p => candidates.some(c => c.profileId === p.profileId))) throw invalid();
    const result = { version: VERSION, policy: POLICY, asOf: value.asOf, candidates, unavailable };
    let bytes = 0;
    for (const character of JSON.stringify(result)) {
      const code = character.codePointAt(0); bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    }
    if (bytes > 512000) throw invalid();
    return result;
  }
  // Only unmistakable broad year clauses provide a defensive floor here.
  // AI still reads the entire description to distinguish overall and specialty years.
  function obviousOverallMinimum(job) {
    const number = String.raw`(?:\d+(?:\.\d+)?|${Object.keys(YEAR_WORDS).join("|")})`;
    const parenthetical = String.raw`(?:\s*\(\s*\d+\s*\))?`;
    const suffix = String.raw`${parenthetical}(?:\s*[-–—]\s*${number}${parenthetical}|\s+to\s+${number}${parenthetical})?(?:\s*\+|\s+(?:plus|or\s+more))?`;
    const broad = String.raw`(?:(?:overall|total)\s+(?:(?:software|development|engineering|technical|IT|professional)\s+){0,3}experience|(?:related|relevant)\s+(?:(?:technical|engineering|software|professional)\s+)?experience|(?:professional\s+)?(?:software\s+(?:engineering|development)|technical|engineering|IT)\s+experience|experience\s+(?:in|as)\s+(?:(?:a|an)\s+)?(?:software\s+(?:engineering|development)|a\s+related\s+technical\s+field))`;
    const pattern = new RegExp(String.raw`\b(${number})${suffix}\s*(?:years?|yrs?)\s+(?:of\s+)?${broad}\b`, "giu");
    let preferredSection = false, minimum = null;
    const lines = String(job?.description || "").split(/\r?\n/u);
    for (let index = 0; index < lines.length; index++) {
      const line = text(lines[index]);
      const heading = line.replace(/^[#*•\s-]+|[*#\s:]+$/gu, "");
      if (heading.length < 120 && !quotedYears(heading).length && /^(?:preferred|desired|nice[- ]to[- ]have|bonus)\b/iu.test(heading)) preferredSection = true;
      else if (/^(?:(?:required|minimum|basic)\s+)?(?:qualifications|requirements|skills|experience)$/iu.test(heading)) preferredSection = false;
      if (preferredSection || /\b(?:preferred|desired|nice[- ]to[- ]have|bonus)\b/iu.test(line)) continue;
      const nearby = lines.slice(index, index + 3).join(" ");
      if (/\b(?:degree|education)\b.{0,180}\b(?:in lieu|instead of|or equivalent|or\s+\d)|\bin lieu\b.{0,100}\b(?:degree|education)\b/iu.test(nearby)) continue;
      const context = [line, text(lines[index + 1])].join("\n");
      for (const match of line.matchAll(pattern)) {
        if (isSourcingTarget(context, match.index, match.index + match[0].length)) continue;
        const n = YEAR_WORDS[match[1].toLowerCase()] ?? Number(match[1]);
        if (Number.isFinite(n) && n >= 0 && n <= 50) minimum = Math.max(minimum ?? 0, n);
      }
    }
    return minimum;
  }
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  function dateBounds(value, asOf) {
    const v = text(value).toLowerCase();
    if (/^(?:present|current|now|ongoing)$/u.test(v)) return [asOf, asOf];
    const exact = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(v);
    if (exact) {
      const n = Date.parse(v + "T00:00:00Z");
      return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === v ? [n, n] : null;
    }
    const month = /^([a-z]+)\.?\s+(\d{4})$/u.exec(v), numeric = /^(\d{4})-(\d{1,2})$/u.exec(v), year = /^(\d{4})$/u.exec(v);
    const y = Number(month?.[2] || numeric?.[1] || year?.[1]);
    const m = month ? MONTHS.findIndex(name => name === month[1] || name.slice(0, 3) === month[1]) : numeric ? Number(numeric[2]) - 1 : 0;
    if (!y || y < 1950 || y > 2100 || m < 0 || m > 11 || !month && !numeric && !year) return null;
    return [Date.UTC(y, m, 1), year ? Date.UTC(y, 11, 31) : Date.UTC(y, m + 1, 0)];
  }
  function documentedYears(candidate, asOf, { excludeInternships = false } = {}) {
    const now = Date.parse(asOf + "T00:00:00Z"), lower = [], upper = [], factIds = [], unverifiedFactIds = [];
    for (const fact of candidate.facts) {
      if (fact.type !== "employment" || !/\b(?:engineer(?:ing)?|developer|programmer|devops|sre|machine learning|data scien(?:ce|tist))\b/iu.test(fact.title || "") ||
          excludeInternships && /\bintern(?:ship)?\b/iu.test(fact.title || "")) continue;
      const dates = text(fact.dateRange).split(/\s+-\s+|\s*[–—]\s*|\s+to\s+/iu);
      const start = dates.length === 2 && dateBounds(dates[0], now), end = dates.length === 2 && dateBounds(dates[1], now);
      if (!start || !end || start[0] > end[1] || start[0] > now) { unverifiedFactIds.push(fact.id); continue; }
      lower.push([start[1], Math.min(end[0], now)]); upper.push([start[0], Math.min(end[1], now)]); factIds.push(fact.id);
    }
    const total = intervals => {
      let sum = 0, last = null;
      for (const [a, b] of intervals.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
        if (last && a <= last[1]) last[1] = Math.max(last[1], b);
        else { if (last) sum += last[1] - last[0]; last = [a, b]; }
      }
      if (last) sum += last[1] - last[0];
      return sum / (86400000 * 365.2425);
    };
    return { lower: total(lower), upper: total(upper), factIds, unverifiedFactIds, includesTechnicalInternships: !excludeInternships };
  }
  function choose(job, routing, experience, role, selection) {
    if (routing?.version === 1) return chooseLegacy(job, routing, experience, role);
    if (!routing || routing.version !== VERSION) throw failure("PROFILE_ROUTING_UNCONFIRMED", "This capture’s profile criteria are unsupported. Retry with the updated tracker.");
    if (routing.region !== "us") {
      const candidate = routing.region === "uk" ? "michal" : ["colombia", "latam"].includes(routing.region) ? "jose" : null;
      if (!candidate || !routing.profiles?.[candidate]) throw failure("PROFILE_ROUTING_UNAVAILABLE", "The automatic profile is unavailable. This job has not been saved.");
      return { profile: routing.profiles[candidate], candidate, label: NAMES[candidate], reason: `Selected region: ${routing.region}.` };
    }
    const context = validateContext(routing);
    if (!verifiedExperience(job, experience)) throw failure("PROFILE_ROUTING_UNCONFIRMED", "The job’s overall required years could not be confirmed from its description.");
    const explicitFloor = obviousOverallMinimum(job);
    if (explicitFloor !== null && (experience.minimumYears === null || experience.minimumYears < explicitFloor)) throw failure("PROFILE_ROUTING_UNCONFIRMED", `The description states at least ${explicitFloor} overall years. Research must not omit or lower that requirement.`);
    if (!selection || typeof selection.reason !== "string" || !text(selection.reason) || selection.reason.length > 1000 ||
        !Array.isArray(selection.evidenceFactIds) || selection.evidenceFactIds.length > 50) throw failure("PROFILE_ROUTING_UNCONFIRMED", "Research did not return a documented profile selection. Update or restart the research helper, then retry this capture.");
    const excludeInternships = /\b(?:excluding|exclude|non[- ]?)\s*internships?\b|\bfull[- ]time\s+(?:[\w-]+\s+){0,6}experience\b/iu.test(experience.evidence);
    const assessments = context.candidates.map(candidate => ({ candidate, years: documentedYears(candidate, context.asOf, { excludeInternships }) }));
    const passers = assessments.filter(a => experience.minimumYears === null || a.years.lower >= experience.minimumYears);
    if (selection.profileId === null) {
      if (selection.profileRevision !== null || selection.evidenceFactIds.length || passers.length) throw failure("PROFILE_ROUTING_UNCONFIRMED", "A documented profile can pass the overall-years requirement. Select the most relevant passing profile and cite its facts.");
      return { profile: "", label: "Unresolved", unresolved: true, reason: text(selection.reason), policy: POLICY, overallMinimumYears: experience.minimumYears };
    }
    const assessment = assessments.find(a => a.candidate.profileId === selection.profileId);
    if (!assessment || selection.profileRevision !== assessment.candidate.revision) throw failure("PROFILE_ROUTING_UNCONFIRMED", "The selected profile is not an enabled registered profile at the captured revision.");
    if (!selection.evidenceFactIds.length || new Set(selection.evidenceFactIds).size !== selection.evidenceFactIds.length ||
        !selection.evidenceFactIds.every(id => assessment.candidate.facts.some(f => f.id === id))) throw failure("PROFILE_ROUTING_UNCONFIRMED", "The selected profile’s documented evidence could not be verified.");
    if (!passers.includes(assessment)) throw failure("PROFILE_ROUTING_UNCONFIRMED", `The selected profile has ${assessment.years.lower.toFixed(2)} documented years; the job requires ${experience.minimumYears}. Leave unresolved if no enabled profile passes.`);
    return { profile: assessment.candidate.profileId, label: assessment.candidate.label, reason: text(selection.reason), profileRevision: assessment.candidate.revision,
      evidenceFactIds: [...selection.evidenceFactIds], documentedYears: assessment.years, overallMinimumYears: experience.minimumYears, policy: POLICY };
  }
  const api = Object.freeze({ VERSION, POLICY, AUTOMATIC, region, regionFromUrl, selectedSearchRegion, selectedRegion, jobRegion, snapshot, choose, verifiedExperience, validateContext, documentedYears, obviousOverallMinimum });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.JobProfileRouting = api;
})(typeof globalThis === "undefined" ? this : globalThis);
