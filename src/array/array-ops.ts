import { asParent, readKeys } from '../internal/path.js';

const mutations = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift']);
export const isMutation = (key: string) => mutations.has(key);

export interface MutationHost {
  transaction(apply: (root: unknown) => void): void;
  detach(value: unknown): unknown;
}

/** One native operation, one transaction. Detached inserts are safe to edit in
 * the same batch. Removed values outlive Immer's revocable draft proxies. */
export function mutateArray(host: MutationHost, path: readonly string[], receiver: object,
                            method: string, args: unknown[]): unknown {
  let result: unknown;
  host.transaction(root => {
    const array = asParent(readKeys(root, path), true);
    if (method === 'length') {
      const length = args[0];
      if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > Number(array.length))
        throw new RangeError('Store arrays must stay dense. Length can only be shortened.');
      array.length = length;
      return;
    }
    if (method === 'push' || method === 'unshift') args = args.map(host.detach);
    else if (method === 'splice') {
      for (let i = 2; i < args.length; i++) args[i] = host.detach(args[i]);
    } else if (method === 'fill') args[0] = host.detach(args[0]);
    const value = Reflect.apply(Reflect.get(Array.prototype, method), array, args);
    result = value === array ? receiver : host.detach(value);
  });
  return result;
}
