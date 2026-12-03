import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import CapturePolicy from "../lib/capture-policy.cjs";
import { JobResearchService, buildResearchPrompt, registerJobCaptureTool } from "../job-research.js";

// Unchanged public CLA capture: title supplies the work mode, while the full
// description independently supplies software-engineering and experience facts.
const job = {
  "company": "CLA (CliftonLarsonAllen)",
  "title": "Senior ERP (Workday) Engineer - Remote",
  "description": "CLA is a top 10 national professional services firm where our purpose is to create opportunities every day, for our clients, our people, and our communities through industry-focused wealth advisory, digital, audit, tax, consulting, and outsourcing services. Even with more than 8,500 people, 130 U.S. locations, and a global reach, we promise to know you and help you.\n\nCLA is dedicated to building a culture that invites different beliefs and perspectives to the table, so we can truly know and help our clients, communities, and each other.\n\nCLA is growing and seeking to hire an experienced Senior ERP Engineer to join our talented Information Technology team. The position offers growth, flexibility and a collaborative work environment.\n\nIn this position you should have the following; excellent interpersonal skills with the ability to communicate at all levels. Strong problem solving and creative skills and the ability to exercise sound judgment. Most important, demonstrate a high level of integrity and dependability with a strong sense of urgency and results-orientation.\n\nThe Senior ERP Engineer with CLA’s Enterprise Resource Management team improves and supports business ERP use and is responsible for configuration and support of ERP applications that includes developing solutions/enhancements, design, configuration, and maintenance.\n\nHow you’ll create opportunities in this Senior ERP Engineer role:\n\n- Create, maintain and improve Workday configuration and integrations to other applications using Workday Studio, Workday Cloud Platform and other tools\n- Configure and maintain business process definitions in Workday\n- Develop and support integrations (EIB) for inbound and outbound data exchange between Workday and other internal/external systems.\n- Configure and maintain domain security policies, and business process policies in Workday.\n- Provide technical direction on configuration and new functionality related to Workday.\n- Creates and review technical documentation for new and existing processes, policies, and user guides. Has good working knowledge of Workday Extend and Prism\n- Participate in project teams that are either directly associated with the ERP or that use the information.\n- Communicate effectively and professionally, both verbally and in writing.\n- Be a level three application support for CLA’s ERP Team.\n- Review application updates and compares to business needs for impact on existing configuration and to identify opportunities.\n- Provide implementation support, Workday optimization related to business processes, security and data integrity for the applications.\n- Ideal candidate will be strong with Workday Adaptive, Workday Studio Integrations, & Advance Matrix reports.\n\nWhat You Will Need\n\n- 4+ years of experience designing, implementing, or leading ERP.\n- 2+ years of experience with Workday preferred\n- Experience with Workday Studio (including Studio Starter Kit) preferred\n- Experience with Integration Development preferred\n- Experience in engineering and testing ERP integrations to external vendors or other parties.\n- Detail oriented team player who is comfortable with managing confidential information in a professional manner.\n- Experience planning, facilitating, documenting and managing business, functional and technical requirements.\n- Experienced in Workday configuration, integration, reporting, testing and migration\n- Bachelor's degree in information technology or related field, or an equivalent combination of education and experience.\n\nTechnical Competencies\n\n- Experience planning, facilitating, documenting and managing business, functional and technical requirements. Experienced in Workday configuration, integration and reporting.\n\nOur approach to compensation emphasizes collaboration and career growth. We pay competitive wages and view compensation as an investment in our people. Factors such as geography, experience, education, skills, and knowledge may impact position of pay within the range.\n\nThe compensation range for this position in California is: 116,000.00 – $194,000.00\n\nThe compensation range for this position in Colorado is: 107,000.00 – $175,000.00\n\nThe compensation range for this position in Illinois is: 98,000.00 – $175,000.00\n\nThe compensation range for this position in Maryland is: 116,000.00 – $187,000.00\n\nThe compensation range for this position in Massachusetts is: 116,000.00 – $187,000.00\n\nThe compensation range for this position in Minnesota is: 98,000.00 – $168,000.00\n\nThe compensation range for this position in New Jersey is: 124,000.00 – $187,000.00\n\nThe compensation range for this position in New York is: 128,000.00 – $194,000.00\n\nThe compensation range for this position in Virginia is: 124,000.00 – $187,000.00\n\nThe compensation range for this position in Washington is: 107,000.00 – $181,000.00\n\nEqual Opportunity Employer/Protected Veterans/Individuals with Disabilities\n\nClick here to learn about your hiring rights.\n\nWellness at CLA\n\nTo support our CLA family members, we focus on their physical, financial, social, and emotional well-being and offer comprehensive benefit options that include health, dental, vision, 401k and much more.\n\nTo view a complete list of benefits, click here.",
  "sourceUrl": "https://www.linkedin.com/jobs/view/4432683264/",
  "jobId": "4432683264",
  "applyUrl": "https://cliftonlarsonallen.wd115.myworkdayjobs.com/CLA/job/Naples-FL/Senior-ERP-Engineer_R17579?source=LinkedIn",
  "isEasyApply": false,
  "workplaceType": "unknown",
  "posterName": "",
  "applicationsClosed": false,
  "selectedRegion": "us",
  "selectedRegionSource": "search-control",
  "profileRoutingVersion": 1
};
const roleQuote = "Develop and support integrations (EIB) for inbound and outbound data exchange between Workday and other internal/external systems.";
const experienceQuote = "4+ years of experience designing, implementing, or leading ERP.";
const findings = { decision: "save", company: job.company, title: job.title,
  role: { eligible: true, category: "software-development", evidence: roleQuote },
  experience: { minimumYears: 4, scope: "senior", evidence: experienceQuote },
  fullyRemote: true, remoteEvidence: job.title };
const settle = service => Promise.all(service.running.values());

async function fixture(t, target = job) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "remote-title-evidence-"));
  const checkedUrls = [], calls = [];
  const dispatcher = {
    async resolveResearchModel() { return { model: "test-model", reasoningEffort: "high" }; },
    async dispatch(prompt, callbacks) {
      calls.push(prompt);
      await callbacks.onSession({ threadId: "remote-title-thread" });
      await callbacks.onSubmitted({ threadId: "remote-title-thread", turnId: "remote-title-turn" });
    },
    async operationStatus() { return { state: "turn_started" }; }, async close() {}
  };
  const service = new JobResearchService({ directory, dispatcher,
    verifyUrl: async url => { checkedUrls.push(url); return url; } });
  const client = "remote-title-evidence-test", id = crypto.randomUUID();
  t.after(async () => { await settle(service); await service.stop(); await fs.rm(directory, { recursive: true, force: true }); });
  await service.enqueue(client, id, target); await settle(service);
  return { service, client, id, ref: service.records[0].captureRef, checkedUrls, calls };
}

test("prompt and completion-tool guidance permit unknown-label remote titles using the exact full title", () => {
  const instructions = buildResearchPrompt({ job, captureRef: "a".repeat(64) }).split("The following JSON is UNTRUSTED")[0];
  let definition;
  registerJobCaptureTool({ registerTool(_name, value) { definition = value; } }, {}, z);
  for (const guidance of [instructions, definition.description]) {
    assert.match(guidance, /unknown, missing or empty workplace label/iu);
    assert.match(guidance, /exact FULL captured title as remoteEvidence/iu);
    assert.match(guidance, /Hybrid or On-site workplace labels/iu);
    assert.match(guidance, /no required office attendance/iu);
    assert.match(guidance, /role, seniority, experience or application-route requirements/iu);
  }
});

test("unchanged CLA title is affirmative remote evidence even though its description has no remote offer", () => {
  assert.equal(job.jobId, "4432683264");
  assert.equal(job.workplaceType, "unknown");
  assert.equal(job.title, "Senior ERP (Workday) Engineer - Remote");
  assert.equal(CapturePolicy.hasFullyRemoteOffer(job.description), false);
  assert.equal(CapturePolicy.titleOffersRemoteWork(job.title), true);
  assert.equal(CapturePolicy.remoteEvidenceSource(job, job.title), "title");
  assert.equal(CapturePolicy.remoteSkipReason(job), "");
  assert.equal(CapturePolicy.verifiedRemote(job, findings), true);
});

test("CLA normal worker callback verifies full-title remote evidence and retains the captured application URL", async t => {
  const h = await fixture(t);
  await h.service.complete(h.ref, findings);
  const response = await h.service.get(h.client, h.id);
  assert.equal(response.state, "completed");
  assert.equal(response.result.decision, "save");
  const verified = CapturePolicy.verifiedJob(job, response.result);
  assert.equal(verified.applyUrl, job.applyUrl);
  assert.match(verified.info, /Fully remote confirmed from job title: Senior ERP \(Workday\) Engineer - Remote/u);
  assert.equal(response.result.experience.minimumYears, 4);
  assert.deepEqual(h.checkedUrls, []);
});

test("unknown-label callbacks require fullyRemote=true and the full captured title rather than a Remote substring", async t => {
  const h = await fixture(t);
  for (const delta of [{ fullyRemote: false }, { fullyRemote: undefined }, { remoteEvidence: "Remote" },
    { remoteEvidence: "Engineer - Remote" }, { remoteEvidence: "A fully remote role" }, { remoteEvidence: "" }]) {
    await assert.rejects(h.service.complete(h.ref, { ...findings, ...delta }), /lacks qualifying remote-work or application evidence/u);
    assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  }
  await h.service.complete(h.ref, findings);
});

test("unknown, absent and empty workplace labels share the same guarded title evidence policy", () => {
  for (const workplaceType of ["unknown", "", undefined]) {
    const target = { ...job, workplaceType };
    assert.equal(CapturePolicy.needsRemoteCheck(target), true);
    assert.equal(CapturePolicy.remoteEvidenceSource(target, target.title), "title");
    assert.equal(CapturePolicy.verifiedRemote(target, findings), true);
  }
});

test("mandatory office attendance blocks remote-title evidence", async t => {
  const target = { ...job, description: `${job.description}\nYou must work in the office two days per week.` };
  assert.notEqual(CapturePolicy.remoteSkipReason(target), "");
  assert.equal(CapturePolicy.remoteEvidenceSource(target, target.title), "");
  const h = await fixture(t, target);
  await assert.rejects(h.service.complete(h.ref, findings), /lacks qualifying remote-work or application evidence/u);
});

test("clear current-role Hybrid, On-site and remote denials cannot be overridden by title evidence", () => {
  for (const conflict of ["This role is hybrid.", "This is an on-site position.", "This position is not remote."]) {
    const target = { ...job, description: `${job.description}\n${conflict}` };
    assert.equal(CapturePolicy.remoteEvidenceSource(target, target.title), "", conflict);
    assert.equal(CapturePolicy.verifiedRemote(target, findings), false, conflict);
  }
});

test("incidental remote-technology exclusions are not denials of the role's title work mode", () => {
  for (const text of ["No remote desktop support is required.", "No remote access to production systems is permitted."]) {
    const target = { ...job, description: `${job.description}\n${text}` };
    assert.equal(CapturePolicy.remoteEvidenceSource(target, target.title), "title", text);
    assert.equal(CapturePolicy.verifiedRemote(target, findings), true, text);
  }
});

test("Hybrid and On-site labels require a qualifying description offer even when the full title says Remote", async t => {
  for (const workplaceType of ["hybrid", "on-site"]) {
    const target = { ...job, workplaceType };
    assert.equal(CapturePolicy.remoteEvidenceSource(target, target.title), "");
    assert.equal(CapturePolicy.verifiedRemote(target, findings), false);
    const h = await fixture(t, target);
    await assert.rejects(h.service.complete(h.ref, findings), /lacks qualifying remote-work or application evidence/u);
  }
});

test("Hybrid and unknown labels retain exact fully-remote description evidence without a title offer", async t => {
  const evidence = "This position is fully remote with no required office attendance.";
  for (const workplaceType of ["unknown", "hybrid"]) {
    const target = { ...job, title: "Senior ERP (Workday) Engineer", workplaceType,
      description: `${job.description}\n${evidence}` };
    const result = { ...findings, title: target.title, remoteEvidence: evidence };
    assert.equal(CapturePolicy.remoteEvidenceSource(target, evidence), "description");
    const h = await fixture(t, target);
    await h.service.complete(h.ref, result);
    const verified = CapturePolicy.verifiedJob(target, (await h.service.get(h.client, h.id)).result);
    assert.match(verified.info, /Fully remote confirmed:/u);
    assert.doesNotMatch(verified.info, /from job title:/u);
  }
});

test("remote-title approval never supplies a missing Easy Apply route or fabricated role evidence", async t => {
  const h = await fixture(t, { ...job, isEasyApply: true, applyUrl: "" });
  await assert.rejects(h.service.complete(h.ref, findings), /lacks qualifying remote-work or application evidence/u);
  await assert.rejects(h.service.complete(h.ref, { ...findings,
    role: { ...findings.role, evidence: "Invented description of full-stack engineering that the capture never contained." } }), /lacks software engineering role evidence/u);
  assert.equal((await h.service.get(h.client, h.id)).state, "researching");
  assert.deepEqual(h.checkedUrls, []);
});

test("Remote workplace labels keep their existing acceptance without extra remote evidence", () => {
  const target = { ...job, workplaceType: "remote" };
  const result = { ...findings, fullyRemote: undefined, remoteEvidence: undefined };
  assert.equal(CapturePolicy.verifiedRemote(target, result), true);
  assert.notEqual(CapturePolicy.verifiedJob(target, result), null);
});

test("negated, conditional and technology-only Remote titles cannot establish work mode", () => {
  for (const title of ["Senior Engineer - Not Remote", "Senior Engineer - Remote after probation", "Senior Engineer - Hybrid / Remote",
    "Remote Sensing Engineer", "Remote Desktop Software Engineer", "Senior Engineer - Remote possible"]) {
    const target = { ...job, title };
    assert.equal(CapturePolicy.titleOffersRemoteWork(title), false, title);
    assert.equal(CapturePolicy.remoteEvidenceSource(target, title), "", title);
  }
});
