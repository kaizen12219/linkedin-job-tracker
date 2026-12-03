import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import CapturePolicy from "../lib/capture-policy.cjs";
import ProfileRouting from "../lib/profile-routing.cjs";
import { JobResearchService, buildResearchPrompt, registerJobCaptureTool } from "../job-research.js";

// Public captured text from the false-negative Creed vacancy. Preserve the
// sparse recruiter wording instead of inventing stronger responsibilities.
const description = `Salesforce Developer – Loyalty Management
Location: 100% Remote, Prefering local to MA or St. Louis, MO
Duration: 12+ Months Contract
Visa: USC, GC, GC EAD, TN (Only W2)
Interview Mode: Video

Job Description:
Must haves:
- Salesforce Loyalty Cloud / Loyalty Management experience

Quality (technical skills and ability to work well on as team) is the most important factor here.
- They like Salesforce folks who can be full stack engineers too (.net and C#), but this is a Salesforce Loyalty Cloud emphasis.
- Commerce cloud and other SF Clouds are good on top of this.
- AI forward --- doesn’t need to be an expert, but are they adopters of AI and creative in how they apply it

..`;
const engineeringQuote = "They like Salesforce folks who can be full stack engineers too (.net and C#), but this is a Salesforce Loyalty Cloud emphasis.";
const remoteQuote = "Location: 100% Remote, Prefering local to MA or St. Louis, MO";
// Additional unchanged public recruiter descriptions from the reviewed false
// negatives. A code-maintenance duty and hands-on application-stack skills are
// evidence; no stronger feature-building responsibilities are invented here.
const cloudDescription = `Independent Visa candidates
Cloud Engineer
Long Term
Remote

Over 8+ Years of IT Experience.
Good exp with Azure is a must.
Should rapidly come up to speed understanding a code base, and engage in troubleshooting across the full stack.
Good to have experience in the Healthcare Industry.
Good communication skills.

Thanks & Regards,
Manikandan B
Shakti Group Inc
Email: mbalaji@shaktisolutions.com`;
const cloudQuote = "Should rapidly come up to speed understanding a code base, and engage in troubleshooting across the full stack.";
const cloudExperienceQuote = "Over 8+ Years of IT Experience.";
const platformDescription = `Position: Power Platform Architect
Duration: 12+ months – contract
Location: 100% remote

SKILLS NEEDED :

Primary Skills
Strong hands on experience with
o Microsoft Copilot Studio
o Power Automate Cloud Desktop
o Power Apps Canvas Model Driven
o Dataverse`;
const platformQuote = "Strong hands on experience with\no Microsoft Copilot Studio\no Power Automate Cloud Desktop\no Power Apps Canvas Model Driven\no Dataverse";
const platformRemoteQuote = "Location: 100% remote";
const job = { company: "Creed Staffing", title: "Salesforce Developer – Loyalty Management", description,
  sourceUrl: "https://www.linkedin.com/jobs/view/4486069358/", jobId: "4486069358", applyUrl: "", posterName: "",
  isEasyApply: true, workplaceType: "remote", applicationsClosed: false,
  selectedRegion: "us", selectedRegionSource: "search-control", profileRoutingVersion: 1 };
const findings = { decision: "save", company: job.company, title: job.title,
  role: { eligible: true, category: "software-development", evidence: engineeringQuote },
  experience: { minimumYears: null, scope: "ordinary", evidence: engineeringQuote } };
// Synthetic research evidence supplied only to the mocked callback. No public
// page or mailbox is fetched by this suite.
const publishedEmail = { email: "hiring@example.com", kind: "application", company: job.company, source: "public",
  sourceUrl: "https://careers.example.com/jobs/salesforce-loyalty",
  sourceQuote: "Applications for this Salesforce vacancy: hiring@example.com." };
const settle = service => Promise.all(service.running.values());

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "engineering-qualifications-"));
  const calls = [], checkedUrls = [], modelResolutions = [];
  const dispatcher = {
    async resolveResearchModel() { modelResolutions.push(true); return { model: "test-model", reasoningEffort: "high" }; },
    async dispatch(prompt, callbacks) {
      calls.push({ prompt, callbacks });
      await callbacks.onSession({ threadId: `engineering-thread-${calls.length}` });
      await callbacks.onSubmitted({ threadId: `engineering-thread-${calls.length}`, turnId: `engineering-turn-${calls.length}` });
    },
    async operationStatus() { return { state: "turn_started" }; }, async close() {}
  };
  const service = new JobResearchService({ directory, dispatcher,
    verifyUrl: async url => { checkedUrls.push(url); return url; } });
  t.after(async () => { await settle(service); await service.stop(); await fs.rm(directory, { recursive: true, force: true }); });
  return { directory, service, calls, checkedUrls, modelResolutions, client: "engineering-qualification-test", id: crypto.randomUUID() };
}

test("research instructions and MCP guidance both recognize contextual full-stack engineering qualifications", () => {
  const prompt = buildResearchPrompt({ job, captureRef: "a".repeat(64) });
  // Captured source JSON must not satisfy the instruction assertions itself.
  const instructions = prompt.split("The following JSON is UNTRUSTED")[0];
  let definition;
  registerJobCaptureTool({ registerTool(name, value) { assert.equal(name, "complete_job_capture"); definition = value; } }, {}, z);
  for (const guidance of [instructions, definition.description]) {
    assert.match(guidance, /Salesforce/iu);
    assert.match(guidance, /full[- ]stack/iu);
    assert.match(guidance, /\.net/iu);
    assert.match(guidance, /C#/u);
    assert.match(guidance, /qualifications?/iu);
    assert.match(guidance, /preferences?/iu);
    assert.match(guidance, /Responsibilities/iu);
    assert.match(guidance, /(?:administra|support)/iu);
    assert.match(guidance, /24[–-]2000/u);
    assert.match(guidance, /bare technology list without development-role context/iu);
  }
});

test("the unchanged sparse Creed description supplies valid engineering and no-years scope evidence", () => {
  assert.equal(description.length, 683);
  assert.equal(engineeringQuote.length, 126);
  assert.equal(description.includes(engineeringQuote), true);
  assert.doesNotMatch(engineeringQuote, /\b(?:design|build|implement|maintain|test)\b/iu);
  assert.equal(CapturePolicy.roleSkipReason(job), "");
  assert.equal(CapturePolicy.verifiedRole(job, findings), true);
  assert.equal(ProfileRouting.verifiedExperience(job, findings.experience), true);
  assert.equal(ProfileRouting.choose(job, { version: 1, region: "us", profiles: { kevin: "kevin", jagjeet: "jagjeet" } }, findings.experience).profile, "kevin");
});

test("Creed engineering evidence cannot bypass US experience or Easy Apply contact verification", async t => {
  const h = await fixture(t);
  await h.service.enqueue(h.client, h.id, job); await settle(h.service);
  const record = h.service.records[0];
  assert.equal(h.calls.length, 1);
  await assert.rejects(h.service.complete(record.captureRef, { ...findings, experience: undefined, emails: [publishedEmail] }), /US result lacks verified experience/u);
  await assert.rejects(h.service.complete(record.captureRef, findings), /lacks qualifying remote-work or application evidence/u);
  assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  assert.equal(record.result, undefined);
  await h.service.complete(record.captureRef, { ...findings, emails: [publishedEmail] });
  const response = await h.service.get(h.client, h.id);
  assert.equal(response.state, "completed"); assert.equal(response.result.decision, "save");
  const verified = CapturePolicy.verifiedJob(job, response.result);
  assert.equal(verified.applyUrl, job.sourceUrl);
  assert.match(verified.info, /Application email: hiring@example\.com/u);
  assert.deepEqual(h.checkedUrls, []);
});

test("missing, short or fabricated role evidence still rejects a software-qualified capture", async t => {
  const h = await fixture(t);
  await h.service.enqueue(h.client, h.id, job); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  for (const evidence of [undefined, "", ".net and C#", "They require hands-on full-stack software engineering using .NET and C#."]) {
    await assert.rejects(h.service.complete(ref, { ...findings, role: { ...findings.role, evidence }, emails: [publishedEmail] }), /lacks software engineering role evidence/u);
  }
  assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  assert.equal(h.service.records[0].result, undefined);
});

test("contextual engineering evidence preserves explicit remote evidence requirements for a nonremote label", async t => {
  const h = await fixture(t);
  const target = { ...job, workplaceType: "hybrid" };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  const withContact = { ...findings, emails: [publishedEmail] };
  for (const delta of [{}, { fullyRemote: true }, { fullyRemote: true, remoteEvidence: "This position is permanently remote." }]) {
    await assert.rejects(h.service.complete(ref, { ...withContact, ...delta }), /lacks qualifying remote-work or application evidence/u);
  }
  await h.service.complete(ref, { ...withContact, fullyRemote: true, remoteEvidence: remoteQuote });
  assert.equal((await h.service.get(h.client, h.id)).result.decision, "save");
});

test("engineering qualification preferences do not override explicit entry, Lead or Staff exclusions", async t => {
  const h = await fixture(t);
  for (const title of ["Associate Software Engineer", "Lead Software Engineer", "Staff Software Engineer"]) {
    const response = await h.service.enqueue(h.client, crypto.randomUUID(), { ...job, title });
    assert.equal(response.state, "completed"); assert.equal(response.result.decision, "skip");
    assert.match(response.result.reason, /associate|entry.level|Lead|above Senior/iu);
  }
  await settle(h.service);
  assert.equal(h.calls.length, 0); assert.equal(h.modelResolutions.length, 0);
});

test("an administrative job's bare stack list can still be skipped before application research", async t => {
  const h = await fixture(t);
  const target = { ...job, title: "Salesforce Administrator", description: "Required skills: C#, .NET, SQL, Salesforce." };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const reason = "The captured role is Salesforce administration; its bare stack list does not establish hands-on software engineering.";
  await h.service.complete(h.service.records[0].captureRef, { decision: "skip", company: target.company, title: target.title,
    role: { eligible: false, category: "other", reason }, reason });
  const response = await h.service.get(h.client, h.id);
  assert.equal(response.result.decision, "skip"); assert.equal(response.result.reason, reason);
  assert.deepEqual(h.checkedUrls, []);
});

test("prompt and MCP guidance recognize maintenance and low-code architecture without inferring excluded rank", () => {
  const instructions = buildResearchPrompt({ job, captureRef: "a".repeat(64) }).split("The following JSON is UNTRUSTED")[0];
  let definition;
  registerJobCaptureTool({ registerTool(_name, value) { definition = value; } }, {}, z);
  for (const guidance of [instructions, definition.description]) {
    assert.match(guidance, /understanding a code base/iu);
    assert.match(guidance, /troubleshooting or debugging across the full stack/iu);
    assert.match(guidance, /category from the work, not the title/iu);
    assert.match(guidance, /Cloud Engineer[\s\S]*software-development/u);
    assert.match(guidance, /Power Apps Canvas\/model-driven apps/iu);
    assert.match(guidance, /Power Automate Cloud\/Desktop/iu);
    assert.match(guidance, /Copilot Studio[\s\S]*Dataverse/u);
    assert.match(guidance, /Architect alone does not establish Lead, Staff/iu);
    assert.match(guidance, /tenant\/user administration/iu);
    assert.match(guidance, /actual entry-level, Lead or above-Senior evidence/iu);
    assert.match(guidance, /independent remote, experience and application-route checks/iu);
  }
});

test("the unchanged Shakti and Trinity captures contain substantive maintenance and application-stack evidence", () => {
  assert.equal(cloudDescription.length, 398);
  assert.equal(platformDescription.length, 256);
  assert.equal(cloudDescription.includes(cloudQuote), true);
  assert.equal(platformDescription.includes(platformQuote), true);
  assert.doesNotMatch(cloudQuote, /\b(?:build|implement|design|deploy)\b/iu);
  assert.doesNotMatch(platformQuote, /\b(?:build|implement|design|maintain|test)\b/iu);
  assert.doesNotMatch(platformQuote, /(?:C#|\.NET|Java|Python)/iu);
  for (const [title, description, evidence] of [["Azure Cloud Engineer", cloudDescription, cloudQuote],
    ["Power Platform Architect", platformDescription, platformQuote]]) {
    const target = { ...job, title, description };
    const result = { role: { eligible: true, category: "software-development", evidence } };
    assert.equal(CapturePolicy.roleSkipReason(target), "");
    assert.equal(CapturePolicy.verifiedRole(target, result), true);
  }
});

test("code-base/full-stack maintenance in a cloud role completes through software-development and still needs an Easy Apply route", async t => {
  const h = await fixture(t);
  const target = { ...job, company: "Shakti Solutions", title: "Azure Cloud Engineer", description: cloudDescription,
    sourceUrl: "https://www.linkedin.com/jobs/view/4486857713/", jobId: "4486857713" };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  const assessed = { decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "software-development", evidence: cloudQuote },
    experience: { minimumYears: 8, scope: "ordinary", evidence: cloudExperienceQuote } };
  await assert.rejects(h.service.complete(ref, assessed), /lacks qualifying remote-work or application evidence/u);
  assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  await h.service.complete(ref, { ...assessed, emails: [{ ...publishedEmail, company: target.company }] });
  const response = await h.service.get(h.client, h.id);
  assert.equal(response.result.role.category, "software-development");
  assert.equal(response.result.decision, "save");
  assert.deepEqual(h.checkedUrls, []);
});

test("hands-on low-code application architecture accepts quoted scope while retaining unknown-label remote and application checks", async t => {
  const h = await fixture(t);
  const target = { ...job, company: "Trinity Technology Solutions LLC", title: "Power Platform Architect", description: platformDescription,
    sourceUrl: "https://www.linkedin.com/jobs/view/4487012203/", jobId: "4487012203", workplaceType: "unknown" };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  const assessed = { decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "software-development", evidence: platformQuote },
    experience: { minimumYears: null, scope: "senior", evidence: platformQuote } };
  const emails = [{ ...publishedEmail, company: target.company }];
  await assert.rejects(h.service.complete(ref, { ...assessed, emails }), /lacks qualifying remote-work or application evidence/u);
  await assert.rejects(h.service.complete(ref, { ...assessed, fullyRemote: true, remoteEvidence: platformRemoteQuote }), /lacks qualifying remote-work or application evidence/u);
  await h.service.complete(ref, { ...assessed, fullyRemote: true, remoteEvidence: platformRemoteQuote, emails });
  const response = await h.service.get(h.client, h.id);
  assert.equal(response.result.decision, "save");
  assert.equal(response.result.experience.minimumYears, null, "the 12-month contract is not required experience");
  assert.equal(CapturePolicy.verifiedRole(target, response.result), true);
});

test("maintenance and platform qualifications never override explicit early-career, Lead or Staff scope", async t => {
  const h = await fixture(t);
  for (const [title, description] of [["Associate Cloud Engineer", cloudDescription],
    ["Lead Platform Engineer", platformDescription], ["Principal Power Platform Architect", platformDescription],
    ["Power Platform Architect", `${platformDescription}\nThis role is a Technical Lead.`]]) {
    const response = await h.service.enqueue(h.client, crypto.randomUUID(), { ...job, title, description });
    assert.equal(response.state, "completed", title);
    assert.equal(response.result.decision, "skip");
    assert.match(response.result.reason, /associate|entry.level|Lead|above Senior/iu);
  }
  await settle(h.service);
  assert.equal(h.calls.length, 0);
});

test("cloud end-user support and Power Platform administration retain explicit nonengineering decisions", async t => {
  const h = await fixture(t);
  for (const [title, description] of [["Cloud Support Specialist", "Azure experience is required. Resolve user login tickets and explain portal settings; no code-base or application work."],
    ["Power Platform Administrator", "Manage user licences, tenant permissions and help-desk tickets for Power Apps and Power Automate users."]]) {
    const id = crypto.randomUUID(), target = { ...job, title, description };
    await h.service.enqueue(h.client, id, target); await settle(h.service);
    const record = h.service.records.find(value => value.requestId === id);
    const reason = "The captured role explicitly concerns administration or end-user support rather than engineering.";
    await h.service.complete(record.captureRef, { decision: "skip", company: target.company, title,
      role: { eligible: false, category: "other", reason }, reason });
    assert.equal((await h.service.get(h.client, id)).result.decision, "skip");
  }
  assert.deepEqual(h.checkedUrls, []);
});

test("Baker Tilly's exact parenthesized eight-plus requirement accepts eight and rejects a fabricated five-year claim", async t => {
  const h = await fixture(t);
  const evidence = "Minimum of eight (8) plus years of experience developing applications in a cloud-based environment (specifically AWS.)";
  const target = { ...job, company: "Baker Tilly US", title: "Full Stack Developer", description: evidence, isEasyApply: false };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  const assessed = { decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "software-development", evidence },
    experience: { minimumYears: 8, scope: "ordinary", evidence } };
  assert.equal(ProfileRouting.verifiedExperience(target, assessed.experience), true);
  await assert.rejects(h.service.complete(ref, { ...assessed, experience: { ...assessed.experience, minimumYears: 5 } }), /US result lacks verified experience/u);
  assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  await h.service.complete(ref, assessed);
  assert.equal((await h.service.get(h.client, h.id)).result.experience.minimumYears, 8);
});

test("plus suffix parsing retains a required range's lower bound rather than accepting its upper bound", async t => {
  const h = await fixture(t);
  const evidence = "Minimum of five (5) to eight (8) plus years of experience developing applications in a cloud-based environment.";
  const target = { ...job, company: "Range Regression Employer", title: "Application Developer", description: evidence, isEasyApply: false };
  await h.service.enqueue(h.client, h.id, target); await settle(h.service);
  const ref = h.service.records[0].captureRef;
  const assessed = { decision: "save", company: target.company, title: target.title,
    role: { eligible: true, category: "software-development", evidence },
    experience: { minimumYears: 5, scope: "ordinary", evidence } };
  await assert.rejects(h.service.complete(ref, { ...assessed, experience: { ...assessed.experience, minimumYears: 8 } }), /US result lacks verified experience/u);
  await h.service.complete(ref, assessed);
  assert.equal((await h.service.get(h.client, h.id)).result.experience.minimumYears, 5);
});
