import { current, isDraft } from 'immer';
import {
  PipelineWrapper, tryFastMutation, update, where,
  type JsonLike, type JsonOperator, type OperatorFor, type SearchResultNode,
} from '@adsq/jsnq';
import { readPath, subscribeStorePath, type ReactSignalStore, type StorePath, type Immutable, type PathValue } from './core.js';

type Key = string | number;
type Row<T> = T extends readonly (infer R)[] ? R : NonNullable<T>;
type PipelineOp = Parameters<PipelineWrapper['pipeline']>[number];
export type JsnqOperator = JsonOperator | PipelineOp;
export interface LiveQuery<S extends object, V> {
  readonly select: (state: Immutable<S>) => V;
  readonly getSnapshot: () => V;
  readonly getServerSnapshot: () => V;
  readonly subscribe: (listener: (value: V, previous: V) => void) => () => void;
}

function pipeline(value: unknown, ops: JsnqOperator[], isolate: boolean) {
  return new PipelineWrapper(value as JsonLike, {autoClone: isolate, trackOperations: false})
    .pipeline(...ops as PipelineOp[]);
}

function results(value: unknown, ops: JsnqOperator[], first: boolean): unknown {
  if (value == null) return first ? null : Object.freeze([]);
  if (!ops.length) {
    const rows = Array.isArray(value) ? value : [value];
    return first ? rows[0] ?? null : Object.freeze(rows.slice());
  }
  // Action operators in a query project into a private copy, never into store state.
  const wrapper = pipeline(value, ops, ops.some(op => op.__isMutation));
  if (first) return wrapper.execute('first') ?? null;
  return Object.freeze((wrapper.execute('all') as SearchResultNode[]).map(node => node.data));
}

function live<S extends object, V>(store: ReactSignalStore<S>, path: readonly Key[],
                                    run: (branch: unknown) => V): LiveQuery<S, V> {
  // Retain results by immutable branch identity, including when alternating SSR and client reads.
  const cache = new WeakMap<object, V>();
  let primitive: {value: unknown; result: V} | undefined;
  const select = (state: Immutable<S>) => {
    const branch = readPath(state, path);
    if (branch !== null && typeof branch === 'object') {
      if (!cache.has(branch)) cache.set(branch, run(branch));
      return cache.get(branch)!;
    }
    if (!primitive || !Object.is(primitive.value, branch)) primitive = {value: branch, result: run(branch)};
    return primitive.result;
  };
  let initial: {result: V} | undefined;
  return {
    select, getSnapshot: () => select(store.getSnapshot()),
    getServerSnapshot: () => (initial ??= {result: select(store.getServerSnapshot())}).result,
    subscribe(listener) {
      let previous=select(store.getSnapshot());
      return subscribeStorePath(store,path,()=>{
        const value=select(store.getSnapshot());
        if(Object.is(previous,value))return;
        const old=previous;
        previous=value;
        listener(value,old);
      });
    },
  };
}

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree => value !== null && typeof value === 'object';

// Apply only changed fields. A cloned fallback pipeline must not invalidate selectors
// for untouched rows. The store setter owns new data and validates inserted branches.
function reconcile(target: unknown, before: unknown, after: unknown, path: Key[],
                   write: (path: Key[], value: unknown) => void): void {
  if (Object.is(before, after)) return;
  if (!isTree(before) || !isTree(after) || !isTree(target) || !isDraft(target)
      || Array.isArray(before) !== Array.isArray(after)) {
    if (!path.length) throw new TypeError('JSNQ cannot change the root container type');
    write(path, after);
    return;
  }
  const array = Array.isArray(after);
  if (array) {
    if (Object.keys(after).length !== after.length) throw new TypeError('Expected a dense array');
    if (Array.isArray(target) && target.length > after.length) target.length = after.length;
  } else {
    if (Object.getPrototypeOf(after) !== Object.prototype && Object.getPrototypeOf(after) !== null)
      throw new TypeError('Expected plain JSNQ data');
    for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) delete target[key];
  }
  for (const key of Object.keys(after)) {
    if (Object.hasOwn(before, key) && Object.is(before[key], after[key])) continue;
    const segment = array ? Number(key) : key;
    const child = [...path, segment];
    if (!Object.hasOwn(before, key)) write(child, after[key]);
    else reconcile(target[key], before[key], after[key], child, write);
  }
}

/** Bind to one existing store and one tuple path. No registry or additional store instance. */
export function jsnq<S extends object, const P extends StorePath<S> | readonly [] = readonly []>(
  store: ReactSignalStore<S>, at?: P,
) {
  type Item = Row<PathValue<S, P>>;
  type Field = keyof Item & string;
  const path: Key[] = at ? [...at] : [];
  const read = () => readPath(store.getSnapshot(), path);

  function $mutate(...ops: JsnqOperator[]) {
    if (!ops.length) return;
    store.transaction(draft => {
      const target = readPath(draft, path);
      if (target === undefined) throw new TypeError('Missing JSNQ branch');
      const before = isDraft(target) ? current(target) : target;
      const fast = tryFastMutation(before, ops, {collectAffectedPaths:false});
      let after: unknown;
      if (fast) after = fast.value;
      else {
        const wrapper = pipeline(before, ops, true);
        wrapper.execute('all');
        after = wrapper.data;
      }
      reconcile(target, before, after, path, store.setValue as (path: Key[], value: unknown) => void);
    });
  }

  return {
    where<K extends Field>(key: K, operator: OperatorFor<Item[K]>, value: NoInfer<Item[K]>): JsnqOperator {
      return where(key, operator, value);
    },
    update<K extends Field>(key: K, value: NoInfer<Item[K]> | ((previous: Item[K]) => Item[K])): JsnqOperator {
      return update(key, value);
    },
    $query<R = Item>(...ops: JsnqOperator[]) {
      return results(read(), ops, false) as readonly Immutable<R>[];
    },
    $queryOne<R = Item>(...ops: JsnqOperator[]) {
      return results(read(), ops, true) as Immutable<R> | null;
    },
    $liveQuery<R = Item>(...ops: JsnqOperator[]) {
      return live(store, path, branch => results(branch, ops, false) as readonly Immutable<R>[]);
    },
    $liveQueryOne<R = Item>(...ops: JsnqOperator[]) {
      return live(store, path, branch => results(branch, ops, true) as Immutable<R> | null);
    },
    $pipe(...ops: JsnqOperator[]) { return pipeline(read(), ops, true); },
    $mutate,
  };
}
