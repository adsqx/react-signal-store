import assert from 'node:assert/strict';
import test from 'node:test';
import { createReactSignalStore, createStore } from '../src/core.js';
import { jsnq } from '../src/jsnq.js';

test('state follows literal keys and uses the same indexed commit as setValue', () => {
  const store = createReactSignalStore({'a.b': {n: 1}, a: {b: {n: 2}}, '': 3, batch: 'data'});
  const before = store.getSnapshot();
  const log: string[] = [];
  store.subscribePath(['a.b', 'n'], () => log.push('literal'));
  store.subscribePath(['a', 'b', 'n'], () => log.push('nested'));
  store.subscribePath([], () => log.push('root'));
  const {state} = store;
  const handle = state['a.b'];
  assert.equal(state, store.state);
  assert.equal(handle, state['a.b']);
  state['a.b'] = handle;
  handle.n = 1;
  assert.equal(store.getSnapshot(), before);
  handle.n++;
  assert.equal(store.getSnapshot().a, before.a);
  assert.ok(Object.isFrozen(store.getSnapshot()['a.b']));
  assert.deepEqual(log.splice(0), ['literal', 'root']);
  store.setValue(['a.b'], {n: 9});
  assert.equal(handle.n, 9);
  store.batch(() => {
    state.a.b.n = 11;
    state[''] = 1;
    state.batch = 'ordinary field';
  });
  assert.deepEqual(log, ['literal', 'root', 'nested', 'root']);
  assert.deepEqual(store.getSnapshot(), {'a.b': {n: 9}, a: {b: {n: 11}}, '': 1, batch: 'ordinary field'});
  assert.equal(store.getServerSnapshot(), before);
  assert.equal(before['a.b'].n, 1);
});

test('direct writes share the active draft, JSNQ mutation and one publication', () => {
  const store = createReactSignalStore({rows: [{id: 1, n: 1}], count: 0});
  const rows = jsnq(store, ['rows']);
  const before = store.getSnapshot();
  const first = store.state.rows[0]!;
  const events: unknown[] = [];
  store.subscribe(() => events.push(store.getSnapshot()));
  store.batch(state => {
    state.count = 1;
    first.n++;
    assert.equal(state.rows[0]?.n, 2);
    rows.$mutate(rows.where('id', '===', 1), rows.update('n', n => n * 2));
    assert.equal(first.n, 4);
    store.state.rows.push({id: 2, n: 1});
    store.state.count += state.rows.length;
    assert.equal(store.getSnapshot(), before);
    assert.equal(rows.$queryOne()?.n, 1);
  });
  assert.deepEqual(events, [{rows: [{id: 1, n: 4}, {id: 2, n: 1}], count: 3}]);
});

test('state detaches external inputs, nested handles and removed array values', () => {
  type Row = {child: {n: number}};
  const store = createReactSignalStore({rows: [] as Row[], row: {child: {n: 0}}});
  const other = createReactSignalStore({n: 5});
  const input = {child: {n: 1}};
  const {state} = store;
  store.batch(d => {
    state.row = input;
    state.rows.push(input, {child: state.row.child}, {child: other.state});
    state.row.child.n++;
    d.rows[0]!.child.n = 3;
    state.rows[2]!.child.n++;
    assert.equal(state.rows[1]?.child.n, 1);
  });
  assert.equal(input.child.n, 1);
  assert.equal(other.getSnapshot().n, 5);
  assert.equal(state.row.child.n, 2);
  assert.deepEqual(state.rows.map(row => row.child.n), [3, 1, 6]);
  const old = store.getSnapshot();
  const popped = state.rows.pop()!;
  const [cut] = state.rows.splice(0, 1, input);
  popped.child.n++;
  cut!.child.n++;
  assert.equal(old.rows[0]?.child.n, 3);
  assert.equal(old.rows[2]?.child.n, 6);
  assert.equal(state.rows[0]?.child.n, 1);
  assert.ok(Object.isFrozen(store.getSnapshot().rows[0]?.child));
});

test('native array operations work on roots, return the live receiver and notify once each', () => {
  const store = createReactSignalStore([{n: 3}, {n: 1}]);
  let commits = 0;
  store.subscribe(() => commits++);
  const array = store.state;
  const first = array[0]!;
  assert.equal(array.sort((a, b) => a.n - b.n), array);
  assert.equal(first.n, 1);
  assert.equal(array.reverse(), array);
  assert.equal(array.push({n: 7}, {n: 8}), 4);
  assert.equal(array.unshift({n: 0}), 5);
  assert.equal(array.shift()?.n, 0);
  assert.equal(array.copyWithin(1, 2), array);
  assert.equal(array.fill({n: 9}, 2, 4), array);
  assert.deepEqual([...array].map(row => row.n), [3, 7, 9, 9]);
  array.length = 2;
  array[array.length] = {n: 2};
  assert.equal(commits, 9);
  assert.deepEqual(store.getSnapshot(), [{n: 3}, {n: 7}, {n: 2}]);
  assert.equal(array.includes(first), true);
  assert.equal(array.find(row => row.n === 7), array[1]);
  assert.equal(Array.isArray(array), true);
  assert.deepEqual(Object.keys(array), ['0', '1', '2']);
  assert.deepEqual(Reflect.ownKeys(array), ['0', '1', '2', 'length']);
  assert.equal('2' in array, true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(array, 'length'), {
    value: 3, writable: true, enumerable: false, configurable: false,
  });
  assert.equal(Object.getOwnPropertyDescriptor(array, '0')?.value, first);
  assert.equal(JSON.stringify(array), JSON.stringify(store.getSnapshot()));
});

test('unsupported writes cannot change a snapshot or mutate a proxy target', () => {
  const store = createReactSignalStore({rows: [1, 2], meta: {n: 1}});
  const before = store.getSnapshot();
  const {state} = store;
  let touched = false;
  const bad = {get n() { touched = true; return 3; }};
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const change of [
    () => { state.rows.length = 4; },
    () => { state.rows[3] = 4; },
    () => { delete state.rows[0]; },
    () => { state.rows.push(Infinity); },
    () => { state.meta = bad; },
    () => Reflect.set(state, 'meta', cyclic),
    () => Reflect.set(state, 'meta', JSON.parse('{"nested":{"__proto__":{}}}')),
    () => Reflect.set(state, '__proto__', {}),
    () => Reflect.set(state, 'constructor', {}),
    () => Reflect.set(state, Symbol('ignored'), 1),
    () => Object.setPrototypeOf(state, null),
    () => Object.defineProperty(state, 'x', {value: 1}),
    () => Object.preventExtensions(state),
  ]) {
    assert.throws(change);
    assert.equal(store.getSnapshot(), before);
  }
  assert.equal(touched, false);
  assert.equal(Object.getPrototypeOf(state), Object.prototype);
  assert.deepEqual(Object.keys(state), ['rows', 'meta']);
});

test('caught state failures roll back prior writes, array mutations and inserted data', () => {
  const store = createReactSignalStore({rows: [{n: 0}, {n: 1}], count: 1});
  const before = store.getSnapshot();
  const external = {n: 4};
  let calls = 0;
  store.subscribe(() => calls++);
  const {state} = store;
  for (const change of [
    () => { state.rows[7] = {n: 1}; },
    () => { state.rows.push({n: NaN}); },
    () => { state.rows.length = 5; },
    () => { state.rows.sort(() => { throw Error('abort'); }); },
    () => { delete state.rows[1]; },
  ]) {
    assert.throws(() => store.batch(d => {
      d.count++;
      state.rows.push(external);
      state.rows[2]!.n++;
      try { change(); } catch { /* the outer transaction must still roll back */ }
    }), /rolled back/);
    assert.equal(store.getSnapshot(), before);
    assert.equal(external.n, 4);
    assert.equal(calls, 0);
  }
});

test('held state handles fail safely on deletion and incompatible replacements', () => {
  type Shape = {data?: {n: number} | number[]};
  const store = createReactSignalStore<Shape>({data: {n: 1}});
  const {state} = store;
  const branch = state.data!;
  assert.ok(!Array.isArray(branch));
  delete state.data;
  assert.deepEqual(Object.keys(state), []);
  assert.throws(() => { branch.n = 2; }, /missing/);
  state.data = [1];
  assert.throws(() => { branch.n = 3; }, /container/);
  const oldArray = state.data;
  store.replace({data: {n: 5}});
  assert.throws(() => oldArray.push(1), /container/);
  assert.equal(branch.n, 5);
  assert.deepEqual(store.getSnapshot(), {data: {n: 5}});
});

test('wide frozen arrays keep all untouched rows and previous snapshots on an indexed edit', () => {
  const store = createReactSignalStore({rows: Array.from({length: 4096}, (_, i) => ({n: i}))});
  const old = store.getSnapshot().rows;
  store.state.rows[2048]!.n = -1;
  const next = store.getSnapshot().rows;
  assert.ok(Object.isFrozen(next));
  assert.equal(next.length, old.length);
  assert.equal(old[2048]!.n, 2048);
  assert.equal(next[2048]!.n, -1);
  for (let i = 0; i < old.length; i++) if (i !== 2048) assert.equal(next[i], old[i]);
});

test('the common factory creates independent stores with typed writes', () => {
  const a = createStore({user: {name: 'Ann'}});
  const b = createStore({user: {name: 'Bob'}});
  a.state.user.name = 'Ada';
  a.batch(state => { state.user.name += '!'; });
  assert.equal(a.getSnapshot().user.name, 'Ada!');
  assert.equal(b.getSnapshot().user.name, 'Bob');
});
