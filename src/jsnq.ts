import { dataProperty } from './core/snapshots.js';
import { transactionBranch } from './core/transaction.js';
import { current, isDraft } from 'immer';
import {
  PipelineWrapper, tryFastMutation, update, where,
  type JsonLike, type JsonOperator, type OperatorFor, type SearchResultNode,
} from '@adsq/jsnq';
import type { StoreSource, StorePath, Immutable, PathValue } from './core.js';
import { onChange, subscribeStorePath } from './core/subscriptions.js';
import { asKey, readKeys, type Key } from './internal/path.js';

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

function live<S extends object, V>(store: StoreSource<S>, path: readonly string[],
                                    run: (branch: unknown) => V): LiveQuery<S, V> {
  // Retain results by immutable branch identity, including when alternating SSR and client reads.
  const cache = new WeakMap<object, V>();
  let primitive: {value: unknown; result: V} | undefined;
  const select = (state: Immutable<S>) => {
    const branch = readKeys(state, path);
    if (branch !== null && typeof branch === 'object') {
      if (!cache.has(branch)) cache.set(branch, run(branch));
      return cache.get(branch)!;
    }
    if (!primitive || !Object.is(primitive.value, branch)) primitive = {value: branch, result: run(branch)};
    return primitive.result;
  };
  let initial: {result: V} | undefined;
  const getSnapshot = () => select(store.getSnapshot());
  return {
    select, getSnapshot,
    getServerSnapshot: () => (initial ??= {result: select(store.getServerSnapshot())}).result,
    subscribe: listener => subscribeStorePath(store, path, onChange(getSnapshot, listener)),
  };
}

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree => value !== null && typeof value === 'object';

// Apply only changed fields. A cloned fallback pipeline must not invalidate selectors
// for untouched rows. The store setter owns new data and validates inserted branches.
function reconcile(target: unknown, before: unknown, after: unknown, path: Key[],
                   write: (path: Key[], value: unknown) => void): void {
  if (Object.is(before, after)) return;
  if (!isTree(before) || !isTree(after) || !isTree(target) || (!transactionBranch(target) && !isDraft(target))
      || Array.isArray(before) !== Array.isArray(after)) {
    if (!path.length) throw new TypeError('JSNQ cannot change the root container type');
    write(path, after);
    return;
  }
  const array = Array.isArray(after);
  const keys = Object.keys(after);
  if (array) {
    if (keys.length !== after.length) throw new TypeError('Expected a dense array');
    if (Array.isArray(target) && target.length > after.length) target.length = after.length;
  } else {
    if (Object.getPrototypeOf(after) !== Object.prototype && Object.getPrototypeOf(after) !== null)
      throw new TypeError('Expected plain JSNQ data');
    for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) delete target[key];
  }
  for (const key of keys) {
    const next = dataProperty(after, key);
    const present = Object.hasOwn(before, key);
    if (present && Object.is(before[key], next)) continue;
    const segment = array ? Number(key) : key;
    const child = [...path, segment];
    if (!present) write(child, next);
    else reconcile(target[key], before[key], next, child, write);
  }
}

/** Bind to one existing store and one tuple path. No registry or additional store instance. */
export function jsnq<S extends object, const P extends StorePath<S> | readonly [] = readonly []>(
  store: StoreSource<S>, at?: P,
) {
  type Item = Row<PathValue<S, P>>;
  type Field = keyof Item & string;
  const path: Key[] = at ? [...at] : [];
  const keys = path.map(asKey);
  const read = () => readKeys(store.getSnapshot(), keys);

  function $mutate(...ops: JsnqOperator[]) {
    if (!ops.length) return;
    store.transaction(draft => {
      const target = readKeys(draft, keys);
      if (target === undefined) throw new TypeError('Missing JSNQ branch');
      const branch = isTree(target) ? transactionBranch(target) : undefined;
      const before = branch ? branch.snapshot() : isDraft(target) ? current(target) : target;
      const fast = tryFastMutation(before, ops, {collectAffectedPaths: !!branch});
      const write = store.setValue as (path: Key[], value: unknown) => void;
      if (fast && fast.value === before) return;
      // JSNQ reports a row followed by its fields for flat updates. Reconcile
      // the complete touched row once, including effects of updater callbacks.
      if (fast?.affectedPaths && Array.isArray(before) && Array.isArray(fast.value) &&
          Array.isArray(target) && before.length === fast.value.length) {
        let last = -1;
        for (const relative of fast.affectedPaths) {
          const index = Number.parseInt(relative, 10);
          if (index === last) continue;
          last = index;
          reconcile(target[index], before[index], fast.value[index], [...path, index], write);
        }
        return;
      }
      let after: unknown;
      if (fast) after = fast.value;
      else {
        const wrapper = pipeline(before, ops, true);
        wrapper.execute('all');
        after = wrapper.data;
      }
      reconcile(target, before, after, path, write);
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
      return live(store, keys, branch => results(branch, ops, false) as readonly Immutable<R>[]);
    },
    $liveQueryOne<R = Item>(...ops: JsnqOperator[]) {
      return live(store, keys, branch => results(branch, ops, true) as Immutable<R> | null);
    },
    $pipe(...ops: JsnqOperator[]) { return pipeline(read(), ops, true); },
    $mutate,
  };
}
