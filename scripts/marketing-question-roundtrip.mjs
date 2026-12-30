// Run from a trusted CrawlSEO checkout with its dependencies installed:
// node --import tsx <platform>/scripts/marketing-question-roundtrip.mjs
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import net from 'node:net';
import dgram from 'node:dgram';
const deny = () => { throw Error('no external connections'); };
net.Socket.prototype.connect=net.Server.prototype.listen=dgram.createSocket=globalThis.fetch=deny;
syncBuiltinESMExports();
const load = async path => {
  const mod = await import(pathToFileURL(resolve(path)));
  return mod.default ?? mod;
};
const {openWah}=await import('./marketing-question-adapter.mjs');
const {requestFact,receiveFact,newTeam,currentFact}=await load('lib/research/marketing-team.ts');
const {historyStore}=await load('lib/research/marketing-cycle.ts');
const bytes=readFileSync('docs/fixtures/marketing-question-v1.json');
const f=JSON.parse(bytes),{scope,initial}=f;
const wah=openWah(bytes);
const root=mkdtempSync(resolve(tmpdir(),'wah-42-'));
try {
  const stores=[scope,{...scope,site:f.siblingSite},f.control].map(s=>{
    const store=historyStore(root,s);
    const items = [initial.opportunity, initial.unrelated].map(item => ({
      ...item, reasoning: initial.question.reason,
    }));
    store.commit(0, { team: newTeam(s, initial.planRevision, items), cycles: [], outcomes: [] });
    return store;
  });
  const [store,...controls]=stores, before=controls.map(s=>s.load());
  const change = fn => {
    const { version, history } = store.load();
    fn(history.team);
    store.commit(version, history);
  };
  const start=wah.snapshot();
  assert.deepEqual([start.questions,start.requests,start.reviews],[[],[],[]]);
  assert.equal(start.actual.ownerQuestions,0);
  const {id:question,...details}=initial.question;
  for(const {role,revision} of initial.requests){
    change(team => assert.equal(requestFact(team, scope, role, {
      ...details, question, revision, opportunityRevision: initial.opportunity.revision,
    }), 'open'));
    const req=store.load().history.team.questions[0].requests.at(-1);
    const {role:source,...request}=req;
    for(let i=0;i<2;i++)assert.equal(wah.request(scope,source,request),'open');
  }
  assert.equal(wah.snapshot().questions.length,1);
  assert.equal(wah.snapshot().requests.length,2);
  for(const {event,replaceCapacity,expect} of f.steps){
    const payload={...f.events[event]};
    if(replaceCapacity)payload.capacity=replaceCapacity;
    const actual=wah.answer(scope,event,payload);
    assert.deepEqual(actual,expect);
    const {capacity,...record}=wah.snapshot().events[event];
    change(team=>{
      const result=receiveFact(team,scope,event,{...record,value:replaceCapacity??capacity});
      assert.deepEqual({result,factRevision:currentFact(team,initial.fact.id).revision,O1:team.reviews.length},actual);
    });
  }
  const reviews=store.load().history.team.reviews;
  assert.equal(reviews.length,2);
  const prior=wah.snapshot();
  // Reject mismatched links before either valid receipt exists.
  for(const bad of [{event:'E3'},{revision:2},{opportunity:'O2'},{state:'reviewed'},{factRevision:2},{event:'E2'},{fact:'F2'}])
    assert.throws(()=>wah.recordReview(scope,{...reviews[0],...bad}));
  for(const bad of [f.control,{...scope,site:f.siblingSite},{...scope,owner:f.control.owner},{...scope,project:f.control.project}])
    assert.throws(()=>wah.recordReview(bad,reviews[0]));
  assert.deepEqual(wah.snapshot(),prior);
  // Simulate E1's return arriving after E2, and lost acknowledgements.
  for(const r of [...reviews].reverse()){
    assert.equal(wah.recordReview(scope,r),'recorded');
    assert.equal(wah.recordReview(scope,r),'replay');
  }
  const end=wah.snapshot();
  assert.deepEqual(end.reviews.sort((a,b)=>a.factRevision-b.factRevision),reviews);
  assert.deepEqual(end.actual,f.expected);
  assert.deepEqual(end.events,f.events);
  assert.deepEqual(controls.map(s=>s.load()),before);
  console.log(JSON.stringify({reviews,actual:end.actual}));
} finally {
  try {wah.close()} finally {rmSync(root,{recursive:true,force:true})}
}
assert(!existsSync(root));
console.log('Disposable round trip and cleanup passed');
