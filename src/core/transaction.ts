import { asKey, isIndex, type RecordShape } from '../internal/path.js';
import { unwrap } from '../internal/views.js';
import { prepareInserts } from '../array/array-ops.js';
import { shallowCopy, type Capture } from './snapshots.js';

interface Scope {
  adopt(value: unknown, capture?: Capture): unknown;
  freeze(value: RecordShape): RecordShape;
  fail(error?: unknown): never;
  nodes: Branch[];
  pass: number;
}

// Callback handles follow their object through reorders. Live state handles
// resolve their original path. Neither exposes mutable storage.
const branches = new WeakMap<object, Branch>();

export function transactionBranch(value: object) {
  return branches.get(value);
}

/** A branch starts as an owned snapshot. Only the first change needs a shallow
 * copy. Children are tracked by visited keys, never by scanning a wide array. */
class Branch implements ProxyHandler<object> {
  readonly proxy: object;
  readonly revoke: () => void;
  readonly original: object;
  children?: Map<string, Branch>;
  direct = false;
  private pending?: RecordShape;
  private sparse = false;
  private visiting = false;
  private finished = 0;
  private readonly array: boolean;

  constructor(private readonly scope: Scope, private base: RecordShape) {
    this.original = base;
    this.array = Array.isArray(base);
    const handle = Proxy.revocable(this.array ? [] : {}, this);
    this.proxy = handle.proxy;
    this.revoke = handle.revoke;
    branches.set(this.proxy, this);
    scope.nodes.push(this);
  }

  private edit(direct = true) {
    if (direct) this.direct = true;
    return this.pending ??= shallowCopy(this.base);
  }

  private child(key: string, value: RecordShape) {
    let child = this.children?.get(key);
    if (!child) {
      child = new Branch(this.scope, value);
      (this.children ??= new Map()).set(key, child);
    }
    return child;
  }

  // Preserve embedded references in expressions such as rows.filter(...)
  // and object spread. External data still crosses the validation boundary.
  private capture(input: unknown): unknown {
    if (input === null || typeof input !== 'object') return this.scope.adopt(input);
    if (branches.get(input)?.scope === this.scope) return input;
    let links: [readonly string[], Branch][] | undefined;
    const value = this.scope.adopt(input, (object, path) => {
      const linked = branches.get(object);
      if (linked?.scope !== this.scope) return undefined;
      (links ??= []).push([path.slice(), linked]);
      return linked.base;
    }) as RecordShape;
    if (!links) return value;
    const wrapper = new Branch(this.scope, value);
    for (const [path, linked] of links) {
      let parent = wrapper;
      for (let i = 0; i < path.length - 1; i++) {
        const key = path[i]!;
        parent = parent.child(key, parent.base[key] as RecordShape);
      }
      (parent.children ??= new Map()).set(path[path.length - 1]!, linked);
    }
    return wrapper.proxy;
  }

  get(target: object, key: PropertyKey, receiver: object): unknown {
    const data = this.pending ?? this.base;
    if (this.array && (key === 'splice' || key === 'unshift' || key === 'fill' || key === 'push'))
      return insertingMethods[key];
    if (typeof key !== 'string' || !Object.hasOwn(data, key)) return Reflect.get(target, key, receiver);
    const value = data[key];
    if (value === null || typeof value !== 'object') return value;
    return this.child(key, value as RecordShape).proxy;
  }

  prepare(method: string, args: unknown[]) {
    // Capture sources before the array starts shifting. Fill repeats a single
    // object reference, just as a plain array would during the callback.
    try {
      prepareInserts(method, args, input => {
        const value = this.capture(input);
        return method === 'fill' && value !== null && typeof value === 'object' && !branches.has(value)
          ? new Branch(this.scope, value as RecordShape).proxy : value;
      });
    } catch (error) { this.scope.fail(error); }
  }

  set(_target: object, key: string | symbol, input: unknown): boolean {
    try { return this.assign(key, input); }
    catch (error) { return this.scope.fail(error); }
  }

  private assign(key: string | symbol, input: unknown): boolean {
    if (typeof key !== 'string') return this.scope.fail();
    const data = this.pending ?? this.base;
    if (this.array) {
      const length = data.length as number;
      if (key === 'length') {
        if (input === length) return true;
        if (typeof input !== 'number' || !Number.isInteger(input) || input < 0 || input > 0xffffffff)
          throw new RangeError('Invalid array length');
        this.edit().length = input;
        if (input > length) this.sparse = true;
        else if (this.children) for (const index of this.children.keys()) {
          if (Number(index) >= input) this.children.delete(index);
        }
        return true;
      }
      if (!isIndex(key)) return this.scope.fail();
      // Native unshift/splice may write beyond the tail before filling a gap.
      if (Number(key) > length) this.sparse = true;
    } else asKey(key);

    const previous = this.children?.get(key);
    if (previous && previous.proxy === unwrap(input)) return true;
    if (Object.hasOwn(data, key) && Object.is(data[key], input) &&
        (!previous || previous.snapshot() === input)) return true;
    const value = this.capture(input);
    const linked = value !== null && typeof value === 'object' ? branches.get(value) : undefined;
    if (linked) (this.children ??= new Map()).set(key, linked);
    else this.children?.delete(key);
    this.edit()[key] = linked ? linked.base : value;
    return true;
  }

  deleteProperty(_target: object, key: string | symbol): boolean {
    if (typeof key !== 'string' || (this.array && !isIndex(key))) return this.scope.fail();
    try { asKey(key); } catch (error) { return this.scope.fail(error); }
    if (!Object.hasOwn(this.pending ?? this.base, key)) return true;
    if (this.array) this.sparse = true;
    this.children?.delete(key);
    return delete this.edit()[key];
  }

  has(_target: object, key: PropertyKey) { return Reflect.has(this.pending ?? this.base, key); }
  ownKeys() { return Reflect.ownKeys(this.pending ?? this.base); }
  getOwnPropertyDescriptor(target: object, key: PropertyKey) {
    if (!Object.hasOwn(this.pending ?? this.base, key)) return undefined;
    const length = this.array && key === 'length';
    return {value: this.get(target, key, this.proxy), enumerable: !length, writable: true, configurable: !length};
  }
  defineProperty(): never { return this.scope.fail(); }
  setPrototypeOf(): never { return this.scope.fail(); }
  preventExtensions(): never { return this.scope.fail(); }

  // JSNQ may take an intermediate immutable checkpoint. Subsequent edits start
  // a fresh copy without invalidating any handles held by the outer callback.
  snapshot(pass = ++this.scope.pass): RecordShape {
    // Moved or duplicated handles can have more than one live reference.
    if (this.finished === pass) return this.base;
    if (this.visiting) throw new TypeError('Cyclic store state');
    if (this.children) {
      this.visiting = true;
      for (const [key, child] of this.children) {
        const next = child.snapshot(pass);
        if ((this.pending ?? this.base)[key] !== next) this.edit(false)[key] = next;
      }
      this.visiting = false;
    }
    this.finished = pass;
    if (!this.pending) return this.base;
    if (this.sparse && Object.keys(this.pending).length !== this.pending.length)
      throw new TypeError('Store arrays must be dense');
    this.base = this.scope.freeze(this.pending);
    this.pending = undefined;
    this.sparse = false;
    return this.base;
  }
}

export function editSnapshot(base: object, owner: Pick<Scope, 'freeze' | 'adopt'>,
                             fail: (error?: unknown) => never, edit: (root: object) => void) {
  const scope: Scope = {adopt: owner.adopt, freeze: owner.freeze, fail, nodes: [], pass: 0};
  const root = new Branch(scope, base as RecordShape);
  try {
    edit(root.proxy);
    return {snapshot: root.snapshot(), changes: root};
  } finally {
    for (const node of scope.nodes) {
      branches.delete(node.proxy);
      node.revoke();
    }
  }
}

// Use the call receiver so borrowing a native method does not bind it to a
// particular transaction or keep that transaction alive.
const insertingMethods = Object.fromEntries(['push', 'unshift', 'splice', 'fill'].map(method => [
  method,
  function(this: object, ...args: unknown[]) {
    branches.get(this)?.prepare(method, args);
    return Reflect.apply(Reflect.get(Array.prototype, method), this, args);
  },
]));
