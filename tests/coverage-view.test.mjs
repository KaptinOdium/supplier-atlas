import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {coverageModel, createCoverageView} from '../docs/coverage-view.mjs';

const now = Date.parse('2026-12-11T13:02:00Z'), checkedAt = new Date(now).toISOString();
const country = {name:'Germany',code:'DE',status:'ok',count:0,checkedAt};
const fire = {name:'Fire',code:'fire',status:'ok',count:11,checkedAt};
const tracker = {
  kind:'tracker', name:'Global Incident Tracker', state:'ready', partial:false, checkedAt,
  coverageDetails:{liveStatus:'capped',liveCount:800,uniqueCount:901,generatedAt:checkedAt,countries:[country],categories:[fire]}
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
  assert.equal(model.sources[3].count,901);
  assert.match(model.sources[3].note,/reached its limit/);
  assert.equal(model.countries[0].count,0);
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
test('country and category filters leave the original counts intact and signing out clears private text and input', () => {
  const elements = new Map([...html.matchAll(/id="(coverage[^"]+)"/g)].map(([,id])=>[id,new Element()]));
  const get = name => elements.get('coverage'+name);
  const show = createCoverageView({getElementById:id=>elements.get(id),createElement:()=>new Element()});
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
