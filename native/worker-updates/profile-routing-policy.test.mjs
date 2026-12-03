import assert from "node:assert/strict";
import test from "node:test";
import ProfileRouting from "../lib/profile-routing.cjs";
import { buildResearchPrompt } from "../job-research.js";

const duties = "Design and maintain production software services and automated tests independently.";
const job = { company: "Routing Test Employer", title: "Software Engineer", description: duties,
  selectedRegion: "us", selectedRegionSource: "search-control", profileRoutingVersion: 1,
  sourceUrl: "https://www.linkedin.com/jobs/view/123", workplaceType: "remote", isEasyApply: false };
const routing = { version: 1, region: "us", profiles: { kevin: "kevin", jagjeet: "jagjeet" } };

test("Senior, Sr and Architect titles select Kevin while retaining a verified below-five minimum", () => {
  const evidence = "Requires 4–7 years of professional software engineering experience.";
  for (const title of ["Senior Software Engineer", "Sr. Software Engineer", "Power Platform Architect"]) {
    const target = { ...job, title, description: `${duties} ${evidence}` };
    const experience = { minimumYears: 4, scope: "ordinary", evidence };
    assert.equal(ProfileRouting.verifiedExperience(target, experience), true);
    const choice = ProfileRouting.choose(target, routing, experience);
    assert.equal(choice.profile, "kevin");
    assert.match(choice.reason, /Senior-level job title/u);
    assert.equal(experience.minimumYears, 4, "routing must not alter the extracted minimum");
  }
});

test("missing required years select Kevin even for an ordinary professional role", () => {
  for (const scope of ["ordinary", "senior"]) {
    const choice = ProfileRouting.choose(job, routing, { minimumYears: null, scope, evidence: duties });
    assert.equal(choice.profile, "kevin");
    assert.match(choice.reason, /No explicit required engineering experience years/u);
  }
  assert.throws(() => ProfileRouting.choose(job, routing, { minimumYears: null, scope: "unknown", evidence: duties }), /could not be confirmed/u);
});

test("only explicit below-five requirements select Jagjeet for other eligible titles", () => {
  for (const [wording, minimumYears, expected] of [["0", 0, "jagjeet"], ["3–5", 3, "jagjeet"],
    ["4–7", 4, "jagjeet"], ["5+", 5, "kevin"], ["6", 6, "kevin"]]) {
    const evidence = `Requires ${wording} years of professional software engineering experience.`;
    const target = { ...job, description: `${duties} ${evidence}` };
    for (const scope of ["ordinary", "senior"]) {
      assert.equal(ProfileRouting.choose(target, routing, { minimumYears, scope, evidence }).profile, expected);
    }
    if (wording === "4–7") assert.equal(ProfileRouting.verifiedExperience(target, { minimumYears: 7, evidence }), false);
  }
});

test("US research guidance retains truthful extraction and documents Senior and missing-years precedence", () => {
  const instructions = buildResearchPrompt({ job, captureRef: "a".repeat(64) }).split("The following JSON is UNTRUSTED")[0];
  assert.match(instructions, /Senior, Sr or Architect titles always select the senior profile/u);
  assert.match(instructions, /Missing required years \(minimumYears=null\) also select the senior profile/u);
  assert.match(instructions, /Only an explicit required minimum below five years in another eligible title/u);
  assert.match(instructions, /Keep the extracted minimum and exact evidence truthful/u);
  assert.match(instructions, /Ignore preferred\/nice-to-have years/u);
  assert.doesNotMatch(instructions, /required years win over a Senior title/u);
  assert.doesNotMatch(instructions, /Kevin Lee|Jagjeet Wani/u);
});
