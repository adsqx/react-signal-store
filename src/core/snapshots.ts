import type { Immutable } from 'immer';
import { asKey, asParent, isIndex, writeKey, type Key, type RecordShape } from '../internal/path.js';
import { unwrap } from '../internal/views.js';

// Validated snapshot arrays are dense. Spread avoids V8's generic frozen slice.
export const shallowCopy = (parent: RecordShape) =>
  (Array.isArray(parent) ? [...parent] : {...parent}) as RecordShape;

// Callback assignments can embed other transaction handles in ordinary arrays
// or records. The importer may preserve those links during the validation walk.
export type Capture = (value: object, path: readonly string[]) => object | undefined;

export function dataProperty(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor?.enumerable || !('value' in descriptor))
    throw new TypeError('Store values must be enumerable data properties');
  return descriptor.value;
}

/** Each store only trusts branches it has validated and frozen itself. */
export function createSnapshots<S extends object>() {
  const owned = new WeakSet<object>();

  function freeze(value: RecordShape): RecordShape {
    owned.add(value);
    return Object.freeze(value);
  }

  function copy(input: unknown, mutable: boolean, ancestors?: Set<object>,
                capture?: Capture, path?: string[]): unknown {
    const value = unwrap(input);
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || value === undefined) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object') throw new TypeError('Store values must be plain data and finite numbers');
    if (!mutable && owned.has(value)) return value;
    if (value !== input) capture = undefined; // live views import by value
    if (capture && path) {
      const linked = capture(value, path);
      if (linked) return linked;
    }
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
      if (capture) (path ??= []).push(key);
      out[key] = copy(dataProperty(value, key), mutable, ancestors, capture, path);
      if (capture) path!.pop();
    }
    ancestors.delete(value);
    return mutable ? out : freeze(out);
  }

  function root(value: S) {
    if (value === null || typeof value !== 'object') throw new TypeError('Store root must be an object or array');
    return copy(value, false) as Immutable<S>;
  }

  const adopt = (value: unknown, capture?: Capture) => copy(value, false, undefined, capture);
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
      if (!present || !Object.is(current, value)) parent[key] = adopt(value);
    }
  }

  // Rebuild only the validated ancestors on the way back from the leaf.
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
    const updated = shallowCopy(parent);
    updated[key] = value;
    return freeze(updated);
  }

  return {root, freeze, adopt, detach, writeDraft, writeSnapshot};
}
