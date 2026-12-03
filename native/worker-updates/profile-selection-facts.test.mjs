import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { JobResearchService, TRACKER_EXTENSION_ID, buildResearchPrompt, registerJobCaptureTool } from '../job-research.js';

const work='Design, implement and maintain production software services and automated tests.';
const required='Required: 7+ years of overall related technical experience.';
const job={company:'Frozen Facts Employer',title:'Senior AI Engineer',description:`${work} ${required} Four years of computer-vision specialization is required. Preferred: 10 years of experience.`,
  workplaceType:'remote',isEasyApply:false,sourceUrl:'https://www.linkedin.com/jobs/view/1234567890/',applyUrl:'https://employer.example/jobs/1234567890',jobId:'1234567890',
  selectedRegion:'us',selectedRegionSource:'search-control',profileRoutingVersion:2};
const candidate=(profileId,label,revision,facts)=>({profileId,label,revision,facts});
const employment=(id,title,dateRange)=>({id,type:'employment',company:'Documented Employer',title,dateRange});
const context={version:2,policy:'documented-relevance-overall-years-v1',asOf:'2026-11-09',candidates:[
  candidate('early-ml','ML profile','a'.repeat(64),[employment('ml-work','Software Engineer','July 2022 - Present'),employment('ml-intern','Machine Learning Intern','January 2020 - December 2020')]),
  candidate('senior-software','Software profile','b'.repeat(64),[employment('software-work','Software Engineer','January 2014 - Present')]),
  candidate('registered-new-data','Data profile','c'.repeat(64),[employment('data-work','Senior Data Engineer','January 2015 - Present')])],unavailable:[]};
const selection=(profileId='senior-software',profileRevision='b'.repeat(64),evidenceFactIds=['software-work'])=>({profileId,profileRevision,evidenceFactIds,
  reason:'The documented software-engineering work is the closest broad relevant history; exact AI tools and computer-vision delivery remain undocumented.'});
const result={decision:'save',company:job.company,title:job.title,role:{eligible:true,category:'data-ai-engineering',evidence:work},
  experience:{minimumYears:7,scope:'senior',evidence:required},profileSelection:selection()};
const settle=h=>Promise.all(h.service.running.values());
async function fixture(t,target=job,facts=context){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'profile-facts-research-'));
  const calls=[];
  const dispatcher={async resolveResearchModel(){return{model:'test-model',reasoningEffort:'high'};},async dispatch(prompt,callbacks){calls.push(prompt);await callbacks.onSession({threadId:'facts-test-thread'});await callbacks.onSubmitted({threadId:'facts-test-thread',turnId:'facts-test-turn'});},async operationStatus(){return{state:'turn_started'};},async close(){}};
  const service=new JobResearchService({directory,dispatcher,verifyUrl:async url=>url});
  const requestId=crypto.randomUUID(),client='profile-facts-test-client';
  t.after(async()=>{await settle({service});await service.stop();await fs.rm(directory,{recursive:true,force:true});});
  await service.enqueue(client,requestId,target,undefined,undefined,structuredClone(facts));await settle({service});
  return{service,directory,calls,requestId,client,captureRef:service.records[0].captureRef};
}

test('current research prompt uses enabled documented facts and overall-only years without identity mappings',()=>{
  const prompt=buildResearchPrompt({job,captureRef:'f'.repeat(64),profileSelectionContext:context});
  assert.match(prompt,/Choose the most relevant profile from the enabled, registered profiles using documented profile facts/u);
  assert.match(prompt,/Specialty-specific and preferred years inform relevance only/u);
  assert.match(prompt,/Compare ALL candidates/u);
  assert.match(prompt,/"registered-new-data"/u);
  assert.match(prompt,/evidenceFactIds/u);
  assert.doesNotMatch(prompt,/Senior, Sr or Architect titles always select|dedicated data-engineering profile takes priority|Only an explicit required minimum below five years/u);
  assert.doesNotMatch(prompt,/Both profiles have bachelor's degrees/u);
});

test('new US requests require frozen profile facts, while captured version1 requests retain their contract',async t=>{
  const h=await fixture(t);
  await assert.rejects(h.service.enqueue(h.client,crypto.randomUUID(),job),/profile facts.*unavailable or invalid/u);
  const legacy={...job,profileRoutingVersion:1};
  const reply=await h.service.enqueue(h.client,crypto.randomUUID(),legacy);await settle(h);
  assert.ok(['queued','researching'].includes(reply.state));
  assert.match(h.calls.at(-1),/Senior, Sr or Architect titles always select/u);
});

test('frozen profile revisions and facts bind request idempotency and survive durable reload',async t=>{
  const h=await fixture(t);const altered=structuredClone(context);altered.candidates[1].revision='d'.repeat(64);
  await assert.rejects(h.service.enqueue(h.client,h.requestId,job,undefined,undefined,altered),/different job/u);
  const saved=JSON.parse(await fs.readFile(h.service.file,'utf8'));
  assert.deepEqual(saved[0].profileSelectionContext,context);
  const replay=await h.service.enqueue(h.client,h.requestId,job,undefined,undefined,structuredClone(context));
  assert.equal(replay.requestId,h.requestId);assert.equal(h.calls.length,1);
});

test('a more ML-relevant profile cannot pass a seven-year overall minimum with about five documented years',async t=>{
  const h=await fixture(t);
  await assert.rejects(h.service.complete(h.captureRef,{...result,profileSelection:selection('early-ml','a'.repeat(64),['ml-work','ml-intern'])}),/Profile selection.*(?:year|experience|minimum|sufficient)/iu);
  await h.service.complete(h.captureRef,result);
  const response=await h.service.get(h.client,h.requestId);
  assert.equal(response.result.profileSelection.profileId,'senior-software');
  assert.deepEqual(response.result.profileSelection.evidenceFactIds,['software-work']);
  assert.deepEqual(response.diagnostics.result.profileSelection,result.profileSelection);
});

test('membership, revision and selected fact provenance are independently checked',async t=>{
  for(const bad of [selection('disabled-profile','b'.repeat(64)),selection('senior-software','d'.repeat(64)),selection('senior-software','b'.repeat(64),['data-work'])]){
    const h=await fixture(t);await assert.rejects(h.service.complete(h.captureRef,{...result,profileSelection:bad}),/Profile selection.*invalid/iu);
    assert.notEqual((await h.service.get(h.client,h.requestId)).state,'completed');
  }
});

test('the AI must choose a passing profile and may leave selection unresolved only when none pass',async t=>{
  const unresolved={profileId:null,profileRevision:null,evidenceFactIds:[],reason:'No registered profile documents thirty years of overall technical work.'};
  const h=await fixture(t);
  await assert.rejects(h.service.complete(h.captureRef,{...result,profileSelection:unresolved}),/Profile selection.*(?:passing|eligible|available|candidate|choose)/iu);
  const thirty='Required: 30+ years of overall related technical experience.';
  const target={...job,description:`${work} ${thirty}`};const none=await fixture(t,target);
  await none.service.complete(none.captureRef,{...result,experience:{minimumYears:30,scope:'senior',evidence:thirty},profileSelection:unresolved});
  const response=await none.service.get(none.client,none.requestId);
  assert.equal(response.result.decision,'save');assert.equal(response.result.profileSelection.profileId,null);
  assert.equal(response.result.profileSelection.reason,unresolved.reason);
});

test('callback schema accepts the bounded selected-profile contract and rejects unknown fields',()=>{
  let definition;registerJobCaptureTool({registerTool(_name,value){definition=value;}},{},z);
  assert.deepEqual(definition.inputSchema.result.parse(result),result);
  assert.throws(()=>definition.inputSchema.result.parse({...result,profileSelection:{...result.profileSelection,claimedYears:99}}));
  assert.throws(()=>definition.inputSchema.result.parse({...result,profileSelection:{...result.profileSelection,reason:'x'.repeat(1001)}}));
});

test('the local capture HTTP limit admits bounded profile facts larger than256KB and rejects more than1MiB',async t=>{
  const h=await fixture(t);
  async function post(body){
    const req=Readable.from([body]);req.method='POST';req.headers={host:'127.0.0.1:8787','content-type':'application/json','x-job-tracker-extension':TRACKER_EXTENSION_ID,'x-job-tracker-client':'e'.repeat(64)};
    let status,result;await h.service.handleHttp(req,{writeHead(code){status=code;},end(value){result=JSON.parse(value);}},new URL('http://127.0.0.1:8787/job-research'));
    return{status,result};
  }
  const large=structuredClone(context);large.candidates=large.candidates.slice(1,2);
  large.candidates[0].facts=Array.from({length:100},(_,i)=>({...employment('large-work-'+i,'Software Engineer','January 2014 - Present'),description:'Documented engineering work. '+'.'.repeat(2970)}));
  const body=JSON.stringify({requestId:crypto.randomUUID(),job,profileSelectionContext:large});assert.ok(Buffer.byteLength(body)>256000);
  assert.equal((await post(body)).status,202);await settle(h);
  const before=h.service.records.length;const tooLarge=await post(' '.repeat(1024*1024+1));
  assert.equal(tooLarge.status,413);assert.match(tooLarge.result.error,/Request too large/u);assert.equal(h.service.records.length,before);
});
