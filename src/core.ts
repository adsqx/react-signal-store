import { Immer, type Draft, type Immutable } from 'immer';
import { PathIndex } from './path-index.js';
export type { Draft, Immutable } from 'immer';

type Key = string | number;
type Depth = [1,1,1,1,1,1,1,1];
type TupleIndex<T> = (keyof T & `${number}`) extends infer K
  ? K extends `${infer N extends number}` ? N : never : never;

// Fixed tuples must preserve the relationship between each index and its own
// descendants. Ordinary arrays intentionally accept arbitrary numeric indices.
type PathKeys<T> = T extends readonly unknown[]
  ? number extends T['length'] ? number : TupleIndex<T>
  : keyof T & Key;

export type StorePath<T, D extends readonly unknown[] = Depth> =
  D extends readonly [unknown, ...infer R]
    ? T extends object
      ? { [K in PathKeys<T> & keyof T]:
          readonly [K] | readonly [K, ...StorePath<NonNullable<T[K]>, R>]
        }[PathKeys<T> & keyof T]
      : never
    : never;

// A read may select a branch-specific field (the hook returns undefined
// for a missing key). A write must not introduce it on another union variant.
type ResolvePath<T, P extends readonly Key[], Read extends boolean> =
  P extends readonly [infer K extends Key, ...infer R extends Key[]]
    ? K extends keyof NonNullable<T>
      ? ResolvePath<NonNullable<T>[K], R, Read>
      : Read extends true
        ? T extends object
          ? K extends keyof T ? ResolvePath<T[K], R, true> : never
          : never
        : never
    : T;
export type PathValue<T, P extends readonly Key[]> = ResolvePath<T,P,true>;
type WriteValue<T, P extends readonly Key[]> = ResolvePath<T,P,false>;

type Listener = () => void;
type PathSubscription = (path: readonly Key[], listener: Listener) => () => void;
export type Equality<V> = (a: V, b: V) => boolean;
const has = Object.hasOwn;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const index = (x:string) => /^(?:0|[1-9]\d*)$/.test(x) && Number(x)<4_294_967_295;
const asKey = (segment:Key) => {
  if(typeof segment!=='string' && (typeof segment!=='number'||!Number.isSafeInteger(segment))) throw new TypeError('Invalid store key');
  const k=String(segment);
  if(forbidden.has(k)) throw new TypeError('Unsafe store key: '+k);
  return k;
};

export function readPath(root:unknown,path:readonly Key[]):unknown {
  let value=root;
  for(const segment of path){
    const k=asKey(segment);
    if(!value||typeof value!=='object'||!has(value,k))return undefined;
    value=(value as Record<string,unknown>)[k];
  }
  return value;
}

/** State is a plain JSON-like record tree. Optional undefined properties are
 * supported in memory; SSR users must serialize them consistently. */
export interface ReactSignalStore<S extends object> {
  readonly getSnapshot:()=>Immutable<S>;
  readonly getServerSnapshot:()=>Immutable<S>;
  readonly subscribe:(listener:Listener)=>()=>void;
  /** Optional for existing store implementations; native stores index these paths. */
  readonly subscribePath?:PathSubscription;
  readonly subscribeSelector:<V>(select:(state:Immutable<S>)=>V,listener:(value:V,previous:V)=>void,equals?:Equality<V>)=>()=>void;
  readonly transaction:(mutate:(draft:Draft<S>)=>void)=>void;
  readonly batch:ReactSignalStore<S>['transaction'];
  readonly setValue:<const P extends StorePath<S>>(path:P,value:WriteValue<S,P>)=>void;
  readonly replace:(value:S)=>void;
  readonly listenerCount:()=>number;
}
type RecordShape = Record<string,unknown>;
const immer=new Immer({autoFreeze:false});

/** Subscribe to exact own-path value changes, with a compatibility fallback for custom stores. */
export function subscribeStorePath<S extends object>(store:ReactSignalStore<S>,path:readonly Key[],listener:Listener):()=>void {
  if(store.subscribePath)return store.subscribePath(path,listener);
  const keys=path.map(asKey);
  let current=readPath(store.getSnapshot(),keys);
  return store.subscribe(()=>{
    const next=readPath(store.getSnapshot(),keys);
    if(Object.is(current,next))return;
    current=next;
    listener();
  });
}

export function createReactSignalStore<S extends object>(initial:S):ReactSignalStore<S>{
  const owned=new WeakSet<object>();
  function own(value:unknown, mutable = false, ancestors = new Set<object>()):unknown {
    if(value===null||typeof value==='string'||typeof value==='boolean'||value===undefined)return value;
    if(typeof value==='number'&&Number.isFinite(value))return value;
    if(typeof value!=='object'||!value)throw new TypeError('Store values must be plain data and finite numbers');
    if(!mutable && owned.has(value)) return value;
    if(ancestors.has(value))throw new TypeError('Cyclic store state');
    const arr=Array.isArray(value);
    const proto=Object.getPrototypeOf(value);
    if(arr?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)throw new TypeError('Store values must be plain objects or arrays');
    const out:RecordShape=arr?[] as unknown as RecordShape:{};
    ancestors.add(value);
    const keys=Reflect.ownKeys(value);
    for(const k of keys){
      if(arr&&k==='length')continue;
      if(typeof k!=='string'||(arr&&!index(k)))throw new TypeError('Invalid store state key');
      asKey(k);
      const descriptor=Object.getOwnPropertyDescriptor(value,k)!;
      if(!descriptor.enumerable||!('value' in descriptor))throw new TypeError('Store values must be enumerable data properties');
      out[k]=own(descriptor.value,mutable,ancestors);
    }
    if(arr&&Object.keys(out).length!==(value as unknown[]).length)throw new TypeError('Store arrays must be dense');
    ancestors.delete(value);
    if(!mutable){
      Object.freeze(out);
      owned.add(out);
    }
    return out;
  }
  function ownRoot(value:S) {
    if(value===null||typeof value!=='object')throw new TypeError('Store root must be an object or array');
    return own(value) as Immutable<S>;
  }
  const serverSnapshot=ownRoot(initial);
  let snapshot=serverSnapshot;
  let active:Draft<S>|undefined,failed=false;
  type Entry={run:Listener; order:number; active:boolean};
  const listeners=new Set<Entry>();
  const paths=new PathIndex<Entry>();
  let order=0, activePaths=0;
  let queued: Set<Entry>|undefined;
  let notifying=false,pending=false;
  function publish(value:Immutable<S>,knownPath?:readonly string[]){
    if(Object.is(value,snapshot))return;
    if(activePaths)paths.collect(snapshot,value,queued??=new Set(),knownPath);
    snapshot=value;
    pending=true;
    if(notifying)return;
    const errors:unknown[]=[];
    notifying=true;
    try{
      while(pending){
        pending=false;
        const batch=queued?.size
          ? [...listeners,...queued].sort((a,b)=>a.order-b.order)
          : [...listeners];
        queued=undefined;
        for(const entry of batch)if(entry.active){
          try{entry.run();}catch(e){errors.push(e);}
        }
      }
    }finally{notifying=false;}
    if(errors.length)throw new AggregateError(errors,'Store committed; one or more subscriptions threw');
  }
  const subscribe=(listener:Listener)=>{
    const entry={run:listener,order:order++,active:true};
    listeners.add(entry);
    return ()=>{entry.active=false;listeners.delete(entry);};
  };
  const subscribePath:PathSubscription=(path,listener)=>{
    const keys=path.map(asKey);
    let current=readPath(snapshot,keys);
    // Compare again at delivery time: an earlier callback may publish reentrantly
    // or restore the original value before this entry is reached.
    const entry={order:order++,active:true,run(){
      const value=readPath(snapshot,keys);
      if(Object.is(current,value))return;
      current=value;
      listener();
    }};
    const detach=paths.add(keys,entry);
    activePaths++;
    return ()=>{
      if(!entry.active)return;
      entry.active=false;
      activePaths--;
      detach();
    };
  };
  const transaction=(mutate:(draft:Draft<S>)=>void)=>{
    const invoke=(draft:Draft<S>)=>{
      try{
        const result:unknown=mutate(draft);
        // TS void callbacks can return promises. Never commit partial async work.
        if(result && (typeof result==='object'||typeof result==='function') && 'then' in result && typeof result.then==='function'){
          void Promise.resolve(result).catch(()=>{});
          throw new TypeError('Store transactions must be synchronous');
        }
      }catch(e){failed=true;throw e;}
    };
    if(active){invoke(active);return;}
    failed=false;
    const next=immer.produce(snapshot as unknown as S,draft=>{
      active=draft;
      try{invoke(draft);}
      finally{active=undefined;}
      if(failed)throw new Error('Store transaction rolled back after a nested failure');
    });
    publish(ownRoot(next));
  };
  const setValue=<const P extends StorePath<S>>(path:P,value:WriteValue<S,P>)=>{
    const checkedKey=(parent:object,segment:Key)=>{
      const key=asKey(segment);
      if(Array.isArray(parent)&&(!index(key)||Number(key)>parent.length))throw new TypeError('Invalid array index');
      return key;
    };
    if(active) {
      // Writes from a surrounding transaction do not publish independently.
      transaction(draft=>{
        if(!path.length)throw new TypeError('A store path cannot be empty');
        const parent=readPath(draft,path.slice(0,-1));
        if(!parent||typeof parent!=='object')throw new TypeError('Store path parent is missing');
        // Immer does not proxy freshly inserted objects. Mutating a new
        // subtree later in this batch must not edit the caller's object,
        // even if the whole transaction is rolled back.
        const key=checkedKey(parent,path.at(-1)!);
        if(has(parent,key) && Object.is((parent as RecordShape)[key],value))return;
        (parent as RecordShape)[key]=own(value,true);
      });
      return;
    }
    if(!path.length)throw new TypeError('A store path cannot be empty');
    // With just one known path there is no need to allocate draft proxies:
    // validate once and copy the changed ancestors, retaining the siblings.
    const parents:RecordShape[]=[], keys:string[]=[];
    let current:unknown=snapshot;
    for(const segment of path){
      if(!current||typeof current!=='object')throw new TypeError('Store path parent is missing');
      const parent=current as RecordShape, key=checkedKey(parent,segment);
      parents.push(parent);keys.push(key);
      current=has(parent,key)?parent[key]:undefined;
    }
    if(has(parents.at(-1)!,keys.at(-1)!)&&Object.is(current,value))return;
    let next=own(value);
    for(let i=parents.length-1;i>=0;i--){
      const parent=parents[i]!;
      const copy=Array.isArray(parent)?parent.slice() as unknown as RecordShape:{...parent};
      copy[keys[i]!]=next;
      Object.freeze(copy);
      owned.add(copy);
      next=copy;
    }
    publish(next as Immutable<S>,keys);
  };
  return {
    getSnapshot:()=>snapshot, getServerSnapshot:()=>serverSnapshot, subscribe, subscribePath, transaction, batch:transaction,
    subscribeSelector(select,listener,equals=Object.is){
      let current=select(snapshot);
      return subscribe(()=>{
        const value=select(snapshot);
        if(equals(current,value))return;
        const previous=current;
        current=value;
        listener(value,previous);
      });
    },
    setValue,
    replace(value){
      if(active){failed=true;throw new Error('Use mutations on the draft inside a transaction');}
      publish(ownRoot(value));
    },
    listenerCount:()=>listeners.size+activePaths,
  };
}
