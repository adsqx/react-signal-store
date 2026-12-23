import type { Immutable } from 'immer';
import { asKey, asParent, isIndex, writeKey, type Key, type RecordShape } from '../internal/path.js';
import { unwrap } from '../internal/views.js';

/** Each store only trusts branches it has validated and frozen itself. */
export function createSnapshots<S extends object>() {
  const owned = new WeakSet<object>();

  function freeze(value: RecordShape): RecordShape {
    owned.add(value);
    return Object.freeze(value);
  }

  function copy(input: unknown, mutable: boolean, ancestors?: Set<object>): unknown {
    const value = unwrap(input);
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || value === undefined) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object') throw new TypeError('Store values must be plain data and finite numbers');
    if (!mutable && owned.has(value)) return value;
    if (ancestors?.has(value)) throw new TypeError('Cyclic store state');
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      throw new TypeError('Store values must be plain objects or arrays');
    const out = (array ? [] : {}) as RecordShape;
    (ancestors ??= new Set()).add(value);
    const keys = Reflect.ownKeys(value);
    // Dense arrays have exactly one own key per index plus length.
    if (array && keys.length !== value.length + 1) throw new TypeError('Store arrays must be dense');
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || (array && !isIndex(key))) throw new TypeError('Invalid store state key');
      if (!array) asKey(key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor))
        throw new TypeError('Store values must be enumerable data properties');
      out[key] = copy(descriptor.value, mutable, ancestors);
    }
    ancestors.delete(value);
    return mutable ? out : freeze(out);
  }

  function root(value: S) {
    if (value === null || typeof value !== 'object') throw new TypeError('Store root must be an object or array');
    return copy(value, false) as Immutable<S>;
  }

  // Immer does not proxy freshly inserted objects. A later write in this batch
  // must never modify the caller's object, even when the batch rolls back.
  const detach = (value: unknown) => copy(value, true);

  function writeDraft(draft: unknown, path: readonly Key[], input: unknown, array?: boolean) {
    let current = draft;
    for (let i = 0; i < path.length; i++) {
      const last = i === path.length - 1;
      const parent = asParent(current, last ? array : undefined);
      const key = writeKey(parent, path[i]!);
      const present = Object.hasOwn(parent, key);
      current = present ? parent[key] : undefined;
      if (!last) continue;
      const value = unwrap(input);
      if (!present || !Object.is(current, value)) parent[key] = detach(value);
    }
  }

  // Rebuild only the validated ancestors on the way back from the leaf.
  // This avoids Immer proxies and temporary path stacks on single-field edits.
  function writeSnapshot(current: unknown, path: readonly Key[], input: unknown,
                         array?: boolean, index = 0): unknown {
    const last = index === path.length - 1;
    const parent = asParent(current, last ? array : undefined);
    const key = writeKey(parent, path[index]!);
    const present = Object.hasOwn(parent, key);
    const previous = present ? parent[key] : undefined;
    const next = last ? unwrap(input) : writeSnapshot(previous, path, input, array, index + 1);
    if (present && Object.is(previous, next)) return current;
    const value = last ? copy(next, false) : next;
    // Snapshot arrays are dense, plain and frozen. Spread copies their elements
    // without the slow generic Array#slice path on frozen arrays in V8.
    const updated = (Array.isArray(parent) ? [...parent] : {...parent}) as RecordShape;
    updated[key] = value;
    return freeze(updated);
  }

  return {root, detach, writeDraft, writeSnapshot};
}
