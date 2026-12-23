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
type PathEntry = Entry & {queued: number; next: unknown};
const byOrder = (a: Entry, b: Entry) => a.order - b.order;

export function createSubscriptions<S extends object>(initial: Immutable<S>) {
  let snapshot = initial;
  const listeners = new Set<Entry>();
  const paths = new PathIndex<PathEntry>();
  let order = 0, activePaths = 0;
  let globals: Entry[] | undefined;
  let queued: Entry[] = [], spare: Entry[] = [], generation = 0;
  let notifying = false, pending = false;

  // Several reentrant commits may wake the same path before the next delivery.
  function enqueue(entry: PathEntry, next: unknown) {
    // Refresh even a pending entry. Earlier listeners can write the same path
    // again before delivery, including a change back to the original value.
    entry.next = next;
    if (entry.queued === generation) return;
    entry.queued = generation;
    queued.push(entry);
  }

  function publish(value: Immutable<S>, knownPath?: readonly Key[], changes?: BranchChanges) {
    if (Object.is(value, snapshot)) return;
    if (activePaths) paths.collect(snapshot, value, enqueue, knownPath, changes);
    snapshot = value;
    if (!listeners.size && !queued.length) return;
    pending = true;
    if (notifying) return;
    let errors: unknown[] | undefined;
    notifying = true;
    try {
      while (pending) {
        pending = false;
        // Freeze membership for this pass. Writes inside callbacks enqueue
        // into the other buffer, even for callbacks still waiting to run.
        const batch = queued;
        queued = spare;
        spare = batch;
        generation++;
        if (batch.length) {
          if (listeners.size) for (const entry of listeners) batch.push(entry);
          if (batch.length > 1) batch.sort(byOrder);
        }
        const entries = batch.length ? batch : (globals ??= [...listeners]);
        for (const entry of entries) if (entry.active) {
          try { entry.run(); } catch (error) { (errors ??= []).push(error); }
        }
        if (batch.length === 1) batch.pop();
        else if (batch.length) batch.length = 0;
      }
    } finally { notifying = false; }
    if (errors) throw new AggregateError(errors, 'Store committed, one or more subscriptions threw');
  }

  function subscribe(listener: Listener) {
    const entry = {run: listener, order: order++, active: true};
    listeners.add(entry);
    globals = undefined;
    return () => {
      entry.active = false;
      if (listeners.delete(entry)) globals = undefined;
    };
  }

  const subscribePath: PathSubscription = (path, listener) => {
    const keys = path.map(asKey);
    const entry: PathEntry = {
      order: order++, active: true, queued: -1, next: readKeys(snapshot, keys), run: listener,
    };
    // The index already read this value once for all listeners at this path.
    entry.run = onChange(() => entry.next, listener);
    const detach = paths.add(keys, entry);
    activePaths++;
    return () => {
      if (!entry.active) return;
      entry.active = false;
      entry.next = undefined;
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
