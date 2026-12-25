const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const Routing = require("../src/profile-routing.js");
const options = { profiles: ["kevin", "jagjeet", "jose-ibero-1page", "michal-stefanow-1page"] };
const duties = "Design and implement reliable software features within the existing architecture.";
const job = { title: "Software Engineer", description: duties, selectedRegion: "us" };
const dataDuties = "Build and maintain production data ingestion pipelines, warehouse models and automated data quality checks.";
const dataRole = { eligible: true, category: "data-engineering", evidence: dataDuties };
const AS_OF = "2026-11-09";
const candidates = [
  { profileId: "kevin", label: "Kevin Lee", revision: "a".repeat(64), facts: [{ id: "work:0", type: "employment", company: "Software Company", title: "Software Engineer", dateRange: "January 2010 - Present" }] },
  { profileId: "jagjeet", label: "Jagjeet Wani", revision: "b".repeat(64), facts: [
    { id: "work:0", type: "employment", company: "Software Company", title: "Software Engineer", dateRange: "July 2022 - Present" },
    { id: "work:1", type: "employment", company: "Research Company", title: "Machine Learning Intern", dateRange: "January 2020 - December 2020" },
    { id: "work:2", type: "employment", company: "Software Company", title: "Software Engineer Intern", dateRange: "June 2021 - August 2021" }
  ] },
  { profileId: "miles-m-lacy", label: "Miles Lacy", revision: "c".repeat(64), facts: [{ id: "work:0", type: "employment", company: "Data Company", title: "Senior Data Engineer", dateRange: "January 2008 - Present" }] },
  { profileId: "registered-platform-person-v4", label: "New Platform Engineer", revision: "d".repeat(64), facts: [{ id: "work:0", type: "employment", company: "Platform Company", title: "Platform Engineer", dateRange: "January 2012 - Present" }] }
];
const context = (profiles = candidates) => ({ version: 2, policy: "documented-relevance-overall-years-v1", asOf: AS_OF, candidates: structuredClone(profiles), unavailable: [] });
const selection = (profileId, reason = "Closest documented engineering work to the job.") => ({ profileId,
  profileRevision: candidates.find(candidate => candidate.profileId === profileId)?.revision ?? null,
  reason, evidenceFactIds: profileId ? ["work:0"] : [] });
const pick = (target, experience, profileId, facts = context(), extra = {}) => Routing.choose(target, Routing.snapshot(target, options, facts), experience,
  undefined, { ...selection(profileId), ...extra });
// These snapshots represent requests already admitted before version2. They
// deliberately do not call today's snapshot() or reinterpret enabled profiles.
const legacyUS = (_target, frozenOptions = options) => ({ version: 1, region: "us", profiles: {
  kevin: "kevin", jagjeet: "jagjeet", ...(frozenOptions.profiles.includes("miles-m-lacy") ? { miles: "miles-m-lacy" } : {})
} });

test("the committed country filter wins over job location or an edited search input", () => {
  for (const [id, region] of [["100876405", "colombia"], ["101165590", "uk"], ["103644278", "us"]]) {
    const url = `https://www.linkedin.com/jobs/search/?geoId=${id}&location=Other`;
    assert.equal(Routing.selectedRegion({ querySelector() { return { value: "LATAM" }; } }, url), region);
  }
  assert.equal(Routing.regionFromUrl("https://www.linkedin.com/jobs/search/?location=Latin%20America"), "latam");
  assert.equal(Routing.selectedRegion({ querySelector() { return { value: "Latin America" }; } }, "https://www.linkedin.com/jobs/search-results/?geoId=999"), "latam");
  assert.equal(Routing.selectedRegion({ querySelector() { return { value: "Colombia" }; } }, "https://www.linkedin.com/jobs/search/?geoId=100876405,103644278"), "");
  assert.equal(Routing.snapshot({ ...job, sourceUrl: "https://www.linkedin.com/jobs/search/?geoId=100876405,103644278" }, options), null);
  assert.equal(Routing.selectedRegion({ querySelector() { return { value: "United States" }; } }, "https://www.linkedin.com/jobs/view/123"), "");
  assert.equal(Routing.regionFromUrl("https://other.example/jobs/search/?geoId=103644278"), "");
});

test("regional routing resolves Kai values while US captures use documented candidates without name aliases", () => {
  for (const [region, profile] of [["colombia", "jose-ibero-1page"], ["latam", "jose-ibero-1page"], ["uk", "michal-stefanow-1page"]]) {
    const target = { ...job, selectedRegion: region };
    assert.equal(Routing.choose(target, Routing.snapshot(target, options)).profile, profile);
  }
  const custom = context([candidates[3]]), labels = { profiles: [candidates[3].profileId], profileLabels: { [candidates[3].profileId]: "Different display label" } };
  const routing = Routing.snapshot(job, labels, custom);
  assert.equal(routing.version, 2); assert.equal(routing.candidates.length, 1);
  assert.equal(routing.candidates[0].profileId, "registered-platform-person-v4");
  assert.equal(routing.profiles, undefined, "US context has no fixed candidate-name mapping");
  assert.throws(() => Routing.snapshot(job, labels), /profile facts could not be verified/);
  assert.equal(Routing.snapshot({ ...job, selectedRegion: "Canada" }, options), null);
});

test("legacy queued: ordinary titles use required experience lower bounds and the exact five-year boundary", () => {
  const cases = [[0, "0 to 5", "jagjeet"], [3, "3–5", "jagjeet"], [4, "4–7", "jagjeet"], [5, "5+", "kevin"], [6, "six or more", "kevin"]];
  for (const [minimumYears, wording, profile] of cases) {
    const evidence = `Requires ${wording} years of professional software engineering experience.`;
    const target = { ...job, description: `${duties} ${evidence}` };
    for (const scope of ["ordinary", "senior"]) {
      const selected = Routing.choose(target, legacyUS(target, options), { minimumYears, evidence, scope });
      assert.equal(selected.profile, profile);
      assert.equal(selected.reason, `Required engineering experience: ${minimumYears}+ years.`);
      assert.equal(Object.hasOwn(selected, "trashed"), false);
    }
  }
});

test("legacy queued: Senior, Sr and Architect titles select Kevin even with an explicit minimum below five", () => {
  for (const title of ["Senior Software Engineer", "SR Software Engineer", "Sr. Data Engineer", "Power Platform Architect"]) {
    for (const [minimumYears, wording] of [[0, "0"], [3, "3–5"], [4, "4–7"]]) {
      const evidence = `Requires ${wording} years of professional software engineering experience.`;
      const target = { ...job, title, description: `${duties} ${evidence}` };
      for (const scope of ["ordinary", "senior"]) {
        const selected = Routing.choose(target, legacyUS(target, options), { minimumYears, evidence, scope });
        assert.equal(selected.profile, "kevin", `${title}; ${wording}; ${scope}`);
        assert.equal(selected.reason, `Senior-level job title: ${title}.`);
      }
    }
  }
});

test("legacy queued: Kentro's written three-to-five-year requirement verifies its lower bound and routes to Jagjeet", () => {
  const evidence = "Three to five years of relevant experience in data engineering, software engineering, cloud engineering, analytics engineering, or a closely related discipline";
  const target = { ...job, title: "Mid-Level Data Engineer, Cloud Data Platforms", description: `${duties} ${evidence}.` };
  const routing = legacyUS(target, options);
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 3, evidence }), true);
  assert.equal(Routing.choose(target, routing, { minimumYears: 3, evidence, scope: "ordinary" }).profile, "jagjeet");
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 5, evidence }), false);
  assert.throws(() => Routing.choose(target, routing, { minimumYears: 5, evidence, scope: "senior" }), /could not be confirmed/);
});

test("legacy queued: adorsys's German two-to-three-year evidence verifies two but its Senior title selects Kevin", () => {
  const evidence = "Mindestens 2-3 Jahre fundierter Praxiserfahrung";
  const target = { ...job, title: "Senior AI Engineer (m/w/d)", description: `${duties} ${evidence}` };
  const routing = legacyUS(target, options);
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 2, evidence }), true);
  assert.equal(Routing.choose(target, routing, { minimumYears: 2, evidence, scope: "senior" }).profile, "kevin");
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 3, evidence }), false);
  assert.throws(() => Routing.choose(target, routing, { minimumYears: 3, evidence, scope: "senior" }), /could not be confirmed/);
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 2, evidence: evidence.replace("2-3", "2-4") }), false,
    "German evidence must still be copied from the captured description");
});

test("legacy queued: German year units and ranges retain the quoted lower bound and five-year boundary", () => {
  const cases = [
    ["Mindestens 1 Jahr fundierter Praxiserfahrung in der Softwareentwicklung.", 1, null],
    ["Mit einem Jahr fundierter Praxiserfahrung in der Softwareentwicklung.", 1, null],
    ["Mit zwei Jahren fundierter Praxiserfahrung in der Softwareentwicklung.", 2, null],
    ["Nach Ablauf eines Jahres praktischer Erfahrung in der Softwareentwicklung.", 1, null],
    ["Mindestens 2 bis 3 Jahre fundierter Praxiserfahrung in der Softwareentwicklung.", 2, 3],
    ["Zwischen zwei und fünf Jahren fundierter Praxiserfahrung in der Softwareentwicklung.", 2, 5],
    ["Zwei (2) bis zu fünf (5) Jahre fundierter Praxiserfahrung in der Softwareentwicklung.", 2, 5],
    ["FÜNF BIS ZEHN JAHRE fundierter Praxiserfahrung in der Softwareentwicklung.", 5, 10],
    ["Fünf oder mehr Jahre fundierter Praxiserfahrung in der Softwareentwicklung.", 5, null]
  ];
  for (const [evidence, minimumYears, upperBound] of cases) {
    const target = { ...job, description: evidence };
    assert.equal(Routing.verifiedExperience(target, { minimumYears, evidence }), true, evidence);
    assert.equal(Routing.choose(target, legacyUS(target, options), { minimumYears, scope: "senior", evidence }).profile,
      minimumYears >= 5 ? "kevin" : "jagjeet", evidence);
    if (upperBound !== null) assert.equal(Routing.verifiedExperience(target, { minimumYears: upperBound, evidence }), false, evidence);
  }
  const evidence = "Es werden 3 Jahresgehälter im Rahmen dieser Softwareentwicklungsstelle gezahlt.";
  assert.equal(Routing.verifiedExperience({ ...job, description: evidence }, { minimumYears: 3, evidence }), false,
    "a German compound beginning with Jahres is not a year unit");
});

test("legacy queued: written and mixed experience ranges consume both endpoints while retaining only the lower bound", () => {
  const ranges = ["three to five", "THREE TO FIVE", "3 to five", "three to 5", "three-five", "3–five", "three—5", "Three (3) to five (5)"];
  for (const range of ranges) {
    const evidence = `Requires ${range} years of professional software engineering experience.`;
    const target = { ...job, description: `${duties} ${evidence}` };
    assert.equal(Routing.verifiedExperience(target, { minimumYears: 3, evidence }), true, range);
    assert.equal(Routing.choose(target, legacyUS(target, options), { minimumYears: 3, evidence, scope: "senior" }).profile, "jagjeet", range);
    assert.equal(Routing.verifiedExperience(target, { minimumYears: 5, evidence }), false, range);
  }
  const evidence = "Requires five to ten years of professional software engineering experience.";
  const target = { ...job, description: evidence };
  assert.equal(Routing.choose(target, legacyUS(target, options), { minimumYears: 5, evidence }).profile, "kevin");
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 10, evidence }), false);
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 5, evidence: "Requires five to eight years of professional software engineering experience." }), false,
    "recognizing written ranges must not weaken the exact evidence requirement");
});

test("the visible search-country dropdown wins over stale URL state and never reads a job's location", (t) => {
  const dom = new JSDOM(`<header><button>Jobs</button><button>United Kingdom</button><input id="jobs-search-box-location-id" value="United States"></header>
    <main><li data-occludable-job-id="123"><button>Colombia</button></li><div class="jobs-details"><button>United States</button></div></main>
    <div role="listbox"><button>LATAM</button></div><button hidden>United States</button>`);
  t.after(() => dom.window.close());
  const sourceUrl = "https://www.linkedin.com/jobs/search/?geoId=103644278";
  const selected = Routing.selectedSearchRegion(dom.window.document, sourceUrl);
  assert.deepEqual(selected, { region: "uk", source: "search-control" });
  const target = { ...job, sourceUrl, selectedRegion: selected.region, selectedRegionSource: selected.source };
  assert.equal(Routing.choose(target, Routing.snapshot(target, options)).profile, "michal-stefanow-1page");
  dom.window.document.querySelector("header button:nth-child(2)").textContent = "LATAM";
  assert.equal(Routing.selectedRegion(dom.window.document, sourceUrl), "latam");
  dom.window.document.querySelector("header button:nth-child(2)").textContent = "Colombia";
  assert.equal(Routing.selectedRegion(dom.window.document, sourceUrl), "colombia");
  dom.window.document.querySelector("header button:nth-child(2)").setAttribute("aria-label", "Location: Canada");
  dom.window.document.querySelector("header button:nth-child(2)").textContent = "Canada";
  const other = Routing.selectedSearchRegion(dom.window.document, sourceUrl);
  assert.deepEqual(other, { region: "", source: "search-control" });
  assert.equal(Routing.snapshot({ ...target, selectedRegion: other.region }, options), null);
});

test("legacy queued: absent required years selects Kevin even for ordinary scope and a non-senior title", () => {
  for (const title of ["Software Engineer", "Forward-Deployed Engineer", "Software Engineer - Lead Generation"]) {
    for (const scope of ["ordinary", "senior"]) {
      const target = { ...job, title };
      const selected = Routing.choose(target, legacyUS(target, options), { minimumYears: null, scope, evidence: duties });
      assert.equal(selected.profile, "kevin", `${title}; ${scope}`);
      assert.equal(selected.reason, "No explicit required engineering experience years; selected Kevin Lee.");
    }
  }
});

test("legacy queued: Senior titles retain the title reason when required years are absent", () => {
  for (const title of ["Senior Software Engineer", "Sr. Data Engineer", "Solutions Architect"]) {
    const target = { ...job, title };
    const selected = Routing.choose(target, legacyUS(target, options), { minimumYears: null, scope: "ordinary", evidence: duties });
    assert.equal(selected.profile, "kevin");
    assert.equal(selected.reason, `Senior-level job title: ${title}.`);
  }
});

test("legacy queued: missing or fabricated analysis cannot choose a US profile", () => {
  const target = { ...job, description: `${duties} Requires 3–5 years of software engineering experience.` };
  const routing = legacyUS(target, options);
  for (const analysis of [undefined, { minimumYears: 3, evidence: "Invented requirement", scope: "ordinary" },
    { minimumYears: 5, evidence: "Requires 3–5 years of software engineering experience.", scope: "senior" },
    { minimumYears: null, evidence: duties, scope: "unknown" }]) {
    assert.throws(() => Routing.choose(target, routing, analysis), /could not be confirmed/);
  }
});

test("legacy queued: verified data engineering selects registered Miles before title or experience routing", () => {
  const profiles = { profiles: [...options.profiles, "miles-m-lacy"] };
  for (const title of ["Senior Data Engineer", "Analytics Engineer", "SQL Developer", "Data Platform Architect"]) {
    for (const minimumYears of [3, 8, null]) {
      const evidence = minimumYears === null ? dataDuties : `Requires ${minimumYears}+ years of professional engineering experience.`;
      const target = { ...job, title, description: `${dataDuties} ${evidence}` };
      const selected = Routing.choose(target, legacyUS(target, profiles), { minimumYears, scope: "ordinary", evidence }, dataRole);
      assert.equal(selected.profile, "miles-m-lacy", `${title}; ${minimumYears}`);
      assert.equal(selected.label, "Miles Lacy");
      assert.equal(selected.reason, "Verified data engineering role; selected Miles Lacy.");
    }
  }
});

test("legacy queued data captures retain their frozen Miles identity and unavailable reason", () => {
  const target = { ...job, description: dataDuties };
  const experience = { minimumYears: null, scope: "ordinary", evidence: dataDuties };
  const missing = legacyUS(target, options);
  assert.equal(Routing.choose(target, missing, experience).profile, "kevin", "unrelated jobs do not require Miles");
  assert.throws(() => Routing.choose(target, missing, experience, dataRole), /Miles Lacy is unavailable/);
  const ambiguous = { version: 1, region: "us", profiles: { kevin: "kevin", jagjeet: "jagjeet" }, profileErrors: { miles: "Miles Lacy has more than one matching profile in the captured registry." } };
  assert.throws(() => Routing.choose(target, ambiguous, experience, dataRole), /Miles Lacy has more than one/);
  const frozen = { version: 1, region: "us", profiles: { kevin: "old-kevin", jagjeet: "old-jagjeet", miles: "opaque-captured-miles-id" } };
  assert.equal(Routing.choose(target, frozen, experience, dataRole).profile, "opaque-captured-miles-id");
  const oldFrozenRouting = { version: 1, region: "us", profiles: { kevin: "old-kevin", jagjeet: "old-jagjeet" } };
  assert.throws(() => Routing.choose(target, oldFrozenRouting, experience, dataRole), /Miles Lacy is unavailable/);
});

test("legacy queued: a Miles category or clear data title still requires exact eligible engineering evidence", () => {
  const target = { ...job, title: "Senior Data Engineer", description: dataDuties };
  const routing = legacyUS(target, { profiles: [...options.profiles, "miles-m-lacy"] });
  const experience = { minimumYears: null, scope: "ordinary", evidence: dataDuties };
  for (const category of ["data-engineering", "data-ai-engineering"]) {
    for (const invalid of [{ eligible: false }, { evidence: "Invented pipelines and warehouse work which this job does not describe." }, { evidence: target.title }]) {
      assert.throws(() => Routing.choose(target, routing, experience, { ...dataRole, category, ...invalid }), /could not be confirmed/);
    }
  }
  assert.throws(() => Routing.choose(target, routing, undefined, dataRole), /US experience requirements could not be confirmed/);
  assert.equal(Routing.choose(target, routing, experience).profile, "kevin", "a title alone does not establish the data role");
});

test("legacy queued: legacy combined data/AI callbacks specialize clear data titles without routing AI or generic SQL work to Miles", () => {
  const profiles = { profiles: [...options.profiles, "miles-m-lacy"] };
  const experience = { minimumYears: null, scope: "ordinary", evidence: dataDuties };
  for (const title of ["Senior Data Engineer", "Data Engineering Specialist", "Analytics Engineer", "ETL Developer", "ELT Engineer", "Data Warehouse Engineer", "DW Engineer",
    "Senior Data Integration Engineer", "Analytics Platform Engineer", "Data Platform Engineer", "Data Pipeline Engineer", "Data / Power BI Engineer IV", "Data / BI Engineer"]) {
    const target = { ...job, title, description: dataDuties };
    for (const category of ["data-ai-engineering", "software-development"]) {
      assert.equal(Routing.choose(target, legacyUS(target, profiles), experience, { ...dataRole, category }).profile, "miles-m-lacy", `${title}; ${category}`);
    }
  }
  for (const title of ["AI Engineer", "ML Engineer", "Machine Learning Engineer", "SQL Developer", "Business Intelligence Developer",
    "Data Center Engineer", "Data Science Engineer", "Data Machine Learning Engineer", "BI Reporting Developer", "Power BI Developer"]) {
    const target = { ...job, title, description: dataDuties };
    assert.equal(Routing.choose(target, legacyUS(target, profiles), experience, { ...dataRole, category: "data-ai-engineering" }).profile, "kevin", title);
  }
});

test("data engineering does not change non-US country routing", () => {
  for (const [selectedRegion, expected] of [["uk", "michal-stefanow-1page"], ["colombia", "jose-ibero-1page"], ["latam", "jose-ibero-1page"]]) {
    const target = { ...job, selectedRegion, description: dataDuties };
    assert.equal(Routing.choose(target, Routing.snapshot(target, options), undefined, dataRole).profile, expected);
  }
});

test("version2 uses an enabled custom fourth profile and freezes its documented facts", () => {
  const facts = context(), target = { ...job, title: "Senior Platform Engineer", description: `${duties} Requires 8 years of overall engineering experience.` };
  const routing = Routing.snapshot(target, { profiles: candidates.map(candidate => candidate.profileId) }, facts);
  facts.candidates[3].facts[0].dateRange = "November 2026 - Present";
  facts.candidates[3].label = "Changed after capture";
  const selected = Routing.choose(target, routing, { minimumYears: 8, scope: "senior", evidence: "Requires 8 years of overall engineering experience." }, undefined, selection("registered-platform-person-v4"));
  assert.equal(selected.profile, "registered-platform-person-v4");
  assert.equal(selected.label, "New Platform Engineer");
  assert.equal(selected.profileRevision, "d".repeat(64));
  assert.equal(routing.candidates[3].facts[0].dateRange, "January 2012 - Present");
  assert.equal(Routing.snapshot({ ...target, profileRoutingVersion: 1 }, options, context()).version, 2,
    "an old input tag cannot admit a fresh capture under the retired policy");
});

test("version2 accepts the AI's relevant passing choice without Senior, data or five-year identity rules", () => {
  for (const [title, minimumYears, profileId] of [
    ["Senior Software Engineer", 3, "jagjeet"],
    ["Application Architect", 3, "miles-m-lacy"],
    ["Senior Data Engineer", 7, "kevin"],
    ["AI Engineer", 4, "miles-m-lacy"],
    ["Software Engineer", 3, "kevin"],
    ["Software Engineer", 5, "jagjeet"]
  ]) {
    const evidence = `Requires ${minimumYears} years of overall technical experience.`;
    const target = { ...job, title, description: `${duties} ${evidence}` };
    const selected = pick(target, { minimumYears, scope: "ordinary", evidence }, profileId);
    assert.equal(selected.profile, profileId, `${title}; ${minimumYears}`);
    assert.equal(selected.reason, selection(profileId).reason);
    assert.ok(selected.documentedYears.lower >= minimumYears);
    assert.equal(selected.trashed, undefined);
  }
});

test("version2 cannot select Jagjeet for seven overall years even when documented technical internships count", () => {
  const evidence = "7+ years of related technical experience required.";
  const target = { ...job, title: "AI/ML Engineer (Computer Vision)", description: `${duties} ${evidence}` };
  const years = Routing.documentedYears(candidates[1], AS_OF);
  assert.equal(years.includesTechnicalInternships, true);
  assert.deepEqual(years.factIds, ["work:0", "work:1", "work:2"]);
  assert.ok(years.lower > 5 && years.upper < 6);
  assert.throws(() => pick(target, { minimumYears: 7, scope: "ordinary", evidence }, "jagjeet"), /documented years.*requires 7/);
  assert.equal(pick(target, { minimumYears: 7, scope: "ordinary", evidence }, "kevin").profile, "kevin");
});

test("an obvious overall minimum cannot be omitted or replaced with a smaller specialty number", () => {
  const overall = "7+ years of related technical experience, with four years in computer vision.";
  const specialty = "Requires 2 years of Python experience for this role.";
  const target = { ...job, description: `${duties}\n${overall}\n${specialty}` };
  assert.equal(Routing.obviousOverallMinimum(target), 7);
  assert.throws(() => pick(target, { minimumYears: null, scope: "ordinary", evidence: duties }, "jagjeet"), /at least 7 overall years/);
  assert.throws(() => pick(target, { minimumYears: 2, scope: "ordinary", evidence: specialty }, "jagjeet"), /at least 7 overall years/);
  for (const heading of ["Preferred qualifications:", "**Preferred Skills & Experience**", "Nice-to-have", "Bonus experience:"]) {
    const preferred = { ...job, description: `${duties}\n${heading}\n${overall}` };
    assert.equal(Routing.obviousOverallMinimum(preferred), null, heading);
    assert.equal(pick(preferred, { minimumYears: null, scope: "ordinary", evidence: duties }, "jagjeet").profile, "jagjeet");
  }
  assert.equal(Routing.obviousOverallMinimum({ ...job, description: "Seven years of Python development experience required." }), null);
  assert.equal(Routing.obviousOverallMinimum({ ...job, description: "7 years of related technical experience. College degree may be used in lieu of experience." }), null);
});

test("the Enexus sourcing target neither sets a floor nor validates a clipped years quote", () => {
  const targetLine = "Experience: Target approximately 10–15+ years of relevant experience, with substantial recent hands-on Java and cloud development. This is a recommended sourcing target, not a client-stated minimum.";
  const target = { ...job, title: "Java Architect with Telemetry & IOT exp (Remote)", description: `${duties}\n${targetLine}` };
  const clipped = "10–15+ years of relevant experience";
  for (const policy of [Routing, require("../research-worker/lib/profile-routing.cjs")]) {
    assert.equal(policy.obviousOverallMinimum(target), null);
    assert.equal(policy.verifiedExperience(target, { minimumYears: 10, scope: "senior", evidence: clipped }), false);
    const selected = policy.choose(target, { version: policy.VERSION, policy: policy.POLICY, region: "us", asOf: AS_OF, candidates },
      { minimumYears: null, scope: "senior", evidence: duties }, null, selection("jagjeet"));
    assert.equal(selected.profile, "jagjeet");
    const required = "At least 7 years of overall engineering experience is required.";
    const mixed = { ...target, description: `${target.description} ${required}` };
    assert.equal(policy.obviousOverallMinimum(mixed), 7);
    assert.equal(policy.verifiedExperience(mixed, { minimumYears: 7, scope: "senior", evidence: required }), true);
  }
});

test("full-time past-experience wording excludes internships without confusing the offered job type", () => {
  const evidence = "Requires 5 years of full-time overall engineering experience.";
  assert.throws(() => pick({ ...job, description: evidence }, { minimumYears: 5, scope: "ordinary", evidence }, "jagjeet"), /documented years/);
  const unrestricted = "Requires 5 years of overall engineering experience.";
  assert.equal(pick({ ...job, description: `Employment type: Full-Time. ${unrestricted}` }, { minimumYears: 5, scope: "ordinary", evidence: unrestricted }, "jagjeet").profile, "jagjeet");
});

test("documented tenure merges overlapping jobs, excludes gaps and never double counts concurrent work", () => {
  const profile = { ...candidates[0], facts: [
    { id: "work:0", type: "employment", title: "Software Engineer", dateRange: "2020-01-01 - 2022-01-01" },
    { id: "work:1", type: "employment", title: "Software Engineer", dateRange: "2021-01-01 - 2023-01-01" },
    { id: "work:2", type: "employment", title: "Software Engineer", dateRange: "2024-01-01 - 2025-01-01" }
  ] };
  const years = Routing.documentedYears(profile, AS_OF);
  assert.ok(Math.abs(years.lower - 1462 / 365.2425) < 1e-9, "2020–2023 plus2024–2025 totals1462calendar days");
  assert.equal(years.lower, years.upper);
  assert.ok(years.lower < 4.01, "the 2023 gap and 2021 overlap must not add years");
});

test("month-only dates use the conservative bound rather than an optimistic completed year", () => {
  const profile = { ...candidates[0], facts: [{ id: "work:0", type: "employment", title: "Software Engineer", dateRange: "January 2020 - January 2021" }] };
  const years = Routing.documentedYears(profile, AS_OF);
  assert.ok(years.lower > .9 && years.lower < 1);
  assert.ok(years.upper > 1 && years.upper < 1.1);
  const evidence = "Requires 1 year of overall engineering experience.", target = { ...job, description: evidence };
  assert.throws(() => pick(target, { minimumYears: 1, scope: "ordinary", evidence }, profile.profileId, context([profile])), /documented years/);
});

test("missing, malformed and future employment dates cannot establish a numeric overall pass", () => {
  for (const dateRange of ["", "Dates unavailable", "2026-02-30 - Present", "January 2027 - Present"]) {
    const profile = { ...candidates[0], facts: [{ id: "work:0", type: "employment", title: "Software Engineer", dateRange }] };
    const years = Routing.documentedYears(profile, AS_OF);
    assert.equal(years.lower, 0, dateRange); assert.equal(years.factIds.length, 0, dateRange);
    assert.deepEqual(years.unverifiedFactIds, ["work:0"]);
    const evidence = "Requires 1 year of overall engineering experience.", target = { ...job, description: evidence };
    assert.throws(() => pick(target, { minimumYears: 1, scope: "ordinary", evidence }, profile.profileId, context([profile])), /documented years/);
  }
});

test("explicit internship exclusion applies to the overall minimum without relabeling technical internships", () => {
  const evidence = "Requires 5 years of overall engineering experience excluding internships.";
  const target = { ...job, description: evidence };
  assert.ok(Routing.documentedYears(candidates[1], AS_OF).lower > 5);
  assert.ok(Routing.documentedYears(candidates[1], AS_OF, { excludeInternships: true }).upper < 5);
  assert.throws(() => pick(target, { minimumYears: 5, scope: "ordinary", evidence }, "jagjeet"), /documented years/);
});

test("version2 verifies required range lower bounds while specialty and preferred years remain relevance evidence", () => {
  const evidence = "Requires three to five years of overall engineering experience.";
  const target = { ...job, description: `${evidence} Seven years of C++ is preferred.` };
  assert.equal(pick(target, { minimumYears: 3, scope: "ordinary", evidence }, "jagjeet").profile, "jagjeet");
  assert.throws(() => pick(target, { minimumYears: 5, scope: "ordinary", evidence }, "jagjeet"), /could not be confirmed/);
  assert.throws(() => pick(target, { minimumYears: 3, scope: "ordinary", evidence: evidence.replace("five", "seven") }, "jagjeet"), /could not be confirmed/);
  const specialty = "Seven years of C++ development required. Ten years of industry experience preferred.";
  const specialtyTarget = { ...job, title: "Senior Software Engineer", description: specialty };
  assert.equal(pick(specialtyTarget, { minimumYears: null, scope: "senior", evidence: specialty }, "jagjeet").profile, "jagjeet");
});

test("version2 leaves selection unresolved only when no documented candidate can pass overall years", () => {
  const evidence = "Requires 20 years of overall engineering experience.", target = { ...job, description: evidence };
  const reason = "No enabled registered profile documents twenty overall years.";
  const unresolved = pick(target, { minimumYears: 20, scope: "ordinary", evidence }, null, context(), { reason });
  assert.equal(unresolved.profile, ""); assert.equal(unresolved.unresolved, true); assert.equal(unresolved.reason, reason);
  const seven = "Requires 7 years of overall engineering experience.";
  assert.throws(() => pick({ ...job, description: seven }, { minimumYears: 7, scope: "ordinary", evidence: seven }, null), /profile can pass/);
  assert.throws(() => pick(job, { minimumYears: null, scope: "ordinary", evidence: duties }, null), /profile can pass/);
});

test("version2 rejects unknown or disabled identities, stale revisions and invented profile facts", () => {
  const experience = { minimumYears: null, scope: "ordinary", evidence: duties };
  for (const changed of [
    { profileId: "unregistered-person" }, { profileRevision: "e".repeat(64) },
    { evidenceFactIds: [] }, { evidenceFactIds: ["invented-skill"] }, { evidenceFactIds: ["work:0", "work:0"] }
  ]) assert.throws(() => pick(job, experience, "kevin", context(), changed), /profile|evidence/);
  assert.throws(() => pick(job, experience, "jagjeet", context(candidates.filter(candidate => candidate.profileId !== "jagjeet"))), /enabled registered profile/);
  assert.throws(() => pick(job, experience, "kevin", context(), { reason: "" }), /documented profile selection/);
  assert.throws(() => Routing.snapshot(job, options, { ...context(), candidates: [candidates[0], candidates[0]] }), /profile facts could not be verified/);
  assert.throws(() => Routing.snapshot(job, options, { ...context(), asOf: "2026-02-30" }), /profile facts could not be verified/);
});
