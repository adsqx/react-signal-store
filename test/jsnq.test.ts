import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteElement, deleteKey, moveTo, update, where } from '@adsq/jsnq';
import { createReactSignalStore } from '../src/core.js';
import { jsnq } from '../src/jsnq.js';

const seed = () => createReactSignalStore({
  groups: [{rows: [{id:1, data:'keep', points:3, meta:{n:1}}, {id:2, data:'change', points:1, meta:{n:2}}]}],
  count: 0,
});
const path = ['groups', 0, 'rows'] as const;

test('tuple path, raw reads, native operators and query-only transformations', () => {
  const store = seed(), rows = jsnq(store, path);
  const two = where('id','===',2);
  assert.equal(rows.$query().length,2);
  assert.equal(rows.$queryOne(two)?.data,'change');
  assert.equal(rows.$queryOne(where('id','===',9)),null);
  assert.equal(rows.$pipe(two).execute('count'),1);
  assert.deepEqual(rows.$query(two, update('points',9)).map(r => r.points),[9]);
  assert.equal(rows.$queryOne(two)?.points,1);
  const absent = jsnq(store,['groups',5,'rows']);
  assert.deepEqual(absent.$query(),[]);
  assert.throws(() => absent.$mutate(two,update('points',5)),/missing/i);
  assert.throws(() => jsnq(store, ['constructor'] as never).$query(),/unsafe/i);
});

test('one live commit, reference stability, reentrant reads and unsubscribe', () => {
  const store = seed(), rows = jsnq(store, path);
  const two = rows.where('id','===',2);
  const all = rows.$liveQuery(), selected = rows.$liveQueryOne(two);
  const first = all.getSnapshot(), previous = selected.getSnapshot();
  const events: number[] = [];
  const off = selected.subscribe((next, prev) => {
    assert.equal(prev,previous);
    assert.equal(next, selected.getSnapshot());
    events.push(next!.points);
  });
  assert.equal(store.listenerCount(),1);
  store.setValue(['count'],2);
  assert.equal(all.getSnapshot(),first);
  rows.$mutate(rows.where('id','===',1),rows.update('points',3));
  assert.equal(all.getSnapshot(),first);
  store.batch(d => {
    d.groups[0]!.rows[1]!.points = 10;
    rows.$mutate(two,rows.update('points',n => n+2));
    rows.$mutate(two,update('meta.n',8));
    assert.equal(rows.$queryOne(two),previous);
  });
  assert.deepEqual(events,[12]);
  assert.equal(selected.getSnapshot()!.meta.n,8);
  assert.equal(all.getSnapshot()[0],first[0]);
  assert.equal(all.getServerSnapshot(),first);
  off(); off();
  assert.equal(store.listenerCount(),0);
  rows.$mutate(two,deleteElement());
  assert.equal(selected.getSnapshot(),null);
  assert.equal(all.getSnapshot().length,1);
  assert.deepEqual(events,[12]);
});

test('exceptions, invalid payloads and caught nested failures roll back every write', () => {
  const store = seed(), rows = jsnq(store, path);
  const prev = store.getSnapshot();
  let calls = 0;
  store.subscribe(() => calls++);
  assert.throws(() => store.batch(d => {
    d.count++;
    rows.$mutate(where('id','===',1),update('points',99));
    try {
      rows.$mutate(where('id','===',2),update('points',() => { throw new Error('stop'); }));
    } catch { /* outer transaction still fails */ }
  }),/rolled back/);
  assert.throws(() => rows.$mutate(where('id','===',1),update('points',Infinity)));
  assert.equal(store.getSnapshot(),prev);
  assert.equal(calls,0);
});

test('root and nested structural operations commit only the target branch', () => {
  const store = createReactSignalStore({
    left:{items:[{id:1,name:'a'},{id:2,name:'b'}], archive:[] as {id:number;name:string}[]},
    right:{items:[{id:1,name:'c'}]},
  });
  const prev = store.getSnapshot(), left = jsnq(store,['left']);
  let commits = 0;
  store.subscribe(() => commits++);
  left.$mutate(where('id','===',1),moveTo('archive','inside'));
  assert.deepEqual(store.getSnapshot().left,{items:[{id:2,name:'b'}],archive:[{id:1,name:'a'}]});
  assert.equal(store.getSnapshot().right,prev.right);
  assert.equal(commits,1);
  jsnq(store).$mutate(where('id','===',1),deleteKey('name'));
  assert.equal(Object.hasOwn(store.getSnapshot().right.items[0]!, 'name'),false);
  assert.equal(commits,2);
});

test('array roots, inserted objects and paths with literal dots', () => {
  const store = createReactSignalStore([{'some.key':[{id:1,nested:{count:1}}]}]);
  const rows = jsnq(store,[0,'some.key']);
  const obj = {count:5};
  store.batch(d => {
    rows.$mutate(where('id','===',1),update('nested',obj));
    d[0]!['some.key'][0]!.nested.count++;
  });
  assert.equal(obj.count,5);
  assert.equal(rows.$queryOne()?.nested.count,6);
  assert.ok(Object.isFrozen(store.getSnapshot()[0]!['some.key'][0]!.nested));
});

test('live filters with captured values are isolated, with stable hydration snapshots', () => {
  const store = seed(), rows = jsnq(store,path);
  const scope = (id: number) => rows.$liveQuery(where('id',(value: number) => value === id));
  const one=scope(1), two=scope(2);
  assert.deepEqual(one.getSnapshot().map(row=>row.id),[1]);
  assert.deepEqual(two.getSnapshot().map(row=>row.id),[2]);
  assert.ok(Object.isFrozen(one.getSnapshot()));
  const count=jsnq(store,['count']).$liveQuery();
  const initial=count.getServerSnapshot();
  store.setValue(['count'],7);
  const client=count.getSnapshot();
  assert.deepEqual(client,[7]);
  assert.equal(count.getServerSnapshot(),initial);
  assert.equal(count.getSnapshot(),client);
});

test('mixed update and row removal commits once through the shared JSNQ engine', () => {
  const store = seed(), rows = jsnq(store, path);
  const old = store.getSnapshot();
  const events: number[] = [];
  const off = rows.$liveQuery().subscribe(value => events.push(value.length));
  rows.$mutate(where('id', '===', 2), update('points', 7), deleteElement());
  assert.deepEqual(rows.$query().map(row => row.id), [1]);
  assert.deepEqual(events, [1]);
  assert.equal(old.groups[0]!.rows[1]!.points, 1);
  off();
});

test('JSNQ rejects nested accessor updates without reading them', () => {
  const store = seed(), rows = jsnq(store, path);
  const old = store.getSnapshot();
  let called = false;
  const meta = {get n() {called = true; return 100;}};
  assert.throws(() => rows.$mutate(rows.where('id','===',2), rows.update('meta', meta)), /data properties/);
  assert.equal(called, false);
  assert.equal(store.getSnapshot(), old);
});

test('one flat update keeps changes outside the named field on the same touched row', () => {
  const store = createReactSignalStore({rows: [{id:1,n:1,label:'one'},{id:2,n:3,label:'two'}]});
  const old = store.getSnapshot();
  const rows = jsnq(store, ['rows']);
  rows.$mutate(where('id', '===', 2), update('n', (n: number, item: {label:string}) => {
    item.label = 'edited';
    return n + 4;
  }));
  assert.deepEqual(store.getSnapshot().rows[1], {id: 2, n: 7, label: 'edited'});
  assert.equal(store.getSnapshot().rows[0], old.rows[0]);
  assert.equal(old.rows[1]!.label, 'two');
});
