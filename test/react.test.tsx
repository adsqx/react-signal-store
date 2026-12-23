import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {act, StrictMode, Suspense, startTransition, use, useLayoutEffect, useState} from 'react';
import {createRoot,hydrateRoot} from 'react-dom/client';
import {renderToString} from 'react-dom/server';
import {createReactSignalStore,useStoreSelector,useStorePath,useStore} from '../src/index.js';

function dom(markup=''){
 const win=new JSDOM('<div id="app">'+markup+'</div>').window;
 const g=globalThis as unknown as Record<string,unknown>;
 const keys=['window','document','IS_REACT_ACT_ENVIRONMENT'];
 const old=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(g,k)]));
 Object.defineProperties(g,{window:{value:win,configurable:true},document:{value:win.document,configurable:true},
  IS_REACT_ACT_ENVIRONMENT:{value:true,configurable:true}});
 return {app:win.document.getElementById('app')!,close(){
  win.close();for(const k of keys){const d=old[k];if(d)Object.defineProperty(g,k,d);else delete g[k];}
 }};
}

test('React StrictMode cleans all subscriptions; selectors skip unrelated renders',async()=>{
 const {app,close}=dom();
 const store=createReactSignalStore({user:{name:'Ada'},counter:0});
 let nameRenders=0,counterRenders=0,objectRenders=0;
 let selected:Readonly<{name:string}>|undefined;
 function Name(){nameRenders++;return <span>{useStorePath(store,['user','name'])}</span>;}
 function Counter(){counterRenders++;return <span>{useStoreSelector(store,s=>s.counter)}</span>;}
 function Alloc(){objectRenders++;const next=useStoreSelector(store,s=>({name:s.user.name}),(a,b)=>a.name===b.name);selected=next;return <span>{next.name}</span>;}
 const root=createRoot(app);
 try{
  await act(async()=>root.render(<StrictMode><Name/><Counter/><Alloc/></StrictMode>));
  assert.equal(store.listenerCount(),3);
  const a=nameRenders,b=counterRenders,c=objectRenders,first=selected;
  await act(async()=>store.setValue(['counter'],1));
  assert.equal(app.textContent,'Ada1Ada');assert.equal(nameRenders,a);assert.ok(counterRenders>b);assert.equal(objectRenders,c);assert.equal(selected,first);
  await act(async()=>store.setValue(['user','name'],'Lu'));
  assert.equal(app.textContent,'Lu1Lu');assert.ok(nameRenders>a);assert.ok(objectRenders>c);
 }finally{
  await act(async()=>root.unmount());assert.equal(store.listenerCount(),0);close();
 }
});

test('SSR snapshot hydrates without mismatch, then renders newer client state',async()=>{
 const server=createReactSignalStore({counter:1});
 const client=createReactSignalStore({counter:1});
 function Read({store}:{store:typeof server}){return <span>{useStore(store).counter}</span>;}
 assert.equal(renderToString(<Read store={server}/>),'<span>1</span>');
 client.setValue(['counter'],2);
 const {app,close}=dom(renderToString(<Read store={server}/>));
 const errors:unknown[]=[];
 let root:ReturnType<typeof hydrateRoot>|undefined;
 try{
  await act(async()=>{root=hydrateRoot(app,<Read store={client}/>,{onRecoverableError:e=>errors.push(e)});});
  assert.equal(app.textContent,'2');assert.deepEqual(errors,[]);
  assert.equal(client.listenerCount(),1);
 }finally{
  await act(async()=>root?.unmount());assert.equal(client.listenerCount(),0);close();
 }
});

test('a concurrent suspended render commits one version after an external transaction',async()=>{
 const {app,close}=dom();
 const store=createReactSignalStore({left:0,right:0});
 let resolve!:()=>void;
 const gate=new Promise<void>(r=>{resolve=r;});
 let showSlow!:()=>void;
 function Slow(){use(gate);const state=useStore(store);return <b>{state.left}:{state.right}</b>;}
 function Screen(){
   const [slow,setSlow]=useState(false); showSlow=()=>setSlow(true);
   const left=useStorePath(store,['left']);
   const right=useStorePath(store,['right']);
   return <><output>{left}:{right}</output>{slow&&<Slow/>}</>;
 }
 const root=createRoot(app);
 try{
  await act(async()=>root.render(<Suspense fallback={<i>loading</i>}><Screen/></Suspense>));
  assert.equal(app.textContent,'0:0');
  await act(async()=>{startTransition(()=>showSlow());});
  await act(async()=>{store.transaction(d=>{d.left=4;d.right=4;});});
  await act(async()=>resolve());
  assert.equal(app.querySelector('output')?.textContent,'4:4');
  assert.equal(app.querySelector('b')?.textContent,'4:4');
 }finally{
  await act(async()=>root.unmount());assert.equal(store.listenerCount(),0);close();
 }
});

test('JSNQ live selector mounts once, skips sibling writes and cleans up',async()=>{
 const {jsnq}=await import('../src/jsnq.js');
 const store=createReactSignalStore({board:{rows:[{id:1,score:2},{id:2,score:4}]},other:0});
 const rows=jsnq(store,['board','rows']);
 const find=rows.where('id','===',2);
 const selected=rows.$liveQueryOne(find);
 let renders=0;
 function Score(){renders++;return <span>{useStoreSelector(store,selected.select)?.score}</span>;}
 const {app,close}=dom();
 const root=createRoot(app);
 try{
  await act(async()=>root.render(<StrictMode><Score/></StrictMode>));
  assert.equal(app.textContent,'4');
  assert.equal(store.listenerCount(),1);
  const initial=renders;
  await act(async()=>store.setValue(['other'],1));
  assert.equal(renders,initial);
  await act(async()=>rows.$mutate(find,rows.update('score',n=>n+3)));
  assert.equal(app.textContent,'7');
  assert.ok(renders>initial);
 }finally{
  await act(async()=>root.unmount());assert.equal(store.listenerCount(),0);close();
 }
});

test('indexed hook notifications and React commits scale with changed paths, not mounted widgets',async()=>{
 const {app,close}=dom();
 const count=128;
 const store=createReactSignalStore({rows:Array.from({length:count},()=>({value:0})),control:0});
 const global=store.subscribe, index=store.subscribePath!;
 let globalCallbacks=0,indexedCallbacks=0,committed=0,genericEvaluations=0;
 Object.defineProperties(store,{
  subscribe:{value:(listener:()=>void)=>global(()=>{globalCallbacks++;listener();})},
  subscribePath:{value:(path:readonly (string|number)[],listener:()=>void)=>index(path,()=>{indexedCallbacks++;listener();})},
 });
 function Row({row}:{row:number}){
  const value=useStorePath(store,['rows',row,'value']);
  useLayoutEffect(()=>{committed++;});
  return <span data-row={row}>{value}</span>;
 }
 function Arbitrary(){
  const value=useStoreSelector(store,state=>{genericEvaluations++;return state.rows[state.control]!.value;});
  return <output>{value}</output>;
 }
 const root=createRoot(app);
 try{
  await act(async()=>root.render(<><Arbitrary/>{Array.from({length:count},(_,row)=><Row key={row} row={row}/>)}</>));
  assert.equal(store.listenerCount(),count+1);
  globalCallbacks=indexedCallbacks=committed=genericEvaluations=0;
  await act(async()=>store.setValue(['rows',17,'value'],5));
  assert.deepEqual({globalCallbacks,indexedCallbacks,committed},{globalCallbacks:1,indexedCallbacks:1,committed:1});
  assert.ok(genericEvaluations>0);
  assert.equal(app.querySelector('[data-row="17"]')?.textContent,'5');
  assert.equal(app.querySelector('output')?.textContent,'0');
  // A dynamic selector may switch dependencies based on root data; don't infer paths for it.
  await act(async()=>store.setValue(['control'],17));
  assert.equal(app.querySelector('output')?.textContent,'5');
  await act(async()=>store.setValue(['rows',17,'value'],6));
  assert.equal(app.querySelector('output')?.textContent,'6');
 }finally{
  await act(async()=>root.unmount());assert.equal(store.listenerCount(),0);close();
 }
});

test('changing a hook tuple resubscribes exactly once and initial server value hydrates',async()=>{
 const store=createReactSignalStore({rows:[{value:1},{value:2}]});
 function Cell({index}:{index:number}){return <span>{useStorePath(store,['rows',index,'value'])}</span>;}
 const markup=renderToString(<Cell index={0}/>);
 assert.equal(markup,'<span>1</span>');
 store.setValue(['rows',0,'value'],3);
 const {app,close}=dom(markup);
 const errors:unknown[]=[];
 let root:ReturnType<typeof hydrateRoot>|undefined;
 try{
  await act(async()=>{root=hydrateRoot(app,<Cell index={0}/>,{onRecoverableError:e=>errors.push(e)});});
  assert.deepEqual(errors,[]);
  assert.equal(app.textContent,'3');
  await act(async()=>root!.render(<Cell index={1}/>));
  assert.equal(store.listenerCount(),1);
  assert.equal(app.textContent,'2');
  await act(async()=>store.setValue(['rows',0,'value'],4));
  assert.equal(app.textContent,'2');
  await act(async()=>store.setValue(['rows',1,'value'],7));
  assert.equal(app.textContent,'7');
 }finally{
  await act(async()=>root?.unmount());assert.equal(store.listenerCount(),0);close();
 }
});

test('state writes update indexed React reads and keep the initial server snapshot', async () => {
  const {app, close} = dom();
  const store = createReactSignalStore({cart: [{n: 1}], unrelated: 0});
  let renders = 0;
  function Cart() {
    renders++;
    const count = useStorePath(store, ['cart', 0, 'n']);
    const size = useStorePath(store, ['cart', 'length']);
    return <span>{count}/{size}</span>;
  }
  const root = createRoot(app);
  try {
    await act(async () => root.render(<Cart/>));
    const seen = renders;
    await act(async () => { store.state.unrelated++; });
    assert.equal(renders, seen);
    await act(async () => {
      store.batch(() => {
        store.state.cart[0]!.n = 5;
        store.state.cart.push({n: 8});
      });
    });
    assert.equal(app.textContent, '5/2');
    assert.equal(renders, seen + 1);
    assert.equal(renderToString(<Cart/>), '<span>1<!-- -->/<!-- -->1</span>');
  } finally {
    await act(async () => root.unmount());
    assert.equal(store.listenerCount(), 0);
    close();
  }
});
