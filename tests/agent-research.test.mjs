import test from 'node:test';
import assert from 'node:assert/strict';
import {runResearch as research} from '../supabase/functions/atlas-agent-scan/research.ts';
import {createGdeltGate} from '../supabase/functions/atlas-agent-scan/gdelt.ts';

// Exercise the real spacing logic without sleeping in the test suite.
function runResearch() {
  let time = Date.now();
  return research(createGdeltGate(()=>time, async ms=>{ time+=ms; }));
}

const unavailable = () => new Response(null,{status:503});
const rss = (items='') => new Response('<rss version="2.0"><channel>'+items+'</channel></rss>');

function runtime(t,fetcher,embed,apiKey) {
  for (const key of ['fetch','Supabase','Deno']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>descriptor ? Object.defineProperty(globalThis,key,descriptor) : delete globalThis[key]);
  }
  globalThis.fetch = (url,options) => fetcher(new URL(url),options);
  globalThis.Deno = {env:{get:()=>apiKey}};
  globalThis.Supabase = embed ? {ai:{Session:class {
    async run(text) { return embed(text); }
  }}} : undefined;
}

test('the model selects a public lead; news retries retain dated publisher evidence and separate claims',async t=>{
  const calls=[], today=new Date(Date.now()-3600000);
  const label='Example Beta Circuits', direct='https://example.com/factory-fire';
  const newsItem='<item><title>Example factory fire halts production</title><News:Source>Example Journal</News:Source>'+
    '<link>https://www.bing.com/news/apiclick.aspx?ref=discovery&amp;url='+encodeURIComponent(direct)+'</link>'+
    '<pubDate>'+today.toUTCString()+'</pubDate></item>';
  runtime(t,async (u,options)=>{
    assert.equal(options.redirect,'error'); calls.push(u);
    if (u.hostname==='www.ransomlook.io') return Response.json(['Example Alpha Circuits',label].map(post_title=>({
      post_title,group_name:'Example Group',discovered:today.toISOString(),link:'http://do-not-fetch.onion/private'
    })));
    if (u.hostname==='news.google.com') return rss();
    if (u.hostname==='www.bing.com' && u.searchParams.get('q').includes(label)) return rss(newsItem+newsItem);
    return unavailable();
  },s=>s.startsWith('Prioritize') || s.includes(label) ? [1,0] : [0,1]);
  const r=await runResearch();
  assert.equal(r.model,'supabase/gte-small');
  assert(r.coverage.some(s=>s.id==='bing-news' && s.status==='unavailable'));
  assert(r.coverage.some(s=>s.id==='google-news' && s.status==='ok'));
  assert(r.coverage.some(s=>s.id==='bing-followup' && s.retained===2));
  assert(calls.some(u=>u.searchParams.get('q')?.includes('"'+label+'"')));
  const article=r.reports.filter(row=>row.url===direct);
  assert.equal(article.length,1);
  assert.equal(article[0].publisher,'Example Journal');
  assert.deepEqual(article[0].evidence,[{name:'Example Journal',url:direct,date:new Date(today.toUTCString()).toISOString(),dateBasis:'published'}]);
  const claims=r.reports.filter(row=>row.confirmation==='unverified claim');
  assert.equal(claims.length,2); assert.notEqual(claims[0].url,claims[1].url);
  assert(claims.every(row=>row.seenAt===today.toISOString() && !row.publishedAt));
  assert(!calls.some(u=>u.hostname.endsWith('.onion')));
  assert(!JSON.stringify(r).includes('do-not-fetch'));
});

test('the agent considers all 2,000 tracker rows and keeps the larger byte budget exclusive to the tracker',async t=>{
  const occurred_at = new Date(Date.now()-3600000).toISOString();
  const permalink = 'https://globalincidenttracker.com/incident/2000';
  const incidents = Array(1999).fill({title:'Routine update',occurred_at,description:'x'.repeat(2000)});
  incidents.push({title:'Factory fire halts production',type:'fire',country:'Germany',occurred_at,permalink});
  const payload = JSON.stringify({count:incidents.length,incidents});
  assert.ok(payload.length > 4_000_000 && payload.length < 8_000_000);
  const trackerRequests = [];
  runtime(t,async u=>{
    if (u.hostname==='globalincidenttracker.com') {
      trackerRequests.push(u.href);
      return new Response(payload);
    }
    if (u.hostname==='www.gdacs.org') return new Response(payload);
    if (['www.bing.com','news.google.com'].includes(u.hostname)) return rss();
    return unavailable();
  },()=>[1,0]);
  const result = await runResearch();
  assert.deepEqual(trackerRequests,['https://globalincidenttracker.com/api/incidents.php?format=list&days=1&limit=2000']);
  assert.equal(result.coverage.find(s=>s.id==='incident-tracker').retained,1);
  assert.equal(result.coverage.find(s=>s.id==='gdacs').detail,'Feed exceeds size limit');
  assert.deepEqual(result.reports.map(r=>[r.url,r.category]),[[permalink,'production']]);
});

test('a healthy empty feed still triggers a model-selected topic and a fresh search',async t=>{
  const searches=[],prompts=[];
  runtime(t,async u=>{
    if (u.hostname==='www.bing.com' || u.hostname==='news.google.com') {
      searches.push(u.searchParams.get('q')); return rss();
    }
    return unavailable();
  },s=>{
    prompts.push(s);
    return s.startsWith('Prioritize') || s.startsWith('National strikes') ? [1,0] : [0,1];
  });
  const r=await runResearch();
  assert.deepEqual(r.reports,[]); assert.equal(r.model,'supabase/gte-small');
  assert(prompts.includes('National strikes or freight disruption in ports and rail terminals'));
  assert(searches.some(v=>v.includes('"rail strike"')));
  assert(r.sourcesChecked>0 && r.sourcesFailed.length>0);
});

test('native inference uses at most three short sequential calls across discovery and follow-up', {timeout:2000}, async t=>{
  const prompts=[], now=new Date(Date.now()-3600000), checkedQueries=[];
  let active=0, peak=0;
  runtime(t,async u=>{
    if (u.hostname==='www.ransomlook.io') return Response.json(Array.from({length:24},(_,i)=>({
      post_title:'Example Circuits '+i,group_name:'Example Group',discovered:now.toISOString()
    })));
    if (u.hostname==='www.bing.com') {
      const q=u.searchParams.get('q'); checkedQueries.push(q);
      const topic=q.includes('Example Circuits') ? 'Followup' : 'Discovery';
      return rss(Array.from({length:24},(_,i)=>'<item><title>'+topic+' industrial plant fire '+i+
        '</title><link>https://example.com/'+topic+'/'+i+'</link><pubDate>'+now.toUTCString()+'</pubDate></item>').join(''));
    }
    if (u.hostname==='news.google.com') return rss();
    return unavailable();
  },async s=>{
    prompts.push(s); peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,2)); active--;
    return s.startsWith('Prioritize') || s.includes('Example Circuits') ? [1,0] : [0,1];
  });
  const result=await runResearch();
  assert.equal(prompts.length,3); assert.equal(peak,1);
  assert(prompts.every(s=>s.length<=110 && s.split(/\s+/).length<=15));
  assert(checkedQueries.some(q=>q.includes('Example Circuits')));
  assert(result.reports.some(r=>r.title.startsWith('Followup')));
  assert.equal(result.reports.length,10);
});

test('the configured chat model chooses an allowlisted search without sharing its credential with sources',async t=>{
  let ran=false;
  runtime(t,async (u,init)=>{
    if (u.hostname==='api.openai.com') {
      const request=JSON.parse(init.body);
      assert.equal(request.tool_choice.function.name,'prioritize_public_search');
      assert.equal(init.headers.Authorization,'Bearer test-only');
      ran=true;
      return Response.json({choices:[{message:{tool_calls:[{function:{
        name:'prioritize_public_search',arguments:'{"ranked":[2,1,0],"followUp":2}'
      }}]}}]});
    }
    assert.equal(init.headers?.Authorization,undefined);
    if (['news.google.com','www.bing.com'].includes(u.hostname)) return rss();
    return unavailable();
  },null,'test-only');
  assert.equal((await runResearch()).model,'openai/gpt-4.1-mini');
  assert(ran);
});

test('total source failure and model failure each reject the scan',async t=>{
  let healthy=false;
  runtime(t,async u=>healthy && u.hostname==='www.bing.com' ? rss() : unavailable());
  await assert.rejects(runResearch(),/All public discovery sources/);
  healthy=true;
  await assert.rejects(runResearch(),/Hosted AI unavailable/);
});

test('the dedicated S&P index search retains recent direct operational headlines with their date basis', async t=>{
  const date = new Date(Date.now()-3600000).toISOString();
  const path = '/market-intelligence/en/news-insights/research/2026/11/';
  const direct = 'https://www.spglobal.com'+path+'export-ban';
  const title = 'Government bans semiconductor exports';
  const urls = [];
  runtime(t,async u=>{
    urls.push(u);
    if (u.hostname==='api.gdeltproject.org' && !u.searchParams.get('query')?.includes('domain:spglobal.com')) {
      return Response.json({articles:[]});
    }
    if (u.hostname==='api.gdeltproject.org' && u.searchParams.get('query')?.includes('domain:spglobal.com')) {
      return Response.json({articles:[
        {title,url:direct,seendate:date},
        {title,url:'https://spglobal.com.example.com'+path+'impostor',seendate:date},
        {title,url:'https://www.spglobal.com/marketing/export-ban',seendate:date},
        {title:'Monthly geopolitical risk outlook',url:direct+'-outlook',seendate:date},
        {title:'Government lifts export restrictions',url:direct+'-lifted',seendate:date},
        {title:'Could the government ban exports?',url:direct+'-question',seendate:date},
        {title:'New proposal blocks metal exports',url:direct+'-proposal',seendate:date},
        {title,url:direct+'-old',seendate:new Date(Date.now()-5*86400000).toISOString()},
      ]});
    }
    return unavailable();
  },()=>[1,0]);
  const result = await runResearch();
  assert.equal(result.coverage.find(s=>s.id==='spglobal-public').retained,1);
  assert.deepEqual(result.reports.map(r=>[r.url,r.publisher,r.dateBasis,r.seenAt,r.category]),
    [[direct,'S&P Global','first-seen',date,'logistics']]);
  assert(!urls.some(url=>url.hostname.endsWith('spglobal.com') || url.hostname==='raw.githubusercontent.com'));
});

test('S&P fallback uses the actual recent successful publisher-specific check in the saved index',async t=>{
  const date = new Date(Date.now()-7200000).toISOString();
  const old = new Date(Date.now()-5*86400000).toISOString();
  const url = 'https://www.spglobal.com/energy/en/news-research/latest-news/metals/export-ban';
  const report = {sourceId:'spglobal-public',title:'Border restrictions delay steel shipments',url,publishedAt:date};
  let coverage = [];
  runtime(t,async u=>{
    if (u.hostname==='raw.githubusercontent.com') return Response.json({
      version:1,generatedAt:date,coverage,reports:[report,{...report,sourceId:'gdelt',url:url+'-other'}]
    });
    if (u.hostname==='api.gdeltproject.org' && !u.searchParams.get('query')?.includes('domain:spglobal.com')) {
      return Response.json({articles:[]});
    }
    if (u.hostname==='www.bing.com') return rss();
    return unavailable();
  },()=>[1,0]);
  for (const candidate of [
    {id:'gdelt',status:'ok',checkedAt:date},
    {id:'spglobal-public',status:'unavailable',checkedAt:date},
    {id:'spglobal-public',status:'ok',checkedAt:old}
  ]) {
    coverage = [candidate];
    const result = await runResearch();
    assert.equal(result.coverage.find(s=>s.id==='spglobal-snapshot').status,'unavailable');
    assert.deepEqual(result.reports,[]);
  }
  coverage = [{id:'spglobal-public',status:'ok',checkedAt:date}];
  const result = await runResearch();
  assert.equal(result.coverage.find(s=>s.id==='spglobal-public').status,'unavailable');
  assert.equal(result.coverage.find(s=>s.id==='spglobal-snapshot').checkedAt,date);
  assert.deepEqual(result.reports.map(r=>[r.url,r.sourceId,r.publishedAt]),[[url,'spglobal-public',date]]);
});

test('one long 429 pauses all DOC searches, shares a dated archive and never retries a model call',async t=>{
  const date = new Date(Date.now()-7200000).toISOString();
  const old = new Date(Date.now()-4*86400000).toISOString();
  const good = {sourceId:'gdelt',title:'Factory fire halts production',url:'https://example.com/closure',publishedAt:date};
  let doc=0, archives=0, ai=0;
  runtime(t,async u=>{
    if (u.hostname==='api.gdeltproject.org') {
      doc++;
      return new Response(null,{status:429,headers:{'Retry-After':'3600'}});
    }
    if (u.hostname==='raw.githubusercontent.com') {
      archives++;
      return Response.json({version:1,generatedAt:date,coverage:['gdelt','spglobal-public'].map(id=>({
        id,status:'ok',checkedAt:date
      })),reports:[good,{...good,title:'Old factory fire',publishedAt:old,url:good.url+'-old'},
        {...good,title:'Plant shutdown',url:'javascript:alert(1)'},{...good,sourceId:'other',url:good.url+'-other'}]});
    }
    if (['www.bing.com','news.google.com'].includes(u.hostname)) return rss();
    if (u.hostname==='api.openai.com') {
      ai++;
      return Response.json({choices:[{message:{tool_calls:[{function:{
        name:'prioritize_public_search',arguments:'{"ranked":[0],"followUp":0}'
      }}]}}]});
    }
    return unavailable();
  },null,'test-only');
  const result=await runResearch();
  const byId=Object.fromEntries(result.coverage.map(c=>[c.id,c]));
  assert.deepEqual([doc,archives,ai],[1,1,1]);
  assert.equal(byId['spglobal-public'].detail,'HTTP 429');
  assert.equal(byId['gdelt-doc'].detail,'GDELT cooldown');
  assert.equal(byId['spglobal-snapshot'].retained,0);
  assert.equal(byId['spglobal-snapshot'].backupFor,'spglobal-public');
  assert.equal(byId['gdelt-snapshot'].backupFor,'gdelt-doc');
  assert.equal(byId['gdelt-snapshot'].checkedAt,date);
  assert.equal(byId['gdelt-snapshot'].retained,1);
  assert.deepEqual(result.reports.map(r=>[r.url,r.publishedAt,r.dateBasis]),[[good.url,date,'published']]);
});

test('world news rejects stale or incomplete archives and keeps timeout diagnostics safe',async t=>{
  const date=new Date(Date.now()-3600000).toISOString(), old=new Date(Date.now()-80*3600000).toISOString();
  const valid={id:'gdelt',status:'ok',checkedAt:date};
  let source, generatedAt, calls;
  runtime(t,async u=>{
    if (u.hostname==='api.gdeltproject.org') {
      if (u.searchParams.get('query').includes('domain:spglobal.com')) return Response.json({articles:[]});
      calls++;
      throw new DOMException('secret diagnostic','TimeoutError');
    }
    if (u.hostname==='raw.githubusercontent.com') return Response.json({
      version:1,generatedAt,coverage:[source],reports:[{sourceId:'gdelt',title:'Industrial fire shuts factory',url:'https://example.com',publishedAt:date}]
    });
    if (['www.bing.com','news.google.com'].includes(u.hostname)) return rss();
    return unavailable();
  },()=>[1,0]);
  for ([source,generatedAt] of [[valid,old],[{...valid,checkedAt:old},date],[{...valid,status:'failed'},date],
    [{...valid,id:'spglobal-public'},date]]) {
    calls=0;
    const result=await runResearch();
    assert.equal(calls,2);
    assert.equal(result.coverage.find(s=>s.id==='gdelt-doc').detail,'Request timed out');
    assert.equal(result.coverage.find(s=>s.id==='gdelt-snapshot').status,'unavailable');
    assert.deepEqual(result.reports,[]);
    assert(!JSON.stringify(result).includes('secret diagnostic'));
  }
});

test('recovered searches each have one live coverage row and skip the archive',async t=>{
  let calls=0,archives=0;
  runtime(t,async u=>{
    if (u.hostname==='api.gdeltproject.org') {
      calls++;
      if (calls===1) return new Response(null,{status:429, headers:{'Retry-After':'7'}});
      if (calls===3) throw new TypeError('connection failed');
      return Response.json({articles:[]});
    }
    if (u.hostname==='raw.githubusercontent.com') archives++;
    if (['www.bing.com','news.google.com'].includes(u.hostname)) return rss();
    return unavailable();
  },()=>[1,0]);
  const result=await runResearch();
  assert.deepEqual([calls,archives],[4,0]);
  for (const id of ['spglobal-public','gdelt-doc']) {
    assert.deepEqual(result.coverage.filter(c=>c.id===id).map(c=>c.status),['ok']);
  }
});
