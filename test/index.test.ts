import assert from 'node:assert/strict';
import test from 'node:test';
import { createReactSignalStore, subscribeStorePath } from '../src/core.js';
import { jsnq } from '../src/jsnq.js';

test('known paths wake only exact values, ancestors and observed replaced descendants',()=>{
 const store=createReactSignalStore({left:{name:'A',other:0},right:{name:'R'}});
 const entries:string[]=[];
 const stops=[
   store.subscribePath!([],()=>entries.push('root')),
   store.subscribePath!(['left'],()=>entries.push('left')),
   store.subscribePath!(['left','name'],()=>entries.push('name')),
   store.subscribePath!(['left','other'],()=>entries.push('other')),
   store.subscribePath!(['right','name'],()=>entries.push('right')),
 ];
 store.setValue(['left','name'],'B');
 assert.deepEqual(entries.splice(0),['root','left','name']);
 store.setValue(['left'],{name:'B',other:1});
 assert.deepEqual(entries.splice(0),['root','left','other']);
 store.setValue(['right','name'],'R');
 assert.deepEqual(entries,[]);
 for(const stop of stops) {stop();stop();}
 assert.equal(store.listenerCount(),0);
 store.setValue(['left','name'],'C');
 assert.deepEqual(entries,[]);
});

test('indexed arrays retain prefix, report shifted/deleted rows and track append length',()=>{
 const store=createReactSignalStore({items:[{id:1},{id:2},{id:3}],other:{id:99}});
 const calls:string[]=[];
 for(const index of [0,1,2,3])store.subscribePath!(['items',index,'id'],()=>calls.push(String(index)));
 store.subscribePath!(['items','length'],()=>calls.push('length'));
 store.subscribePath!(['other'],()=>calls.push('unrelated'));
 const starting=store.getSnapshot();
 store.setValue(['items',3],{id:4});
 assert.deepEqual(calls.splice(0),['3','length']);
 assert.equal(starting.items.length,3);
 store.transaction(d=>{d.items.splice(1,1); d.items[1]!.id=30;});
 assert.deepEqual(calls.splice(0),['1','2','3','length']);
 assert.deepEqual(store.getSnapshot().items.map(row=>row.id),[1,30,4]);
 assert.equal(store.getSnapshot().items[0],starting.items[0]);
 store.transaction(d=>{d.items.reverse();});
 assert.deepEqual(calls.splice(0),['0','2']);
 assert.deepEqual(store.getSnapshot().items.map(row=>row.id),[4,30,1]);
 assert.equal(starting.items[1]!.id,2);
});

test('missing paths are retained across parent deletion/replacement and numeric keys normalize',()=>{
 type State={ dict?:Record<string,{id:number}>; spare:number };
 const store=createReactSignalStore<State>({spare:0});
 const values:unknown[]=[];
 store.subscribePath!(['dict',0,'id'],()=>values.push(store.getSnapshot().dict?.['0']?.id));
 store.setValue(['dict'],{'0':{id:1}});
 store.transaction(d=>{delete d.dict;});
 store.replace({dict:{'0':{id:2}},spare:0});
 store.replace({dict:{'0':{id:2}},spare:1});
 assert.deepEqual(values,[1,undefined,2]);
 assert.throws(()=>store.subscribePath!(['absent','__proto__'],()=>{}),TypeError);
});

test('reentrant updates retain registration order and teardown with no duplicate stale paths',()=>{
 const store=createReactSignalStore({a:0,b:0,c:0});
 const visits:string[]=[];
 let drop=()=>{};
 store.subscribe(()=>{
   const {a,b}=store.getSnapshot();
   visits.push(`global:${a}:${b}`);
   if(a===1 && b===0){drop();store.setValue(['b'],2);}
 });
 drop=store.subscribePath!(['a'],()=>visits.push('removed'));
 store.subscribePath!(['a'],()=>{
   visits.push(`a:${store.getSnapshot().a}`);
   store.setValue(['c'],3);
 });
 store.subscribePath!(['b'],()=>visits.push(`b:${store.getSnapshot().b}`));
 store.subscribePath!(['c'],()=>visits.push(`c:${store.getSnapshot().c}`));
 store.setValue(['a'],1);
 assert.deepEqual(visits,['global:1:0','a:1','global:1:2','b:2','c:3']);
});

test('rollback does not signal, while listener errors do not stop other indexed deliveries',()=>{
 const store=createReactSignalStore({a:0,b:0});
 let observed=0;
 store.subscribePath!(['a'],()=>{throw new Error('test handler');});
 store.subscribePath!(['b'],()=>observed++);
 assert.throws(()=>store.transaction(d=>{d.a=1;d.b=1;throw Error('abort');}),/abort/);
 assert.equal(observed,0);
 assert.deepEqual(store.getSnapshot(),{a:0,b:0});
 assert.throws(()=>store.transaction(d=>{d.a=1;d.b=1;}),AggregateError);
 assert.equal(observed,1);
 assert.deepEqual(store.getSnapshot(),{a:1,b:1});
});

test('arbitrary custom stores still subscribe with an equality check and a fresh snapshot',()=>{
 const native=createReactSignalStore({a:1,b:2});
 const facade={...native,subscribePath:undefined};
 const values:number[]=[];
 const stop=subscribeStorePath(facade,['a'],()=>values.push(native.getSnapshot().a));
 native.setValue(['b'],3);
 native.setValue(['a'],2);
 stop();native.setValue(['a'],3);
 assert.deepEqual(values,[2]);
});

test('live JSNQ branches avoid global subscribe, keep SSR snapshot and survive mutations/unmount',()=>{
 const store=createReactSignalStore({a:{rows:[{id:1,score:1},{id:2,score:2}]},b:0});
 const forbidden=()=>{throw new Error('Unexpected root subscribe');};
 Object.defineProperties(store,{subscribe:{value:forbidden},subscribeSelector:{value:forbidden}});
 const q=jsnq(store,['a','rows']);
 const id=q.where('id','===',2);
 const query=q.$liveQueryOne(id);
 const seen:(number|undefined)[]=[];
 const off=query.subscribe(value=>seen.push(value?.score));
 store.setValue(['b'],1);
 q.$mutate(id,q.update('score',8));
 store.transaction(d=>{d.a.rows.splice(1,1);});
 assert.deepEqual(seen,[8,undefined]);
 assert.equal(query.getServerSnapshot()?.score,2);
 assert.equal(query.getSnapshot(),null);
 off();
 q.$mutate(q.where('id','===',1),q.update('score',7));
 assert.equal(store.listenerCount(),0);
 assert.deepEqual(seen,[8,undefined]);
});

test('indexed delivery agrees with exact global path selection under mixed writes',()=>{
 const store=createReactSignalStore({rows:[{n:0},{n:1},{n:2}],extras:{flag:0}});
 const log1:unknown[]=[],log2:unknown[]=[];
 function watch(path:readonly (string|number)[]){
   const select=(value:unknown)=>path.reduce<unknown>((object,key)=>
     object && typeof object==='object'?(object as Record<string|number,unknown>)[key]:undefined,value);
   const off1=store.subscribePath!(path,()=>log1.push(select(store.getSnapshot())));
   const off2=store.subscribeSelector(select,value=>log2.push(value));
   return ()=>{off1();off2();};
 }
 const permanent=[watch([]),watch(['rows','length']),watch(['rows']),watch(['extras','flag'])];
 let row=watch(['rows',0,'n']);
 let seed=21;
 function next(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;}
 for(let i=1;i<=384;i++){
  const current=store.getSnapshot();
  const pick=next()%current.rows.length;
  switch(next()%7){
   case 0:store.setValue(['rows',pick,'n'],i);break;
   case 1:store.setValue(['rows',current.rows.length],{n:i});break;
   case 2:store.transaction(d=>{d.rows.splice(pick,1,{n:i});d.extras.flag=i;});break;
   case 3:store.transaction(d=>{d.rows.reverse();});break;
   case 4:store.replace({rows:[{n:i},{n:-i}],extras:{flag:i}});break;
   case 5:store.setValue(['extras','flag'],i);break;
   default:row();row=watch(['rows',pick,'n']);
  }
  assert.deepEqual(log1.splice(0),log2.splice(0),`mutation ${i}`);
 }
 row();permanent.forEach(off=>off());assert.equal(store.listenerCount(),0);
});

test('pending path subscriptions see the latest reentrant value once, including a return to baseline', () => {
  const store = createReactSignalStore({n: 0});
  const events: string[] = [];
  store.subscribePath(['n'], () => {
    const n = store.getSnapshot().n;
    events.push('first ' + n);
    if (n === 1) {
      store.state.n = 2;
      store.state.n = 0;
    } else if (n === 3) {
      store.state.n = 4;
      store.state.n = 5;
    }
  });
  store.subscribePath(['n'], () => events.push('last ' + store.getSnapshot().n));
  store.state.n = 1;
  assert.deepEqual(events.splice(0), ['first 1', 'first 0']);
  store.state.n = 3;
  assert.deepEqual(events.splice(0), ['first 3', 'last 5', 'first 5']);
  store.state.n = 6;
  assert.deepEqual(events, ['first 6', 'last 6']);
});

test('global listener membership is fixed per pass and refreshed after subscription changes', () => {
  const store = createReactSignalStore({a: 0, b: 0});
  const events: string[] = [];
  let stop = () => {};
  store.subscribe(() => {
    const {a} = store.getSnapshot();
    events.push('first ' + a);
    if (a === 2) {
      stop();
      stop = store.subscribe(() => events.push('new ' + store.getSnapshot().a));
      store.state.a = 3;
    }
  });
  stop = store.subscribe(() => events.push('old'));
  store.subscribePath(['b'], () => events.push('path'));
  store.state.a = 1;
  store.state.a = 2;
  assert.deepEqual(events.splice(0), ['first 1', 'old', 'first 2', 'first 3', 'new 3']);
  store.state.b = 1;
  assert.deepEqual(events.splice(0), ['first 3', 'path', 'new 3']);
  stop();
  store.state.a = 4;
  assert.deepEqual(events, ['first 4']);
});

test('a failed path iterator cannot leave tentative values in the delivery queue', () => {
  const store = createReactSignalStore({row: {n: 0}, sibling: 0});
  const seen: number[] = [];
  store.subscribePath(['row'], () => seen.push(store.getSnapshot().row.n));
  const path = ['row', 'n'] as const;
  Object.defineProperty(path, Symbol.iterator, {
    value: function* () {
      yield 'row';
      yield 'n';
      throw new Error('incomplete path');
    },
  });
  assert.throws(() => store.setValue(path, 1), /incomplete path/);
  store.state.sibling++;
  assert.deepEqual(seen, []);
  store.state.row.n = 1;
  assert.deepEqual(seen, [1]);
});
