import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../src/core.js';
import { jsnq } from '../src/jsnq.js';

const row = (id: number) => ({id, score: id, meta: {count: 0}});
type Row = ReturnType<typeof row>;

test('a retained draft follows the moved row while a state handle follows its index', () => {
  const store = createStore<readonly Row[]>([row(1), row(2), row(3), row(4)]);
  const before = store.getSnapshot();
  const first = store.state[0]!;
  store.batch(rows => {
    const held = rows[0]!;
    const meta = held.meta;
    rows.reverse();
    assert.equal(first.id, 4);
    first.score++;
    held.score += 10;
    assert.equal(rows[3]!.score, 11);
    rows.splice(2, 1);
    store.batch(inner => {
      inner.sort((a, b) => a.id - b.id);
      meta.count++;
      assert.equal(first.meta.count, 1);
    });
    assert.equal(store.getSnapshot(), before);
  });
  const after = store.getSnapshot();
  assert.deepEqual(after, [
    {id: 1, score: 11, meta: {count: 1}}, row(3), {...row(4), score: 5},
  ]);
  assert.equal(after[1], before[2]);
  assert.equal(after[2]!.meta, before[3]!.meta);
  assert.ok(Object.isFrozen(after[0]!.meta));
  assert.deepEqual(before, [row(1), row(2), row(3), row(4)]);
});

test('editing a removed draft row cannot change its replacement or the detached result', () => {
  const store = createStore({rows: [row(1), row(2), row(3)]});
  const before = store.getSnapshot();
  const replacement = Object.freeze({...row(4), meta: Object.freeze({count: 0})});
  store.batch(draft => {
    const held = draft.rows[1]!;
    held.meta.count++;
    const [cut] = store.state.rows.splice(1, 1, replacement);
    held.meta.count++;
    draft.rows[1]!.meta.count += 3;
    assert.equal(cut!.meta.count, 1);
  });
  const after = store.getSnapshot();
  assert.equal(after.rows[0], before.rows[0]);
  assert.equal(after.rows[2], before.rows[2]);
  assert.deepEqual(after.rows[1], {id: 4, score: 4, meta: {count: 3}});
  assert.deepEqual(before.rows[1], row(2));
  assert.deepEqual(replacement, row(4));
});

function edit(rows: Row[], step: number, op: number, index: number) {
  rows[index]!.meta.count++;
  switch (op) {
    case 0: rows.reverse(); break;
    case 1: rows.splice(index, 1, row(step)); break;
    case 2: rows.sort((a, b) => a.score - b.score); break;
    case 3: rows.shift(); rows.push(row(step)); break;
    case 4: rows.pop(); rows.unshift(row(step)); break;
    case 5:
      // Overlap the ranges, then remove the duplicate before editing again.
      rows.copyWithin(1, 0, rows.length - 1);
      rows[0] = row(step);
      break;
    case 6: rows[index] = row(step); break;
  }
  rows[index]!.score += step;
}

test('mixed draft and state batches match a plain array across successive commits', () => {
  const model = Array.from({length: 17}, (_, i) => row(-i - 1));
  const store = createStore({rows: model, other: {stable: true}});
  const initial = store.getSnapshot();
  let commits = 0;
  store.subscribe(() => commits++);
  let seed = 41;
  const next = () => seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  for (let batch = 1; batch <= 40; batch++) {
    const previous = store.getSnapshot();
    const expectedPrevious = structuredClone(model);
    store.batch(draft => {
      for (let i = 0; i < 21; i++) {
        const step = (batch - 1) * 21 + i + 1;
        const op = next() % 7, index = next() % model.length;
        edit(model, step, op, index);
        edit(i % 2 ? store.state.rows : draft.rows, step, op, index);
        assert.equal(draft.rows[index]!.score, model[index]!.score, `step ${step}`);
      }
      assert.equal(store.getSnapshot(), previous);
    });
    const current = store.getSnapshot();
    assert.deepEqual(current.rows, model, `batch ${batch}`);
    assert.equal(current.other, initial.other);
    assert.deepEqual(previous.rows, expectedPrevious);
    assert.equal(commits, batch);
  }
});

test('a failed batch discards reordered rows and JSNQ edits before the next commit', () => {
  const store = createStore({rows: [row(1), row(2), row(3)]});
  const rows = jsnq(store, ['rows']);
  const one = rows.where('id', '===', 1);
  const live = rows.$liveQueryOne(one);
  const before = store.getSnapshot();
  const events: number[] = [];
  live.subscribe(value => events.push(value!.score));
  function reorder() {
    store.batch(draft => {
      draft.rows.reverse();
      store.setValue(['rows', 2, 'score'], 20);
      rows.$mutate(one, rows.update('score', n => n + 1));
      assert.equal(draft.rows[2]!.score, 21);
      assert.equal(live.getSnapshot(), before.rows[0]);
    });
  }
  assert.throws(() => store.batch(() => {
    reorder();
    try { store.setValue(['rows', 1, 'score'], Infinity); } catch { /* still aborts */ }
  }), /rolled back/);
  assert.equal(store.getSnapshot(), before);
  assert.equal(live.getSnapshot(), before.rows[0]);
  assert.deepEqual(events, []);
  reorder();
  const after = store.getSnapshot();
  assert.equal(after.rows[0], before.rows[2]);
  assert.equal(after.rows[1], before.rows[1]);
  assert.equal(live.getSnapshot(), after.rows[2]);
  assert.deepEqual(events, [21]);
});

test('fresh assignments are detached immediately on commit and rollback', () => {
  const store = createStore({one: row(1), rows: [row(2)]});
  const external = row(9);
  for (const abort of [true, false]) {
    const before = store.getSnapshot();
    const update = () => store.batch(d => {
      d.one = external;
      d.one.meta.count += 2;
      d.rows.push(external);
      d.rows[1]!.meta.count++;
      store.state.rows.push(store.state.one);
      d.rows[2]!.meta.count++;
      assert.equal(d.one.meta.count, 2);
      assert.equal(d.rows[1]!.meta.count, 1);
      assert.equal(d.rows[2]!.meta.count, 3);
      if (abort) throw Error('discard');
    });
    if (abort) {
      assert.throws(update, /discard/);
      assert.equal(store.getSnapshot(), before);
    } else update();
    assert.deepEqual(external, row(9));
    assert.equal(Object.isFrozen(external.meta), false);
  }
  assert.equal(store.getSnapshot().rows[1]!.meta.count, 1);
  assert.ok(Object.isFrozen(store.getSnapshot().one.meta));
});

test('callback handles expire and invalid imports never invoke getters or publish', () => {
  const store = createStore({rows: [row(1)], n: 1});
  let stale!: Row, calls = 0, touched = false;
  store.subscribe(() => calls++);
  store.batch(d => { stale = d.rows[0]!; stale.score++; });
  assert.throws(() => stale.score, TypeError);
  const old = store.getSnapshot();
  const bad = Object.defineProperty(row(5), 'id', {get() { touched = true; return 3; }});
  for (const input of [bad, new Date(), JSON.parse('{"nested":{"constructor":1}}'), {value: NaN}]) {
    assert.throws(() => store.batch(d => {
      stale = d.rows[0]!;
      d.n = 5;
      try { Reflect.set(d.rows, '0', input); } catch { /* cannot rescue a rejected write */ }
    }), /rolled back/);
    assert.throws(() => stale.score, TypeError);
  }
  assert.throws(() => store.batch(d => { d.rows[3] = row(4); }), /dense/);
  assert.throws(() => store.batch(d => { Reflect.set(d, 'loop', d); }), /Cyclic/);
  assert.throws(() => store.batch(d => { Object.defineProperty(d, 'n', {value: 9}); }), TypeError);
  assert.equal(touched, false);
  assert.equal(store.getSnapshot(), old);
  assert.equal(calls, 1);
});

test('sparse path dispatch respects checkpoints, deletions and moved objects', () => {
  const store = createStore({rows: Array.from({length: 128}, (_, i) => row(i))});
  const queries = jsnq(store, ['rows']);
  const calls = new Set<string>();
  for (let i = 0; i < 128; i++) {
    for (const key of ['score', 'id'] as const) {
      store.subscribePath(['rows', i, key], () => calls.add(i + key));
    }
  }
  store.subscribePath(['rows', 'length'], () => calls.add('length'));
  store.batch(d => {
    d.rows[2]!.score++;
    queries.$mutate(queries.where('id', '===', 3), queries.update('score', 20));
    d.rows[2]!.score++;
    d.rows[4]!.score++;
  });
  assert.deepEqual(calls, new Set(['2score', '3score', '4score']));
  calls.clear();
  store.batch(d => {
    const a = d.rows[14]!, b = d.rows[17]!;
    void b.meta.count;
    d.rows[14] = b;
    d.rows[17] = a;
    d.rows.length = 127;
  });
  assert.deepEqual(calls, new Set(['14score', '14id', '17score', '17id', '127score', '127id', 'length']));
});

test('read-only transactions keep root identity and cannot leak a mutable descriptor', () => {
  const store = createStore({rows: [row(7)]});
  const before = store.getSnapshot();
  let descriptor!: Row;
  store.batch(d => {
    descriptor = Object.getOwnPropertyDescriptor(d.rows, '0')!.value;
    assert.equal(descriptor, d.rows[0]);
    assert.equal(JSON.stringify(d), JSON.stringify(before));
    assert.deepEqual(Object.keys(d.rows), ['0']);
    d.rows[0] = d.rows[0]!;
    d.rows[0]!.score = 7;
  });
  assert.equal(store.getSnapshot(), before);
  assert.throws(() => { descriptor.score++; }, TypeError);
});

test('live array insertions resolve every input before indexes start moving', () => {
  const store = createStore([row(1), row(2), row(3)]);
  const {state} = store;
  state.unshift(state[1]!);
  assert.deepEqual(state.map(r => r.id), [2, 1, 2, 3]);
  state.splice(0, 3, state[3]!, { ...row(5), meta: state[1]!.meta });
  assert.deepEqual(state.map(r => r.id), [3, 5, 3]);
  state[0]!.score++;
  assert.equal(state[2]!.score, 3);
});

test('setValue, state assignment and state push copy a pending callback handle', () => {
  const store = createStore([row(1), row(2), row(3)]);
  store.batch(d => {
    const source = d[0]!;
    source.score = 10;
    store.state[1] = source;
    store.setValue([2], source);
    store.state.push(source);
    source.score++;
    d[1]!.score++;
    d[2]!.score += 2;
  });
  assert.deepEqual(store.getSnapshot().map(r => r.score), [11, 11, 12, 10]);
});

test('filter and object spread retain embedded row handles and unchanged nodes', () => {
  const store = createStore({rows: [row(1), row(2), row(3)], user: row(4)});
  const before = store.getSnapshot();
  store.batch(d => {
    const first = d.rows[0]!;
    d.rows = d.rows.filter(r => r.id !== 2);
    first.score++;
    d.user = {...d.user, score: 9};
  });
  assert.equal(store.getSnapshot().rows[0]!.score, 2);
  assert.equal(store.getSnapshot().rows[1], before.rows[2]);
  assert.equal(store.getSnapshot().user.meta, before.user.meta);
  const next = store.getSnapshot();
  store.batch(d => {
    void d.rows[0];
    d.rows[0] = next.rows[0]!;
  });
  assert.equal(store.getSnapshot(), next);
});

test('direct mutators capture live inputs before moving and fill shares the inserted value', () => {
  const store = createStore([row(1), row(2), row(3)]);
  const external = row(9);
  store.batch(d => {
    d.unshift(store.state[1]!);
    assert.deepEqual(d.map(r => r.id), [2, 1, 2, 3]);
    store.state.fill(external);
    d[0]!.score++;
    assert.deepEqual(d.map(r => r.score), [10, 10, 10, 10]);
  });
  assert.deepEqual(external, row(9));
  assert.deepEqual(store.getSnapshot().map(r => r.score), [10, 10, 10, 10]);
});
