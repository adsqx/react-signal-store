import {performance} from 'node:perf_hooks';
import {createReactSignalStore} from '../src/core.js';

const iterations=50_000,rounds=7,warm=5_000;
function measure(write:'draft'|'path',n:number){
 const store=createReactSignalStore({user:{count:0},idle:{count:1}});
 let sum=0;
 const stop=store.subscribeSelector(s=>s.user.count,value=>{sum+=value;});
 const at=performance.now();
 for(let i=1;i<=n;i++){
  if(write==='path')store.setValue(['user','count'],i);
  else store.transaction(d=>{d.user.count=i;});
 }
 const duration=performance.now()-at;
 stop();
 if(sum!==n*(n+1)/2)throw new Error('Bad checksum');
 return duration;
}
const timings={draft:[] as number[],path:[] as number[]};
measure('draft',warm);measure('path',warm);
for(let i=0;i<rounds;i++){
 const order=i%2===0?['draft','path'] as const:['path','draft'] as const;
 for(const mode of order)timings[mode].push(measure(mode,iterations));
}
const median=(xs:number[])=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)]!;
console.log(JSON.stringify({node:process.version,iterations,warm,rounds,timings_ms:timings,draft_ops_s:Math.round(iterations*1000/median(timings.draft)),path_ops_s:Math.round(iterations*1000/median(timings.path))},null,2));
