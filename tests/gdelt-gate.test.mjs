import test from 'node:test';
import assert from 'node:assert/strict';
import {createGdeltGate, FeedHttpError} from '../supabase/functions/atlas-agent-scan/gdelt.ts';

function fakeClock() {
  const start = Date.UTC(2026,11,12);
  let time = start;
  const gate = createGdeltGate(()=>time, async ms=>{ time+=ms; });
  return {gate,start,elapsed:()=>time-start};
}

test('GDELT respects both Retry-After formats and the minimum interval before the next search',async()=>{
  for (const [header,wait] of [['8',8000],['1',6000],['Sat, 12 Dec 2026 00:00:12 GMT',12000],[null,10000]]) {
    const {gate,start,elapsed}=fakeClock();
    const reads=[];
    async function read() {
      reads.push(elapsed());
      if (reads.length===1) throw new FeedHttpError(429,header);
      return 'ok';
    }
    assert.equal(await gate(read,start+30000),'ok');
    await gate(read,start+30000);
    assert.deepEqual(reads,[0,wait,wait+6000]);
  }
});

test('a provider cooldown survives the scan, skips long waits and permits later checks',async()=>{
  const {gate,start,elapsed}=fakeClock();
  let reads=0;
  const read=async()=>{ if (++reads===1) throw new FeedHttpError(503,'80'); return 42; };
  await assert.rejects(gate(read,start+30000),/HTTP 503/);
  await assert.rejects(gate(read,start+65000),/cooldown/);
  assert.equal(reads,1);
  assert.equal(elapsed(),0);
  assert.equal(await gate(read,start+90000),42);
  assert.equal(elapsed(),80000);
});

test('retries are bounded, skip permanent failures and leave time for other work',async()=>{
  for (const [failure,expected] of [[new TypeError(),2],[new FeedHttpError(500,null),2],
    [new FeedHttpError(404,null),1],[new Error('Invalid JSON feed'),1]]) {
    const {gate,start}=fakeClock();
    let reads=0;
    const read=async()=>{reads++; throw failure;};
    await assert.rejects(gate(read,start+30000),failure);
    assert.equal(reads,expected);
    await assert.rejects(gate(read,start+1000),/cooldown|Time budget/);
    assert.equal(reads,expected);
  }
});

test('concurrent requests on one worker cannot bypass a pending check',async()=>{
  const {gate,start}=fakeClock();
  const first=gate(async()=>1,start+30000);
  await assert.rejects(gate(async()=>2,start+30000),/GDELT busy/);
  assert.equal(await first,1);
});
