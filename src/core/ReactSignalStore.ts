import type { Draft, Immutable } from 'immer';
import type { Key } from '../internal/path.js';
import { createState } from '../proxy/state.js';
import { createSnapshots } from './snapshots.js';
import { createSubscriptions } from './subscriptions.js';
import { editSnapshot } from './transaction.js';
import type { ReactSignalStore } from './types.js';

export function createReactSignalStore<S extends object>(initial: S): ReactSignalStore<S> {
  const snapshots = createSnapshots<S>();
  const {publish, ...source} = createSubscriptions<S>(snapshots.root(initial));
  let active: Draft<S> | undefined, failed = false;

  function invoke(mutate: (draft: Draft<S>) => void, draft: Draft<S>) {
    try {
      const result: unknown = mutate(draft);
      // TS void callbacks can return promises. Never commit partial async work.
      if (result && (typeof result === 'object' || typeof result === 'function')
          && 'then' in result && typeof result.then === 'function') {
        void Promise.resolve(result).catch(() => {});
        throw new TypeError('Store transactions must be synchronous');
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }

  function fail(error?: unknown): never {
    if (active) failed = true;
    if (error !== undefined) throw error;
    throw new TypeError('Unsupported store state operation. Use assignment or splice for array edits.');
  }

  function transaction(mutate: (draft: Draft<S>) => void) {
    if (active) return invoke(mutate, active);
    failed = false;
    const next = editSnapshot(source.getSnapshot() as object, snapshots, fail, root => {
      const draft = root as Draft<S>;
      active = draft;
      try { invoke(mutate, draft); }
      finally { active = undefined; }
      if (failed) throw new Error('Store transaction rolled back after a nested failure');
    });
    publish(next.snapshot as Immutable<S>, undefined, next.changes);
  }

  function write(path: readonly Key[], input: unknown, array?: boolean) {
    // A caller-owned path can change during import or throw on a later read.
    // Bind it once for the snapshot and the delivery queue. Draft writes
    // have no path queue and the live proxy already supplies a fresh array.
    const keys = active || array !== undefined ? path : [...path];
    if (!keys.length) {
      if (active) failed = true;
      throw new TypeError('A store path cannot be empty');
    }
    if (active) return transaction(draft => snapshots.writeDraft(draft, keys, input, array));
    publish(snapshots.writeSnapshot(source.getSnapshot(), keys, input, array) as Immutable<S>, keys);
  }

  const current = () => active ?? source.getSnapshot();
  let state: object | undefined;
  return {
    ...source,
    get state() {
      if (!state || Array.isArray(state) !== Array.isArray(current())) {
        state = createState({
          current, write, transaction, adopt: snapshots.adopt, detach: snapshots.detach, fail: () => fail(),
        });
      }
      return state as Draft<S>;
    },
    transaction, batch: transaction, setValue: write,
    replace(value) {
      if (active) {
        failed = true;
        throw new Error('Use mutations on the draft inside a transaction');
      }
      publish(snapshots.root(value));
    },
  };
}
