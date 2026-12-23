import type { Immutable } from 'immer';
import { asKey, readKeys, type Key } from '../internal/path.js';
import { PathIndex, type BranchChanges } from './path-index.js';
import type { Listener, PathSubscription, StoreSource } from './types.js';

/** Custom stores without an index can still subscribe to exact path changes. */
export function subscribeStorePath<S extends object>(store: StoreSource<S>, path: readonly Key[], listener: Listener) {
  if (store.subscribePath) return store.subscribePath(path, listener);
  const keys = path.map(asKey);
  return store.subscribe(onChange(() => readKeys(store.getSnapshot(), keys), listener));
}

export function onChange<V>(select: () => V, listener: (value: V, previous: V) => void, equals = Object.is) {
  let current = select();
  return () => {
    const next = select();
    if (equals(current, next)) return;
    const previous = current;
    current = next;
    listener(next, previous);
  };
}

type Entry = {run: Listener; order: number; active: boolean};

export function createSubscriptions<S extends object>(initial: Immutable<S>) {
  let snapshot = initial;
  const listeners = new Set<Entry>();
  const paths = new PathIndex<Entry>();
  let order = 0, activePaths = 0;
  let queued: Set<Entry> | undefined;
  let notifying = false, pending = false;

  function publish(value: Immutable<S>, knownPath?: readonly Key[], changes?: BranchChanges) {
    if (Object.is(value, snapshot)) return;
    if (activePaths) paths.collect(snapshot, value, queued ??= new Set(), knownPath, changes);
    snapshot = value;
    if (!listeners.size && !queued?.size) return;
    pending = true;
    if (notifying) return;
    let errors: unknown[] | undefined;
    notifying = true;
    try {
      while (pending) {
        pending = false;
        const batch = queued?.size
          ? [...listeners, ...queued].sort((a, b) => a.order - b.order)
          : [...listeners];
        queued = undefined;
        for (const entry of batch) if (entry.active) {
          try { entry.run(); } catch (error) { (errors ??= []).push(error); }
        }
      }
    } finally { notifying = false; }
    if (errors) throw new AggregateError(errors, 'Store committed, one or more subscriptions threw');
  }

  function subscribe(listener: Listener) {
    const entry = {run: listener, order: order++, active: true};
    listeners.add(entry);
    return () => { entry.active = false; listeners.delete(entry); };
  }

  const subscribePath: PathSubscription = (path, listener) => {
    const keys = path.map(asKey);
    // Compare again at delivery time. An earlier listener may have committed reentrantly.
    const run = onChange(() => readKeys(snapshot, keys), listener);
    const entry = {order: order++, active: true, run};
    const detach = paths.add(keys, entry);
    activePaths++;
    return () => {
      if (!entry.active) return;
      entry.active = false;
      activePaths--;
      detach();
    };
  };

  const subscribeSelector: StoreSource<S>['subscribeSelector'] = (select, listener, equals) =>
    subscribe(onChange(() => select(snapshot), listener, equals));

  return {
    publish, subscribe, subscribePath, subscribeSelector,
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    listenerCount: () => listeners.size + activePaths,
  };
}
