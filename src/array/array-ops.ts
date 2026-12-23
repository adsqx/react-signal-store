import { asParent, readKeys } from '../internal/path.js';

const mutations = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift']);
export const isMutation = (key: string) => mutations.has(key);

export function prepareInserts(method: string, args: unknown[], take: (value: unknown) => unknown) {
  if (method === 'fill') args[0] = take(args[0]);
  else if (method === 'splice' || method === 'push' || method === 'unshift') {
    for (let i = method === 'splice' ? 2 : 0; i < args.length; i++) args[i] = take(args[i]);
  }
}

export interface MutationHost {
  transaction(apply: (root: unknown) => void): void;
  adopt(value: unknown): unknown;
  detach(value: unknown): unknown;
}

/** One native operation, one transaction. Detached inserts are safe to edit in
 * the same batch. Removed values outlive the revocable transaction handles. */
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
    // Resolve live handles before native shifts or truncation change their paths.
    // These frozen imports are already owned when the transaction sees them.
    prepareInserts(method, args, host.adopt);
    const operation = array[method];
    if (typeof operation !== 'function') throw new TypeError('Invalid array operation');
    const value = Reflect.apply(operation, array, args);
    result = value === array ? receiver : host.detach(value);
  });
  return result;
}
