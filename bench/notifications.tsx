import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {JSDOM} from 'jsdom';
import {act,useLayoutEffect,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {createReactSignalStore,useStorePath,type Equality,type Immutable} from '../src/index.js';
import {jsnq} from '../src/jsnq.js';

type Counts={ global:number; indexed:number; selector:number };
type Path = readonly (string|number)[];
function instrument<S extends object>(store:ReturnType<typeof createReactSignalStore<S>>,counts:Counts){
 const global=store.subscribe,index=store.subscribePath,selector=store.subscribeSelector;
 Object.defineProperty(store,'subscribe',{value:(callback:()=>void)=>global(()=>{counts.global++;callback();})});
 Object.defineProperty(store,'subscribeSelector',{value:<V,>(select:(state:Immutable<S>)=>V,
   listener:(value:V,previous:V)=>void,equals?:Equality<V>)=>
   selector(state=>{counts.selector++;return select(state);},listener,equals)});
 if(index)Object.defineProperty(store,'subscribePath',{value:(path:Path,callback:()=>void)=>
   index(path,()=>{counts.indexed++;callback();})});
 return store;
}

const rows=128;
const changes=(rows:number)=>Array.from({length:rows},()=>({value:0}));
const real={global:0,indexed:0,selector:0,commits:0,queryCommits:0};
const store=instrument(createReactSignalStore({rows:changes(rows),watch:[{id:1,score:0}]}),real);
const query=jsnq(store,['watch']).$liveQuery();
const window=new JSDOM('<div id="root"></div>').window;
Object.assign(globalThis,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true});
function Row({id}:{id:number}){
 const value=useStorePath(store,['rows',id,'value']);
 useLayoutEffect(()=>{real.commits++;});
 return <span data-id={id}>{value}</span>;
}
function Query(){
 const result=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getServerSnapshot);
 useLayoutEffect(()=>{real.queryCommits++;});
 return <output>{result[0]?.score}</output>;
}
const container=document.getElementById('root')!, root=createRoot(container);
await act(async()=>root.render(<><Query/>{Array.from({length:rows},(_,i)=><Row key={i} id={i}/>)}</>));
Object.assign(real,{global:0,indexed:0,selector:0,commits:0,queryCommits:0});
await act(async()=>store.setValue(['rows',17,'value'],1));
const rowWrite={...real};
assert.equal(container.querySelector('[data-id="17"]')?.textContent,'1');
Object.assign(real,{global:0,indexed:0,selector:0,commits:0,queryCommits:0});
await act(async()=>store.setValue(['watch',0,'score'],1));
const queryWrite={...real};
assert.equal(container.querySelector('output')?.textContent,'1');
await act(async()=>root.unmount());
assert.equal(store.listenerCount(),0);
window.close();

const watchers=1_024,iterations=2_000,rounds=5;
function measure(write:'setValue'|'transaction',n:number){
 const counts={global:0,indexed:0,selector:0};
 const source=instrument(createReactSignalStore({rows:changes(watchers)}),counts);
 let checksum=0;
 const stop=Array.from({length:watchers},(_,i)=>source.subscribePath
  ? source.subscribePath(['rows',i,'value'],()=>{checksum+=source.getSnapshot().rows[i]!.value;})
  : source.subscribeSelector(s=>s.rows[i]!.value,value=>{checksum+=value;}));
 counts.selector=0;
 const started=performance.now();
 for(let i=1;i<=n;i++){
  const row=i%watchers;
  if(write==='setValue')source.setValue(['rows',row,'value'],i);
  else source.transaction(d=>{d.rows[row]!.value=i;});
 }
 const duration=performance.now()-started;
 assert.equal(checksum,n*(n+1)/2);
 stop.forEach(dispose=>dispose());
 assert.equal(source.listenerCount(),0);
 return {...counts,duration_ms:duration};
}
const median=(values:number[])=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]!;
const metrics=(write:Parameters<typeof measure>[0])=>{
 measure(write,300);
 const results=Array.from({length:rounds},()=>measure(write,iterations));
 return {callbacks_per_write:(results[0]!.global+results[0]!.indexed+results[0]!.selector)/iterations,
   median_ms:Number(median(results.map(x=>x.duration_ms)).toFixed(2))};
};
console.log(JSON.stringify({react:{paths:rows,queries:1,rowWrite,queryWrite},watchers,iterations,rounds,
 setValue:metrics('setValue'),transaction:metrics('transaction')},null,2));
