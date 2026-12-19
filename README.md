# React Signal Store

A framework-appropriate React companion to Solid and Angular Signal Store.
It keeps typed nested updates and batched commits, but reads through React's
external-store hooks, not a mutable render-time signal proxy.

## Install from npm

In a project using React 18 or React 19:

```sh
npm install @adsq/react-signal-store@0.1.0
```

The React hooks require React. Use the `/core` entry point when you only need the store without importing React at runtime. JSNQ is optional; see [Optional JSNQ](#optional-jsnq) for the install command.

### Install from Git (source alternative)

Replace `STORE_SHA` with a reviewed commit. Git installs build via `prepare` and require lifecycle scripts:

```sh
npm install 'git+https://github.com/adsqx/react-signal-store.git#STORE_SHA'
```

## Quick start

```tsx
import {createReactSignalStore, useStoreSelector, useStorePath} from '@adsq/react-signal-store';

const store = createReactSignalStore({user: {name: 'Ada'}, cart: [{count: 1}]});

function Cart() {
  const name = useStorePath(store, ['user', 'name']);
  const count = useStoreSelector(store, s => s.cart[0]?.count ?? 0);
  return <button onClick={() => store.batch(draft => {
    draft.cart[0]!.count++;
    draft.user.name = 'Ada Lovelace';
  })}>{name}: {count}</button>;
}
```

- Use `useStorePath(store, tuple)` for a known field. The store indexes observed
  paths: a write wakes changed ancestors and descendants, not sibling paths.
  Unchanged references or primitive values are silent. For React-free listeners,
  use `subscribeStorePath(store, tuple, notify)` and call the returned cleanup.
  Arbitrary transactions and replacements compare only observed branches against
  the new immutable snapshot; they can visit many paths if a shared parent changes.
- `useStore` observes the whole store. General `useStoreSelector` and
  `subscribeSelector` intentionally check every commit: a selector can read
  different fields on its next call. Equality controls delivery and React
  renders, not whether an arbitrary selector runs. Use a pure custom equality
  for equivalent freshly allocated results.
- `setValue(['cart', 0, 'count'], 2)` checks the value type; missing path
  parents throw. `useStorePath` can return undefined for missing indexes.
  Array edits use draft operations (e.g. `splice`) in a synchronous transaction.
- Subscribers observe only the committed snapshot. Nested writes share a
  single transaction. An exception (even a caught nested failure) rolls back;
  async callbacks aren't supported. Use nested `store.setValue(path, external)`
  if a batch also edits the inserted subtree: it makes an isolated mutable copy.
  Immer itself does not draft a direct assignment like `draft.row = external`
  during that batch, so do not edit that external object through the draft.
  Listener failures don't roll back a
  committed write; other subscribers are still notified.
- Plain data objects/dense arrays only. The store owns frozen snapshots and
  copies external objects on insertion, retaining unchanged branches. Cycles,
  accessors, class instances, nonfinite numbers and unsafe keys are rejected.
- For SSR instantiate a store per request and use the exact same initial
  payload to create the browser store. The cached initial snapshot hydrates
  before switching to current client state. Do not share global server stores.
  If serializing into HTML, use your framework's safe serialization; omitting
  undefined properties on serialization can alter selectors that inspect keys.
- Use `@adsq/react-signal-store/core` for React-free scripts/server core code.

## Optional JSNQ

Install the published `@adsq/jsnq@0.2.0` alongside the store to use
`@adsq/react-signal-store/jsnq`. It is an optional peer, not bundled or
imported by the root or core. No global bridge registration is needed.
The adapter operates on the same store and transaction as the hooks.

```sh
npm install @adsq/jsnq@0.2.0
```

```tsx
import {useSyncExternalStore} from 'react';
import {createReactSignalStore} from '@adsq/react-signal-store';
import {jsnq} from '@adsq/react-signal-store/jsnq';

const state = createReactSignalStore({
  board: {rows: [{id: 1, active: true, score: 2}]}, changes: 0
});
const rows = jsnq(state, ['board', 'rows']);
const active = rows.where('active', '===', true);
const selection = rows.$liveQuery(active);

function ActiveRows() {
  const items = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getServerSnapshot);
  return <button onClick={() => state.batch(draft => {
    draft.changes++;
    rows.$mutate(active, rows.update('score', n => n + 1));
  })}>{items.map(row => row.score).join(', ')}</button>;
}
```

- Bind `jsnq(state)` to the root, or pass a typed tuple of keys and numeric
  array indexes. Tuple keys are literal, not dot strings. Operators run
  **relative to that branch** and use JSNQ's own path syntax and traversal.
- `$query(...ops)` returns matching values, `$queryOne(...ops)` the first or
  null. With no operators they read the branch as a list or its first value.
  Query actions only affect an isolated projection. `$pipe(...ops)` gives
  a detached JSNQ PipelineWrapper; use `.execute('count')` or
  `.execute('all')` for native result nodes.
- The branch's `where` and `update` check row field names and values.
  Native operators such as `where`, `deleteElement` or `moveTo` from
  `@adsq/jsnq` also work. JSNQ searches can match descendants. For deep
  or shape-changing queries supply the result type, e.g.
  `jsnq(state).$query<{id: number}>(active)`. Native operators do not
  validate application schemas: use a predicate that selects the intended
  records, and keep mutations compatible with the store's shape.
- `$liveQuery` and `$liveQueryOne` provide stable snapshot selectors.
  Create them once per store/filter or memoize in the component; recreate
  them if the predicate's dependencies change. Outside React,
  `const off = selection.subscribe((next, prev) => { /* ... */ })`
  returns the cleanup function. No listeners are installed by a read.
  The live handle subscribes to its source branch only. Passing `selection.select`
  to the generic selector hook remains supported but still checks every commit.
- `$mutate` runs synchronously. Reads expose the last committed version;
  mutations inside a batch see earlier writes in that draft. Exceptions
  abort the batch, including caught nested failures. Missing branches
  produce empty reads and reject mutations. Keep callbacks synchronous and pure.
  Unchanged branches retain their identity. Replacing the root container
  kind is unsupported. Use `store.replace` for a new snapshot.

This package does not implement devtools, a named singleton registry or RxJS interop.

## Local verification

`npm ci && npm run typecheck && npm test && npm run build`

`npm run bench:jsnq` measures a 500-row in-memory workload, two warm-up
rounds and seven measured rounds per case (median/min/max in µs per operation).
It separates a query, cached selector, sibling write and one-row mutation
with a subscribed selector. No rendering, network or browser timings.


`npm run bench:notifications` reports global callback/selector evaluations,
indexed notifications and committed React renders in a deterministic 128-row
DOM fixture. It also reports five-round medians for 2,000 writes with 1,024
observed paths, separately for known writes and arbitrary draft transactions.
Render counts don't include browser paint or end-to-end UI latency.
