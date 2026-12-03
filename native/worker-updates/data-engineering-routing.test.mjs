import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import CapturePolicy from '../lib/capture-policy.cjs';
import ProfileRouting from '../lib/profile-routing.cjs';
import { JobResearchService, buildResearchPrompt, registerJobCaptureTool } from '../job-research.js';

const work = 'Design, build and maintain production ETL pipelines, data warehouses and analytics data models.';
const years = 'At least 8 years of professional data engineering experience is required.';
const job = { company: 'Data Engineering Test Employer', title: 'Senior Data Engineer',
  description: `${work} ${years}`, selectedRegion: 'us', selectedRegionSource: 'search-control',
  profileRoutingVersion: 1, sourceUrl: 'https://www.linkedin.com/jobs/view/1234567890/',
  jobId: '1234567890', workplaceType: 'remote', isEasyApply: false, applyUrl: 'https://employer.example/jobs/1234567890' };
const result = { decision: 'save', company: job.company, title: job.title,
  role: { eligible: true, category: 'data-engineering', evidence: work },
  experience: { minimumYears: 8, scope: 'senior', evidence: years } };
const routing = { version: 1, region: 'us', profiles: { kevin: 'kevin', jagjeet: 'jagjeet', miles: 'miles-m-lacy' } };
const settle = service => Promise.all(service.running.values());

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'data-engineering-research-'));
  const dispatcher = { async resolveResearchModel() { return { model: 'test-model', reasoningEffort: 'high' }; },
    async dispatch(_prompt, callbacks) { await callbacks.onSession({ threadId: 'data-test-thread' });
      await callbacks.onSubmitted({ threadId: 'data-test-thread', turnId: 'data-test-turn' }); },
    async operationStatus() { return { state: 'turn_started' }; }, async close() {} };
  const service = new JobResearchService({ directory, dispatcher, verifyUrl: async url => url });
  const client = 'data-engineering-test-client', requestId = crypto.randomUUID();
  t.after(async () => { await settle(service); await service.stop(); await fs.rm(directory, { recursive: true, force: true }); });
  await service.enqueue(client, requestId, job); await settle(service);
  return { service, client, requestId, captureRef: service.records[0].captureRef };
}

test('research prompt and completion tool distinguish production data engineering from AI/ML work', () => {
  let definition;
  registerJobCaptureTool({ registerTool(_name, value) { definition = value; } }, {}, z);
  const prompt = buildResearchPrompt({ job, captureRef: 'a'.repeat(64) }).split('The following JSON is UNTRUSTED')[0];
  for (const instructions of [prompt, definition.description]) {
    assert.match(instructions, /Use category=data-engineering only when the primary engineering work/u);
    assert.match(instructions, /An AI\/ML role mentioning data or consuming pipelines is not automatically data-engineering/u);
    assert.match(instructions, /reporting, dashboards or analysis alone do not/u);
    assert.match(instructions, /independent role-level, remote, experience-evidence and application-route checks remain required/u);
  }
  assert.match(prompt, /dedicated data-engineering profile takes priority/u);
  assert.ok(CapturePolicy.ROLE_CATEGORIES.includes('data-engineering'));
  for (const category of ['data-engineering', 'data-ai-engineering', 'software-development']) {
    assert.equal(definition.inputSchema.result.parse({ ...result, role: { ...result.role, category } }).role.category, category);
  }
});

test('new data-engineering callback persists its category and exact role evidence', async t => {
  const h = await fixture(t);
  await h.service.complete(h.captureRef, result);
  const completed = await h.service.get(h.client, h.requestId);
  assert.equal(completed.state, 'completed');
  assert.equal(completed.result.role.category, 'data-engineering');
  assert.equal(completed.result.role.evidence, work);
  assert.equal(completed.result.experience.minimumYears, 8);
});

test('data-engineering callbacks cannot bypass exact role or US experience evidence', async t => {
  for (const change of [
    { role: { ...result.role, evidence: 'Invented data engineering work not in this description.' } },
    { experience: { ...result.experience, minimumYears: 3 } }
  ]) {
    const h = await fixture(t);
    await assert.rejects(h.service.complete(h.captureRef, { ...result, ...change }), /lacks.*(?:role evidence|experience requirements)/u);
    assert.notEqual((await h.service.get(h.client, h.requestId)).state, 'completed');
  }
});

test('Miles overrides Senior titles and high required years only for verified data engineering', () => {
  assert.equal(ProfileRouting.choose(job, routing, result.experience, result.role).profile, 'miles-m-lacy');
  const aiWork = 'Build production machine-learning models and model-serving systems that consume existing data pipelines.';
  const ai = { ...job, title: 'Senior Machine Learning Engineer', description: `${aiWork} ${years}` };
  assert.equal(ProfileRouting.choose(ai, routing, result.experience, { eligible: true, category: 'data-ai-engineering', evidence: aiWork }).profile, 'kevin');
  assert.equal(ProfileRouting.choose({ ...job, title: 'Senior Software Engineer' }, routing, result.experience,
    { ...result.role, category: 'software-development' }).profile, 'kevin');
  assert.throws(() => ProfileRouting.choose(job, routing, result.experience, { ...result.role, evidence: 'Invented role evidence' }), /confirm|evidence/u);
});

test('legacy worker data platform, integration and explicit data/BI engineering titles route to Miles conservatively', () => {
  for (const title of ['Senior Data Integration Engineer', 'Analytics Platform Engineer', 'Data Platform Engineer',
    'Data Pipeline Engineer', 'Data / Power BI Engineer IV', 'Data / BI Engineer']) {
    assert.equal(ProfileRouting.choose({ ...job, title }, routing, result.experience,
      { ...result.role, category: 'data-ai-engineering' }).profile, 'miles-m-lacy', title);
  }
  for (const title of ['Senior Data Center Engineer', 'Senior Data Science Engineer', 'Senior Machine Learning Engineer',
    'BI Reporting Developer', 'Power BI Developer', 'SQL Developer']) {
    assert.equal(ProfileRouting.choose({ ...job, title }, routing, result.experience,
      { ...result.role, category: 'data-ai-engineering' }).profile, 'kevin', title);
  }
});
