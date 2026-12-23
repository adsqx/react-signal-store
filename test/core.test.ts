import assert from 'node:assert/strict';
import test from 'node:test';
import {createReactSignalStore,readPath} from '../src/core.js';

test('immutable root and unchanged branches; external values remain unfrozen',()=>{
 const initial={user:{name:'Ada'},cart:[{count:1}]};
 const store=createReactSignalStore(initial);
 const before=store.getSnapshot();
 initial.cart[0]!.count=22;
 assert.equal(before.cart[0]!.count,1);
 assert.equal(store.getSnapshot(),before);
 assert.equal(store.getServerSnapshot(),before);
 const ext={name:'Lu'};
 store.setValue(['user'],ext);
 ext.name='Changed';
 assert.equal(store.getSnapshot().user.name,'Lu');
 assert.equal(Object.isFrozen(ext),false);
 assert.equal(Object.isFrozen(store.getSnapshot().user),true);
 assert.equal(store.getSnapshot().cart,before.cart);
 assert.equal(store.getServerSnapshot(),before);
});

test('batch is atomic, nested commits notify once, no-op keeps pointer',()=>{
 const store=createReactSignalStore({left:0,right:0});
 const before=store.getSnapshot(),values:unknown[]=[];
 const off=store.subscribe(()=>values.push(store.getSnapshot()));
 store.batch(d=>{
   d.left=2;
   store.setValue(['right'],4);
   assert.equal(store.getSnapshot(),before);
   assert.equal(d.right,4);
 });
 assert.deepEqual(values,[{left:2,right:4}]);
 const after=store.getSnapshot();
 store.batch(d=>{d.left=2;});
 assert.equal(store.getSnapshot(),after);
 assert.equal(values.length,1);
 off();off();
 assert.equal(store.listenerCount(),0);
});

test('nested failure, async callback and invalid state roll back completely',()=>{
 const s=createReactSignalStore({n:1,o:{n:2}});
 const before=s.getSnapshot();let calls=0;
 s.subscribe(()=>calls++);
 assert.throws(()=>s.batch(d=>{d.n=7;try{s.batch(x=>{x.o.n=6;throw Error('test');});}catch{}}),/rolled back/);
 assert.throws(()=>s.batch(async d=>{d.n=8;await Promise.resolve();d.n=6;}),/synchronous/);
 assert.throws(()=>s.batch(d=>{d.o.n=NaN;}),/finite/);
 assert.equal(s.getSnapshot(),before);assert.equal(calls,0);
 assert.throws(()=>s.replace(JSON.parse('{"__proto__":{"bad":1}}')),/Unsafe/);
 assert.throws(()=>readPath({},['constructor','prototype']),/Unsafe/);
 const cycle: Record<string,unknown>={};cycle.self=cycle;
 assert.throws(()=>createReactSignalStore(cycle),/Cyclic/);
 let getterCalled=false;
 assert.throws(()=>createReactSignalStore({get a(){getterCalled=true;return 0;}}),/data properties/);
 assert.equal(getterCalled,false);
});

test('selector observes nested and array index changes, not unrelated data',()=>{
 const s=createReactSignalStore({people:[{name:'Ada'},{name:'Lu'}], counter:0});
 const out:string[][]=[];
 const off=s.subscribeSelector(x=>x.people[0]!.name,(next,prev)=>out.push([next,prev]));
 s.setValue(['counter'],1);
 s.setValue(['people',1,'name'],'Grace');
 s.batch(d=>{d.people.reverse();});
 s.setValue(['people',0,'name'],'Hanna');
 assert.deepEqual(out,[['Grace','Ada'],['Hanna','Grace']]);
 off();
});

test('subscriptions are idempotent and safe under reentrant writes',()=>{
 const s=createReactSignalStore({n:0});let calls=0;
 function add(){calls++;}
 const a=s.subscribe(add),b=s.subscribe(add);
 a();a();s.setValue(['n'],1);assert.equal(calls,1);b();
 const seen:number[]=[];
 const one=s.subscribe(()=>{if(s.getSnapshot().n===2)s.setValue(['n'],3);});
 const two=s.subscribeSelector(x=>x.n,(x)=>seen.push(x));
 s.setValue(['n'],2);
 assert.deepEqual(seen,[3]);one();two();
 assert.equal(s.listenerCount(),0);
 let good=false;
 const bad=s.subscribe(()=>{throw Error('downstream');});s.subscribe(()=>{good=true;});
 assert.throws(()=>s.setValue(['n'],4),/committed/);
 assert.equal(good,true);assert.equal(s.getSnapshot().n,4);bad();
});

test('single-path fast writes match the draft transaction and retain no-op identity',()=>{
 const initial={list:[{v:1}], user:{name:'Ada',score:2}};
 const direct=createReactSignalStore(initial), drafted=createReactSignalStore(initial);
 const old=direct.getSnapshot(), previousUser=old.user;
 direct.setValue(['user','score'],2);
 assert.equal(direct.getSnapshot(),old);
 direct.setValue(['list',1],{v:2});
 drafted.transaction(d=>{d.list.push({v:2});});
 assert.deepEqual(direct.getSnapshot(),drafted.getSnapshot());
 assert.equal(direct.getSnapshot().user,previousUser);
 assert.throws(()=>direct.setValue(['list',3],{v:3}),/index/);
 assert.throws(()=>direct.setValue(['list',2,'v'],3),/parent/);
 assert.equal(direct.getSnapshot().list.length,2);
});

test('nested setValue detaches new subtrees before draft edits, including rollback',()=>{
 const state=createReactSignalStore({group:{items:[{n:1}]}});
 const ext={items:[{n:2}]};
 const before=state.getSnapshot();
 assert.throws(()=>state.batch(d=>{
   state.setValue(['group'],ext);
   d.group.items[0]!.n=5;
   throw Error('abort');
 }),/abort/);
 assert.equal(state.getSnapshot(),before);
 assert.equal(ext.items[0]!.n,2);
 state.transaction(d=>{
   state.setValue(['group'],ext);
   state.setValue(['group','items',0,'n'],6);
   d.group.items.push({n:3});
 });
 assert.deepEqual(ext,{items:[{n:2}]});
 assert.deepEqual(state.getSnapshot().group,{items:[{n:6},{n:3}]});
 assert.ok(Object.isFrozen(state.getSnapshot().group.items[0]));
});

test('setValue inside a transaction rejects invalid data before commit',()=>{
 const state=createReactSignalStore({n:0, row:{v:1}});
 let touched=false;
 const bad={get v(){touched=true; return 42;}};
 assert.throws(()=>state.batch(d=>{
   d.n=4;
   try{state.setValue(['row'],bad);}catch{}
 }),/rolled back/);
 assert.equal(touched,false);
 assert.equal(state.getSnapshot().n,0);
});

test('snapshot ownership stays private, store-local and limited to validated copies', () => {
  type State = {rows: readonly {n: number}[]};
  const store = createReactSignalStore<State>({rows: [{n: 1}]});
  const first = store.getSnapshot();
  store.state.rows[0]!.n = 2;
  const second = store.getSnapshot();
  store.batch(d => { d.rows[0]!.n = 3; });
  const third = store.getSnapshot();

  for (const snapshot of [first, second, third]) {
    assert.equal(Object.getPrototypeOf(snapshot), Object.prototype);
    assert.equal(Object.getPrototypeOf(snapshot.rows), Array.prototype);
    assert.deepEqual(Reflect.ownKeys(snapshot), ['rows']);
    assert.deepEqual(Reflect.ownKeys(snapshot.rows), ['0', 'length']);
    assert.deepEqual(Reflect.ownKeys(snapshot.rows[0]!), ['n']);
    assert.ok(Object.isFrozen(snapshot.rows[0]));
    store.setValue(['rows'], snapshot.rows);
    assert.equal(store.getSnapshot().rows, snapshot.rows);
    const foreign = createReactSignalStore<State>(snapshot).getSnapshot();
    assert.deepEqual(foreign, snapshot);
    assert.notEqual(foreign.rows, snapshot.rows);
    assert.notEqual(foreign.rows[0], snapshot.rows[0]);
  }

  const clone = structuredClone(first);
  store.replace(clone);
  assert.notEqual(store.getSnapshot(), clone);
  assert.notEqual(store.getSnapshot().rows[0], clone.rows[0]);
  assert.equal(Object.isFrozen(clone.rows[0]), false);
  const external = {n: 4};
  store.replace(Object.freeze({...second, rows: [external]}));
  external.n++;
  assert.equal(store.getSnapshot().rows[0]!.n, 4);
  assert.throws(() => store.replace({...first, rows: [{n: NaN}]}), /finite/);
  assert.equal(store.getSnapshot().rows[0]!.n, 4);
});

test('wrapping an owned branch does not transfer snapshot ownership', () => {
  const store = createReactSignalStore({row: {n: 1}});
  const original = store.getSnapshot().row;
  const wrapped = Proxy.revocable(original, {});
  store.setValue(['row'], wrapped.proxy);
  wrapped.revoke();
  const saved = store.getSnapshot();
  assert.notEqual(saved.row, original);
  assert.deepEqual(saved.row, {n: 1});
  assert.ok(Object.isFrozen(saved.row));
  assert.throws(() => store.setValue(['row'], wrapped.proxy), TypeError);
  assert.throws(() => store.setValue(['row'], Object.create(original)), /plain objects/);
  assert.equal(store.getSnapshot(), saved);
});
