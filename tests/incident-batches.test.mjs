import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadHazardLeads,hazardSourceURL} from '../docs/screen-hazards.mjs';
import {snapshotURL,scopeURL} from '../docs/incident-batches.mjs';

const now = Date.parse('2026-12-11T01:15:00Z');
const earlier = new Date(now - 2*3600000).toISOString();
const scope = {countries:['DE','CZ','GB'],types:['fire']};
const suppliers = [{id:'s1',name:'Private Works',country:'Germany',city:'Munich',duns:'000010001'}];
const row = {id:'123', type:'fire', source:'local', title:'Factory fire in Munich',country:'Germany',country_code:'DE',
  occurred_at:'2026-12-10 23:00:00',permalink:'https://globalincidenttracker.com/incident/item-123'};
const query = {country:'DE',type:'',status:'ok',count:1,ids:['123'],checkedAt:earlier,attemptedAt:earlier};
const batch = {version:1,generatedAt:earlier,queries:[query,{...query,country:'',type:'fire'}],incidents:[row]};
const live = {count:0,incidents:[]};
function provider(config={}) {
  const values = {[scopeURL]:scope,[snapshotURL]:batch,[hazardSourceURL]:live,...config};
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    return {ok:!!values[url],json:async()=>structuredClone(values[url])};
  };
  return {values,calls,fetcher};
}
const screen = (f, list=suppliers, options={})=>loadHazardLeads(list,{fetcher:f.fetcher,now,...options});

test('one public request set serves different registers, with no supplier-based lookup',async()=>{
  const f=provider();
  const result=await screen(f);
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].event.lastChecked,'2026-12-10');
  assert.equal(result.partial,false);
  assert.equal(result.coverageDetails.countries[0].code,'DE');
  const next=await screen(f,[{...suppliers[0],country:'Czech Republic'}]);
  assert.equal(next.coverageDetails.countries[0].code,'CZ');
  assert.equal(next.coverageDetails.countries[0].status,'pending');
  assert.equal(next.matches.length,0);
  assert.deepEqual(f.calls.map(c=>c.url),[hazardSourceURL,scopeURL,snapshotURL]);
  for(const {url,options} of f.calls) {
    assert.doesNotMatch(url,/country=|Munich|000010001|Private/);
    assert.equal(options.method,'GET');assert.equal(options.body,undefined);
    assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
  }
});

test('merges numeric and string IDs across one-day, country and type checks',async()=>{
  const f=provider({[hazardSourceURL]:{count:800,incidents:[{...row,id:123}]}});
  const result=await screen(f);
  assert.equal(result.coverageDetails.uniqueCount,1);
  assert.equal(result.coverageDetails.liveStatus,'capped');
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].event.lastChecked,'2026-12-11');
  assert.equal(result.partial,false);
});

test('the full worldwide sample is screened through its final row and augmented with unique country records',async()=>{
  assert.equal(new URL(hazardSourceURL).searchParams.get('limit'),'2000');
  const incidents=Array.from({length:2000},(_,i)=>({...row,id:5000+i,title:'Factory fire in Berlin'}));
  incidents[1999].title='Factory fire in Munich';
  const result=await screen(provider({[hazardSourceURL]:{count:2000,incidents}}));
  assert.equal(result.coverageDetails.liveStatus,'capped');
  assert.equal(result.coverageDetails.liveUniqueCount,2000);
  assert.equal(result.coverageDetails.uniqueCount,2001);
  assert.deepEqual(result.matches.map(m=>m.event.id).sort(),['git-123','git-6999']);
  assert.equal(result.partial,false);
  const shorter=await screen(provider({[hazardSourceURL]:{count:1200,incidents:incidents.slice(0,1200)}}));
  assert.equal(shorter.coverageDetails.liveStatus,'ok');
  assert.equal(shorter.coverageDetails.uniqueCount,1201);
});

test('stale, capped, failed, unresolved, pending and verified empty are different outcomes',async()=>{
  for(const [expected,attrs] of [
    ['stale',{checkedAt:new Date(now-7*3600000).toISOString()}],
    ['capped',{count:800}],['failed',{status:'failed',error:'HTTP 503'}],
    ['pending',{status:'pending',checkedAt:null,attemptedAt:null,ids:[],count:0}],
    ['ok',{count:0,ids:[]}],['failed',{ids:['missing']}],['failed',{checkedAt:'invalid'}],
  ]) {
    const changed={...batch,queries:[{...query,...attrs},batch.queries[1]]};
    const result=await screen(provider({[snapshotURL]:changed}));
    assert.equal(result.coverageDetails.countries[0].status,expected);
    assert.equal(result.partial,expected!=='ok');
  }
  const f=provider();
  const countries=(await screen(f,['unknown','UK','DE','Germany',''].map(country=>({country})))).coverageDetails.countries;
  assert.equal(countries.length,4);
  assert.equal(countries.filter(c=>c.status==='unknown').length,2);
  assert.equal(countries.filter(c=>c.code==='DE').length,1);
  assert.equal(countries.filter(c=>c.code==='GB').length,1);
});

test('a failed refresh preserves usable saved evidence and marks the gap until a new successful check',async()=>{
  const f=provider();
  await screen(f);
  f.values[snapshotURL]=null;
  const failed=await screen(f,suppliers,{force:true});
  assert.equal(failed.partial,true);
  assert.equal(failed.matches[0].event.lastChecked,'2026-12-10');
  assert.equal(failed.coverageDetails.countries[0].status,'failed');
  f.values[snapshotURL]=batch;
  assert.equal((await screen(f,suppliers,{force:true})).partial,false);
  f.values[hazardSourceURL]=null;
  const offline=await screen(f,suppliers,{force:true});
  assert.equal(offline.partial,true);
  assert.equal(offline.coverageDetails.liveStatus,'failed');
  assert.equal(offline.matches.length,1);
  const none=provider({[hazardSourceURL]:null,[snapshotURL]:null});
  await assert.rejects(screen(none),error=>error.coverageDetails?.countries[0].status==='failed');
});

test('only attributed, recent, referenced public records can yield supplier leads',async()=>{
  for(const invalid of [{permalink:'https://example.com/incident/123'}, {occurred_at:'2026-12-07 02:00:00'},
    {id:'779'}, {title:123}, {country_code:'CZ',country:'Czechia'}]){
    const f=provider({[snapshotURL]:{...batch,incidents:[{...row,...invalid}]}});
    assert.equal((await screen(f)).matches.length,0);
  }
  const scope=JSON.parse(await readFile(new URL('../docs/data/incident-scope.json',import.meta.url)));
  const result=await screen(provider({[scopeURL]:scope}));
  assert.deepEqual(result.coverageDetails.categories.map(c=>c.code),scope.types);
  assert.equal(result.coverageDetails.categories.length,23);
});
