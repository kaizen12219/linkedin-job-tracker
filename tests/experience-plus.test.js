const test = require("node:test");
const assert = require("node:assert/strict");
const Routing = require("../src/profile-routing.js");
const options = { profiles: ["kevin", "jagjeet"] };
const candidates = [
  { profileId: "kevin", label: "Kevin Lee", revision: "a".repeat(64), facts: [{ id: "work:0", type: "employment", title: "Software Engineer", company: "Software Company", dateRange: "January 2010 - Present" }] },
  { profileId: "jagjeet", label: "Jagjeet Wani", revision: "b".repeat(64), facts: [{ id: "work:0", type: "employment", title: "Software Engineer", company: "Software Company", dateRange: "January 2022 - Present" }] }
];
const context = { version: 2, policy: "documented-relevance-overall-years-v1", asOf: "2026-11-09", candidates, unavailable: [] };
function choose(target, experience, profileId) {
  return Routing.choose(target, Routing.snapshot(target, options, context), experience, undefined, {
    profileId, profileRevision: candidates.find(candidate => candidate.profileId === profileId).revision,
    reason: "The AI chose the closest documented work history that passes overall years.", evidenceFactIds: ["work:0"]
  });
}
const job = { company: "Baker Tilly US", title: "AI Solutions Engineer", selectedRegion: "us",
  selectedRegionSource: "search-control", profileRoutingVersion: 2,
  sourceUrl: "https://www.linkedin.com/jobs/view/4484652857/" };

test("Baker Tilly's exact eight (8) plus years verifies the AI-selected profile's overall tenure", () => {
  const evidence = "Minimum of eight (8) plus years of experience developing applications in a cloud-based environment (specifically AWS.)";
  const target = { ...job, description: evidence };
  const experience = { minimumYears: 8, scope: "senior", evidence };
  assert.equal(Routing.verifiedExperience(target, experience), true);
  assert.equal(choose(target, experience, "kevin").profile, "kevin");
  assert.throws(() => choose(target, experience, "jagjeet"), /documented years/);
  assert.equal(Routing.verifiedExperience(target, { ...experience, minimumYears: 5 }), false);
});

test("plus-word experience ranges retain their lower bound instead of choosing the upper endpoint", () => {
  const evidence = "Requires three (3) to five (5) plus years of professional software engineering experience.";
  const target = { ...job, description: evidence };
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 3, evidence }), true);
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 5, evidence }), false);
  assert.equal(choose(target, { minimumYears: 3, scope: "ordinary", evidence }, "jagjeet").profile, "jagjeet");
  assert.equal(choose(target, { minimumYears: 3, scope: "ordinary", evidence }, "kevin").profile, "kevin",
    "a lower bound permits the AI to choose either profile when both pass");
});

test("plus wording still requires an exact captured quote and a year unit", () => {
  const evidence = "Requires 8 plus years of professional software engineering experience.";
  const target = { ...job, description: "Requires 4 years of professional software engineering experience." };
  assert.equal(Routing.verifiedExperience(target, { minimumYears: 8, evidence }), false);
  const unrelated = "Requires eight (8) plus successful production application deployments.";
  assert.equal(Routing.verifiedExperience({ ...job, description: unrelated }, { minimumYears: 8, evidence: unrelated }), false);
});
