'use client';
import { useSyncExternalStore } from 'react';
import shim from 'use-sync-external-store/with-selector';
import { readPath, type ReactSignalStore, type StorePath, type PathValue, type Equality, type Immutable } from './core.js';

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
  return useStoreSelector(store,state=>readPath(state,path) as Immutable<PathValue<S,P>>|undefined);
}
