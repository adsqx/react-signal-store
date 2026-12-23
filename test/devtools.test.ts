import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../src/core.js';
import { createReactDevtools, type DevToolsEvent } from '../src/devtools.js';

const make = () => createStore({ user: { name: 'private', age: 30 }, list: [{ id: 1 }], tick: 0 });

test('commit metadata, batched updates, rollback, replay, and detached store', () => {
  const store = make(), watch = createReactDevtools(store, { storeName: 'demo' });
  assert.equal(store.listenerCount(), 1);
  assert.equal(watch.action$.get(), null);
  const seen: DevToolsEvent[] = [];
  const first = watch.action$.subscribe(event => seen.push(event));
  store.batch(state => {
    state.user.name = 'confidential';
    store.batch(inside => { inside.tick++; inside.tick++; });
  });
  store.state.tick = 2;
  assert.throws(() => store.batch(state => { state.tick++; throw Error('abort'); }));
  assert.deepEqual(seen, [{ type: 'COMMIT', storeName: 'demo', payload: { sequence: 1 } }]);
  assert.equal(watch.action$.get(), seen[0]);
  assert(Object.isFrozen(seen[0]) && Object.isFrozen(seen[0]!.payload));
  first.unsubscribe(); first.unsubscribe();
  const late = watch.action$.subscribe(event => seen.push(event));
  assert.equal(seen[0], seen[1]);
  store.state.tick++;
  assert.equal(seen[2]?.payload.sequence, 2);
  watch.destroy(); watch.destroy(); late.unsubscribe();
  assert.equal(store.listenerCount(), 0);
  assert.equal(watch.action$.get(), null);
  watch.action$.subscribe(event => seen.push(event)).unsubscribe();
  store.state.tick++;
  assert.equal(seen.length, 3);
});

test('indexed watches deliver only changed paths, can redact, and handle missing indexes', () => {
  const store = make(), values: DevToolsEvent[] = [];
  const name = createReactDevtools(store, { path: ['user', 'name'] });
  const list = createReactDevtools(store, {
    path: ['list', 0, 'id'], label: 'first', project: value => value?.toFixed() ?? null,
  });
  list.action$.subscribe(event => values.push(event));
  store.state.user.name = 'other private value';
  store.state.tick++;
  assert.deepEqual(name.action$.get(), { type: 'PATH_CHANGE', payload: { sequence: 1 } });
  assert.equal(values.length, 0);
  store.batch(state => { state.list[0]!.id = 3; state.list[0]!.id = 4; });
  store.state.list.pop();
  assert.deepEqual(values, [
    { type: 'PATH_CHANGE', payload: { label: 'first', sequence: 1, value: '4' } },
    { type: 'PATH_CHANGE', payload: { label: 'first', sequence: 2, value: null } },
  ]);
  assert.equal(store.listenerCount(), 2);
  list.destroy(); name.destroy();
  assert.equal(store.listenerCount(), 0);
});

test('selector samples use the prior successful baseline and isolate failed projections and comparisons', () => {
  const store = make(), errors: string[] = [], events: DevToolsEvent[] = [];
  const watch = createReactDevtools(store, {
    select: state => {
      if (state.tick === 2) throw Error('bad selector');
      return { count: state.tick };
    },
    equals: (a, b) => {
      if (b.count === 3) throw Error('bad compare');
      return a.count === b.count;
    },
    project: selected => {
      if (selected.count === 4) throw Error('bad projection');
      return selected.count;
    },
    onError(_, source) { errors.push(source); throw Error('broken logger'); },
  });
  watch.action$.subscribe(event => events.push(event));
  store.state.user.age++;
  for (const tick of [1, 2, 3, 1, 4, 5]) store.state.tick = tick;
  assert.deepEqual(errors, ['selector', 'equality', 'projection']);
  assert.deepEqual(events, [
    { type: 'SELECTOR_CHANGE', payload: { sequence: 1, value: 1 } },
    { type: 'SELECTOR_CHANGE', payload: { sequence: 2 } },
    { type: 'SELECTOR_CHANGE', payload: { sequence: 3, value: 5 } },
  ]);
  watch.destroy();
});

test('subscriptions are independent even for the same callback, during replay and teardown', () => {
  const store = make(), watch = createReactDevtools(store), other = createReactDevtools(make());
  const seen: number[] = [];
  const record = (event: DevToolsEvent) => seen.push(event.payload.sequence);
  const stop = watch.action$.subscribe(record);
  watch.action$.subscribe(record);
  watch.action$.subscribe(() => { throw Error('subscriber'); });
  watch.action$.subscribe(() => {
    stop.unsubscribe();
    if (watch.action$.get()?.payload.sequence === 1) watch.action$.subscribe(record);
  });
  store.state.tick++;
  assert.deepEqual(seen, [1, 1, 1]);
  watch.action$.subscribe(() => { throw Error('replay'); }).unsubscribe();
  watch.action$.subscribe(event => { if (event.payload.sequence === 2) watch.destroy(); });
  watch.action$.subscribe(record);
  store.state.tick++;
  assert.deepEqual(seen, [1, 1, 1, 1, 2, 2]);
  assert.equal(other.action$.get(), null);
  assert.equal(watch.action$.get(), null);
  assert.equal(store.listenerCount(), 0);
  other.destroy();
});

test('custom sources without a path index and invalid projections cannot leak snapshots', () => {
  const store = make();
  const source = { ...store, subscribePath: undefined };
  const watch = createReactDevtools(source, {
    path: ['user'],
    // @ts-expect-error a snapshot object is not a scalar, even if a JS caller attempts to return one
    project: user => user,
  });
  store.state.tick++;
  assert.equal(watch.action$.get(), null);
  store.state.user.age++;
  assert.deepEqual(watch.action$.get(), { type: 'PATH_CHANGE', payload: { sequence: 1 } });
  watch.destroy();
  assert.equal(store.listenerCount(), 0);
});

test('types reject invalid or ambiguous subscriptions', () => {
  const store = make();
  if (false) {
    // @ts-expect-error unknown store key
    createReactDevtools(store, { path: ['user', 'price'] });
    // @ts-expect-error choose one source of events
    createReactDevtools(store, { path: ['tick'], select: () => 1 });
    // @ts-expect-error commit-only mode has no access to values
    createReactDevtools(store, { project: () => 'secret' });
  }
});

test('reentrant writes stay ordered, no replays after disposal or between independent observers', () => {
  const store = make(), watch = createReactDevtools(store, { path: ['tick'], project: n => n ?? 0 });
  const separate = createReactDevtools(store, { path: ['user', 'age'] });
  const order: number[] = [];
  watch.action$.subscribe(event => { if (event.payload.sequence === 1) store.state.tick++; });
  watch.action$.subscribe(event => { order.push(event.payload.value as number); });
  store.state.tick++;
  assert.deepEqual(order, [1, 2]);
  assert.equal(separate.action$.get(), null);
  watch.destroy();
  assert.equal(store.listenerCount(), 1);
  store.state.user.age++;
  assert.equal(separate.action$.get()?.payload.sequence, 1);
  separate.destroy();
  assert.equal(store.listenerCount(), 0);
});

test('a selector that fails on attach can establish its baseline later', () => {
  const store = make(), seen: DevToolsEvent[] = [];
  const watch = createReactDevtools(store, { select: state => {
    if (!state.tick) throw Error('unavailable');
    return state.user;
  } });
  watch.action$.subscribe(event => seen.push(event));
  store.state.tick++;
  store.state.tick++;
  store.state.user.age++;
  assert.deepEqual(seen, [{ type: 'SELECTOR_CHANGE', payload: { sequence: 1 } }]);
  watch.destroy();
  assert.equal(store.listenerCount(), 0);
});
