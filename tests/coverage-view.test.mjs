import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {coverageModel, createCoverageView} from '../docs/coverage-view.mjs';

const now = Date.parse('2026-12-11T13:02:00Z'), checkedAt = new Date(now).toISOString();
const country = {name:'Germany',code:'DE',status:'ok',count:0,checkedAt};
const fire = {name:'Fire',code:'fire',status:'ok',count:11,checkedAt};
const tracker = {
  kind:'tracker', name:'Global Incident Tracker', state:'ready', partial:false, checkedAt,
  coverageDetails:{liveStatus:'capped',liveCount:2000,liveUniqueCount:1999,uniqueCount:2351,generatedAt:checkedAt,countries:[country],categories:[fire]}
};
const agent = {kind:'agent',name:'Agent scan',state:'ready',checkedAt,partial:false,note:'Saved agent reports'};
const register = {kind:'register',name:'Project register',state:'ready',date:'2026-12-10',note:'Private review'};
const news = {kind:'industry',name:'Industry reports',state:'ready',checkedAt,sources:[{name:'Press',status:'ok',checkedAt}]};
const gdacs = {kind:'gdacs',name:'GDACS',state:'ready',checkedAt};
const checks = (...runs) => coverageModel(runs,false,now);

test('completed checks count public feeds separately from agent and register, even if the worldwide sample hit its limit', () => {
  const model = checks(agent,register,news,tracker,gdacs);
  assert.equal(model.state,'ok');
  assert.deepEqual(model.feeds.map(row=>row.kind),['industry','tracker','gdacs']);
  assert.equal(model.sources[1].status,'saved');
  assert.equal(model.sources[3].count,2351);
  assert.match(model.sources[3].note,/Country and category checks complete/);
  assert.match(model.sources[3].note,/Worldwide sample · 1,999 records. Targeted checks added 352 more/);
  assert.equal(model.countries[0].count,0);
});

test('tracker summaries count the actual gaps for supplier countries and categories separately', () => {
  const coverageDetails = {...tracker.coverageDetails,
    countries:[country,...['pending','failed','pending','unknown'].map(status=>({status}))],
    categories:[fire,...['stale','capped','pending'].map(status=>({status}))]};
  const row = checks({...tracker,coverageDetails}).sources[0];
  assert.equal(row.status,'partial');
  assert.match(row.note,/Supplier countries · 2 pending, 1 unavailable, 1 unresolved/);
  assert.match(row.note,/Categories · 1 pending, 1 out of date, 1 at limit/);
  assert.doesNotMatch(row.note,/checks complete/);
});

const sp = {id:'spglobal-public',name:'S&P Global',status:'unavailable',detail:'HTTP 429',checkedAt};
const gdelt = {id:'gdelt-doc',name:'GDELT worldwide news',status:'unavailable',detail:'Request timed out',checkedAt};
const sample = {id:'gdelt-snapshot',name:'GDELT scheduled sample',backupFor:'gdelt-doc',
  status:'ok',retained:15,checkedAt:'2026-12-10T18:24:00Z'};
const olderSP = {id:'spglobal-snapshot',name:'S&P Global scheduled sample',status:'ok',
  retained:0,checkedAt:'2026-12-10T20:51:00Z'};
const agentRow = (...sources) => checks({...agent,partial:true,sources}).sources[0];

test('only named current archive pairs can explain a failed live search, including earlier S&P scans', () => {
  assert.equal(agentRow(sp,olderSP).status,'backup');
  assert.equal(agentRow(sp,{...olderSP,backupFor:'spglobal-public'}).status,'backup');
  assert.equal(agentRow(gdelt,sample).status,'backup');
  assert.equal(agentRow(gdelt,olderSP).status,'partial');
  assert.equal(agentRow(sp,sample).status,'partial');
  assert.equal(agentRow(sp,{...olderSP,backupFor:'gdelt-doc'}).status,'partial');
  assert.equal(agentRow({...gdelt,id:'gdelt-followup'},sample).status,'partial');
  for (const change of [{status:'unavailable'},{backupFor:undefined},{backupFor:'spglobal-public'},
    {id:'unrelated'},{checkedAt:'bad'},{checkedAt:new Date(now+1000).toISOString()},
    {checkedAt:new Date(now-72*3600000-1).toISOString()}]) {
    assert.equal(agentRow(gdelt,{...sample,...change}).status,'partial');
  }
  assert.equal(agentRow(gdelt,{...sample,checkedAt:new Date(now-72*3600000).toISOString()}).status,'backup');
});

test('other failures, old scans and failed refreshes take precedence over a successful backup', () => {
  const run = {...agent,sources:[sp,olderSP,gdelt,sample],partial:true};
  assert.equal(checks(run).state,'partial');
  assert.equal(checks(run).sources[0].status,'backup');
  const mixed = agentRow(...run.sources,{id:'missing',name:'Another source',status:'unavailable'});
  assert.equal(mixed.status,'partial');
  assert.match(mixed.note,/2 of 3 unavailable checks/);
  assert.equal(checks({...run,failureCount:3}).sources[0].status,'partial');
  assert.equal(checks({...run,refreshFailed:true}).sources[0].status,'partial');
  assert.equal(checks({...run,checkedAt:'2026-12-10T11:00:00Z'}).sources[0].status,'stale');
});

test('empty scans, unavailable subfeeds and gaps in scheduled queries are distinct from successful zero-record checks', () => {
  assert.equal(coverageModel([tracker],true,now).state,'loading');
  assert.equal(checks({...agent,state:'empty'}).state,'failed');
  assert.equal(checks(news,{...agent,state:'empty'}).state,'partial');
  assert.equal(checks({...news,sources:[{name:'Press',status:'unavailable'}]}).state,'partial');
  assert.equal(checks({...gdacs,note:'3 footprint requests failed.'}).state,'partial');
  assert.equal(checks({...gdacs,partial:true}).state,'partial');
  assert.equal(checks({...agent,checkedAt:'2026-12-10T10:00:00Z'}).sources[0].status,'stale');
  for (const status of ['unknown','capped','pending','failed','stale']) {
    const coverageDetails = {...tracker.coverageDetails,countries:[{...country,status}]};
    assert.equal(checks({...tracker,coverageDetails}).state,'partial');
  }
  const coverageDetails = {...tracker.coverageDetails,categories:[{...fire,status:'failed'}]};
  assert.equal(checks({...tracker,coverageDetails}).state,'partial');
  assert.equal(checks({...tracker,coverageDetails:undefined}).state,'partial');
});

const html = await readFile(new URL('../docs/index.html',import.meta.url),'utf8');
class Element {
  constructor(){this.textContent='';this.value='';this.attrs={};this.children=[];}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;}
  setAttribute(name,value){this.attrs[name]=value;}
}
const text = node => [node.textContent,...node.children.map(text)].join(' ');
function view() {
  const elements = new Map([...html.matchAll(/id="(coverage[^"]+)"/g)].map(([,id])=>[id,new Element()]));
  const get = name => elements.get('coverage'+name);
  const show = createCoverageView({getElementById:id=>elements.get(id),createElement:()=>new Element()});
  return {get,show};
}

test('gaps include backup detail with the original archive times, zero-count sample and live errors', () => {
  const {get,show} = view();
  show(checks(tracker,{...agent,sources:[sp,gdelt,sample,olderSP],partial:true}));
  get('Gaps').checked=true;get('Gaps').onchange();
  assert.equal(get('Rows').children.length,1);
  const row=get('Rows').children[0];
  assert.equal(row.attrs['data-gap'],'true');
  assert.match(text(row),/Backup active/);
  assert.match(text(row),/GDELT scheduled sample · Scheduled backup · 10 Dec, 19:24 · 15 eligible reports/);
  assert.match(text(row),/S&P Global scheduled sample · Scheduled backup · 10 Dec, 21:51 · 0 eligible reports/);
  assert.match(text(row),/S&P Global · Unavailable · .*HTTP 429/);
  assert.match(text(row),/GDELT worldwide news · Unavailable · .*Request timed out/);
  assert.equal(get('State').textContent,'Gaps found');
  show(checks(tracker,{...agent,sources:[{...sp,status:'ok'},{...gdelt,status:'ok'}]}));
  assert.equal(get('Rows').children.length,0);
  assert.equal(get('State').textContent,'Checks complete');
});

test('country and category filters leave the original counts intact and signing out clears private text and input', () => {
  const {get,show} = view();
  const unresolved = {name:'Unknown private country',status:'unknown',checkedAt:null,count:0};
  show(checks({...tracker,coverageDetails:{...tracker.coverageDetails,countries:[country,unresolved]}}));
  assert.match(text(get('Summary')),/1\/2\s+countries/);
  get('Countries').onclick();
  assert.equal(get('Rows').children.length,2);
  assert.equal(get('Rows').children[0].attrs['data-status'],'unknown');
  get('Gaps').checked=true;get('Gaps').onchange();
  assert.equal(get('Rows').children.length,1);
  assert.match(text(get('Rows')),/Unknown private country/);
  get('Gaps').checked=false;get('Gaps').onchange();
  get('Search').value='de';get('Search').oninput();
  assert.deepEqual(get('Rows').children.map(row=>row.attrs['data-code']),['DE']);
  get('Categories').onclick();
  assert.match(text(get('Rows')),/Fire/);
  assert.match(text(get('Summary')),/1\/2\s+countries/);
  get('Countries').onclick();get('Search').value='private';get('Search').oninput();
  show(null);
  assert.equal(get('Panel').hidden,true);
  assert.equal(get('Search').value,'');
  assert.equal(text(get('Rows')),'');
  assert.equal(text(get('Summary')),'');
  assert.equal(get('Note').textContent,'');
});
