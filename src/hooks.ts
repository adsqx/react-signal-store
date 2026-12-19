'use client';
import { useMemo, useSyncExternalStore } from 'react';
import shim from 'use-sync-external-store/with-selector';
import { readPath, subscribeStorePath, type ReactSignalStore, type StorePath, type PathValue, type Equality, type Immutable } from './core.js';

const {useSyncExternalStoreWithSelector}=shim;
export function useStore<S extends object>(store:ReactSignalStore<S>):Immutable<S> {
  return useSyncExternalStore(store.subscribe,store.getSnapshot,store.getServerSnapshot);
}

export function useStoreSelector<S extends object,V>(
 store:ReactSignalStore<S>,select:(state:Immutable<S>)=>V,equals?:Equality<V>
):V {
  return useSyncExternalStoreWithSelector(store.subscribe,store.getSnapshot,store.getServerSnapshot,select,equals);
}

export function useStorePath<S extends object,const P extends StorePath<S>>(store:ReactSignalStore<S>,path:P):Immutable<PathValue<S,P>>|undefined {
  // A tuple literal can be a new array every render. Canonical string keys retain
  // the existing subscription across equivalent paths without render-time refs.
  const key=JSON.stringify(path.map(segment=>{
    if(typeof segment!=='string' && (typeof segment!=='number'||!Number.isSafeInteger(segment)))
      throw new TypeError('Invalid store key');
    return String(segment);
  }));
  const source=useMemo(()=>{
    const keys=JSON.parse(key) as string[];
    type Value=Immutable<PathValue<S,P>>|undefined;
    return {
      subscribe:(listener:()=>void)=>subscribeStorePath(store,keys,listener),
      getSnapshot:()=>readPath(store.getSnapshot(),keys) as Value,
      getServerSnapshot:()=>readPath(store.getServerSnapshot(),keys) as Value,
    };
  },[store,key]);
  return useSyncExternalStore(source.subscribe,source.getSnapshot,source.getServerSnapshot);
}
