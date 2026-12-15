// Fixed in-memory input. No React DOM, IO or network included in these timings.
import assert from 'node:assert/strict';
import { createReactSignalStore } from '../src/core.js';
import { jsnq } from '../src/jsnq.js';

const size=500, iterations=7;
const store=createReactSignalStore({
  board:{rows:Array.from({length:size},(_,id)=>({id,active:id%4===0,points:id}))},
  unrelated:0,
});
const rows=jsnq(store,['board','rows']);
const active=rows.where('active','===',true);
const id=rows.where('id','===',size-1);
const inc=rows.update('points',n=>n+1);
const selected=rows.$liveQueryOne(id);
let observed=0, checksum=0;

function measure(label:string, n:number, run:()=>number){
  const round=()=>{
    const start=performance.now();
    for(let i=0;i<n;i++) checksum+=run();
    return (performance.now()-start)*1000/n;
  };
  round();round();
  const values=Array.from({length:iterations},round).sort((a,b)=>a-b);
  console.log(label, {opsPerRound:n, medianUs:values[3],minUs:values[0],maxUs:values.at(-1)});
}
console.log({node:process.version,size,iterations,warmupRounds:2});
assert.equal(rows.$query(active).length,size/4);
measure('query: 125 matches',1000,()=>rows.$query(active).length);
measure('selector: cached immutable branch',100000,()=>selected.select(store.getSnapshot())!.points);
const release=selected.subscribe((next,previous)=>{
  assert.equal(next!.points,previous!.points+1);
  observed++;
});
measure('sibling write + live selector',5000,()=>{
  store.setValue(['unrelated'],store.getSnapshot().unrelated+1);
  return selected.getSnapshot()!.points;
});
assert.equal(observed,0);
const writes=200;
measure('JSNQ increment + one live selector',writes,()=>{
  rows.$mutate(id,inc);
  return selected.getSnapshot()!.points;
});
release();
assert.equal(observed,writes*(iterations+2));
assert.equal(store.getSnapshot().board.rows[size-1]!.points,size-1+observed);
assert.equal(store.listenerCount(),0);
console.log({observed,checksum});
