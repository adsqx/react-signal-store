import type { Immutable } from 'immer';
import { subscribeStorePath } from './core/subscriptions.js';
import type { Equality, PathValue, StorePath, StoreSource } from './core/types.js';
import { asKey, readKeys } from './internal/path.js';

/** Values are opt-in, scalar, and never an automatically captured snapshot. */
export type DevValue = string | boolean | number | null;
export type DevToolsEvent = Readonly<{
  type: 'COMMIT' | 'PATH_CHANGE' | 'SELECTOR_CHANGE';
  storeName?: string;
  payload: Readonly<{ sequence: number; label?: string; value?: DevValue }>;
}>;

export interface DevStream<T = DevToolsEvent> {
  subscribe(listener: (event: T) => void): { unsubscribe(): void };
  get(): T | null;
}

export interface ReactDevtools {
  readonly action$: DevStream;
  destroy(): void;
}

export type DevErrorSource = 'subscriber' | 'selector' | 'equality' | 'projection';
type Reporter = (error: unknown, source: DevErrorSource) => void;

type Options = {
  storeName?: string;
  /** A safe name to show in the UI. Raw path segments are never emitted. */
  label?: string;
  onError?: Reporter;
};
type Watch<V> = {
  /** Return only information it is appropriate to display and replay. */
  project?: (value: V) => DevValue;
};
type PathReading<S extends object, P extends StorePath<S>> = Immutable<PathValue<S, P>> | undefined;
type Commits = Options & { path?: never; select?: never; project?: never; equals?: never };
type PathOptions<S extends object, P extends StorePath<S>> = Options & Watch<PathReading<S, P>> & {
  path: P; select?: never; equals?: never;
};
type SelectorOptions<S extends object, V> = Options & Watch<V> & {
  select: (state: Immutable<S>) => V; path?: never; equals?: Equality<V>;
};
export type ReactDevtoolsOptions<S extends object, P extends StorePath<S> = StorePath<S>, V = unknown> =
  Commits | PathOptions<S, P> | SelectorOptions<S, V>;

/** One replay slot per instance. A listener added during delivery gets the current event exactly once. */
function channel({ storeName, label, onError }: Options) {
  type Entry = { listener: (event: DevToolsEvent) => void; id: number };
  const listeners = new Set<Entry>();
  let last: DevToolsEvent | null = null;
  let sequence = 0, nextId = 0, closed = false;

  function report(error: unknown, source: DevErrorSource) {
    try { onError?.(error, source); } catch { /* Diagnostics cannot fail a store commit. */ }
  }
  function deliver(entry: Entry, event: DevToolsEvent) {
    try { entry.listener(event); } catch (error) { report(error, 'subscriber'); }
  }

  const action$: DevStream = {
    subscribe(listener) {
      if (closed) return { unsubscribe() {} };
      const entry = { listener, id: nextId++ };
      listeners.add(entry);
      if (last) deliver(entry, last);
      return { unsubscribe() { listeners.delete(entry); } };
    },
    get: () => last,
  };

  function emit(type: DevToolsEvent['type'], value?: DevValue) {
    if (closed) return;
    const payload: { sequence: number; label?: string; value?: DevValue } = { sequence: ++sequence };
    if (label !== undefined) payload.label = label;
    if (value !== undefined) payload.value = value;
    const event = Object.freeze({ type, ...(storeName === undefined ? {} : { storeName }), payload: Object.freeze(payload) });
    last = event;
    const boundary = nextId;
    for (const entry of listeners) {
      if (entry.id >= boundary) break;
      deliver(entry, event);
    }
  }

  function change<V>(type: 'PATH_CHANGE' | 'SELECTOR_CHANGE', value: V, project?: (value: V) => DevValue) {
    if (!project) return emit(type);
    let scalar: DevValue | undefined;
    try {
      const projected = project(value);
      if (projected === null || typeof projected === 'string' || typeof projected === 'boolean' || Number.isFinite(projected)) {
        scalar = projected;
      } else {
        throw new TypeError('Expected a finite number, string, boolean or null');
      }
    } catch (error) { report(error, 'projection'); }
    emit(type, scalar);
  }

  function attach(detach: () => void): ReactDevtools {
    let stop: (() => void) | undefined = detach;
    return {
      action$,
      destroy() {
        if (closed) return;
        closed = true;
        last = null;
        listeners.clear();
        const release = stop;
        stop = undefined;
        release?.();
      },
    };
  }
  return { attach, report, emit, change };
}

/**
 * Attach one observer to an existing store. The default subscribes to commit
 * notifications. Path and selector modes subscribe only to their own source.
 */
export function createReactDevtools<S extends object, const P extends StorePath<S>>(
  store: StoreSource<S>, options: PathOptions<S, P>,
): ReactDevtools;
export function createReactDevtools<S extends object, V>(
  store: StoreSource<S>, options: SelectorOptions<S, V>,
): ReactDevtools;
export function createReactDevtools<S extends object>(store: StoreSource<S>, options?: Commits): ReactDevtools;
export function createReactDevtools<S extends object, const P extends StorePath<S> = StorePath<S>, V = unknown>(
  store: StoreSource<S>, options: ReactDevtoolsOptions<S, P, V> = {},
): ReactDevtools {
  const { attach, report, emit, change } = channel(options);
  if (options.select) {
    const { select, project, equals = Object.is } = options;
    // Keep a failed selector or comparator from escaping through subscribe().
    // The last successful sample remains the baseline after a transient error.
    let previous: V, ready = false;
    function observe() {
      let next: V;
      try { next = select(store.getSnapshot()); }
      catch (error) { report(error, 'selector'); return; }
      if (!ready) { previous = next; ready = true; return; }
      try { if (equals(previous, next)) return; }
      catch (error) { report(error, 'equality'); return; }
      previous = next;
      change('SELECTOR_CHANGE', next, project);
    }
    observe();
    return attach(store.subscribe(observe));
  }
  if (options.path) {
    const keys = options.path.map(asKey), project = options.project;
    return attach(subscribeStorePath(store, keys, () => {
      if (!project) return emit('PATH_CHANGE');
      const value = readKeys(store.getSnapshot(), keys) as PathReading<S, P>;
      change('PATH_CHANGE', value, project);
    }));
  }
  return attach(store.subscribe(() => emit('COMMIT')));
}
