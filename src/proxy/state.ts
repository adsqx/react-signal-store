import { isMutation, mutateArray, type MutationHost } from '../array/array-ops.js';
import { asKey, asParent, readKeys } from '../internal/path.js';
import { views } from '../internal/views.js';

interface StateHost extends MutationHost {
  current(): unknown;
  write(path: readonly string[], value: unknown, array: boolean): void;
  fail(): never;
}

/** A handle follows a literal path through replacements, reorders and nested
 * transactions. The target supplies only the ordinary Object/Array prototype. */
function view(host: StateHost, path: readonly string[], array: boolean): object {
  const current = () => asParent(readKeys(host.current(), path), array);
  let children: Map<string, object> | undefined;
  function child(key: string, value: unknown) {
    if (value === null || typeof value !== 'object') return value;
    const array = Array.isArray(value);
    const hit = children?.get(key);
    if (hit && Array.isArray(hit) === array) return hit;
    const next = view(host, [...path, key], array);
    // Bound the retained paths of long-lived dynamic dictionaries.
    children ??= new Map();
    if (children.size >= 1024) children.clear();
    children.set(key, next);
    return next;
  }

  const proxy: object = new Proxy(array ? [] : {}, {
    get(target, key, receiver) {
      const data = current();
      if (typeof key === 'string') {
        if (Object.hasOwn(data, key)) return child(key, data[key]);
        if (array && isMutation(key)) return (...args: unknown[]) => mutateArray(host, path, proxy, key, args);
      }
      // Non-mutating native methods and iterators run against this live view.
      return Reflect.get(target, key, receiver);
    },
    set(_target, key, value) {
      if (typeof key !== 'string') return host.fail();
      if (array && key === 'length') mutateArray(host, path, proxy, key, [value]);
      else host.write([...path, key], value, array);
      return true;
    },
    deleteProperty(_target, key) {
      if (array || typeof key !== 'string') return host.fail();
      host.transaction(() => { delete current()[asKey(key)]; });
      return true;
    },
    has(_target, key) { return Reflect.has(current(), key); },
    ownKeys() { return Reflect.ownKeys(current()); },
    getOwnPropertyDescriptor(_target, key) {
      const data = current();
      if (typeof key !== 'string' || !Object.hasOwn(data, key)) return undefined;
      const length = array && key === 'length';
      return {value: child(key, data[key]), writable: true, enumerable: !length, configurable: !length};
    },
    defineProperty: host.fail,
    setPrototypeOf: host.fail,
    preventExtensions: host.fail,
  });
  views.set(proxy, current);
  return proxy;
}

export function createState(host: StateHost) {
  return view(host, [], Array.isArray(host.current()));
}
