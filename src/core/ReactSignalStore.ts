import { Immer, type Draft, type Immutable } from 'immer';
import type { Key } from '../internal/path.js';
import { createState } from '../proxy/state.js';
import { createSnapshots } from './snapshots.js';
import { createSubscriptions } from './subscriptions.js';
import type { ReactSignalStore } from './types.js';

const immer = new Immer({autoFreeze: false});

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

  function transaction(mutate: (draft: Draft<S>) => void) {
    if (active) return invoke(mutate, active);
    failed = false;
    const next = immer.produce(source.getSnapshot() as unknown as S, draft => {
      active = draft;
      try { invoke(mutate, draft); }
      finally { active = undefined; }
      if (failed) throw new Error('Store transaction rolled back after a nested failure');
    });
    publish(snapshots.root(next));
  }

  function write(path: readonly Key[], input: unknown, array?: boolean) {
    if (!path.length) {
      if (active) failed = true;
      throw new TypeError('A store path cannot be empty');
    }
    if (active) return transaction(draft => snapshots.writeDraft(draft, path, input, array));
    publish(snapshots.writeSnapshot(source.getSnapshot(), path, input, array) as Immutable<S>, path);
  }

  const current = () => active ?? source.getSnapshot();
  let state: object | undefined;
  return {
    ...source,
    get state() {
      if (!state || Array.isArray(state) !== Array.isArray(current())) {
        state = createState({current, write, transaction, detach: snapshots.detach, fail() {
          if (active) failed = true;
          throw new TypeError('Unsupported store state operation. Use assignment or splice for array edits.');
        }});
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
