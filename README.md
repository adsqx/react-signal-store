# React Signal Store

Use `store.state` to edit typed JSON in event handlers. React renders from
immutable snapshots through `useSyncExternalStore`. Solid and Angular Signal
Store use the same `state` and `batch(state => …)` write syntax.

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

## Shared JSON write API

The source version exports the same `createStore` factory in Angular, React and Solid.
Each call creates an independent instance. Read in a component with `useStorePath(api, ['user', 'name'])`. Use `api.getSnapshot()` outside React.

```ts
import { createStore } from '@adsq/react-signal-store';

const api = createStore({ user: { name: 'Ann', tags: [] as string[] } });
api.state.user.name = 'Ada';
api.batch(state => {
  state.user.tags.push('admin');
  state.user.name = 'Ada Lovelace';
});
```

Use the live, untracked `state` view for writes. Reads that drive rendering use the framework's
reactive API. The write syntax is shared. React rolls back failed batches, while Angular and Solid
flush edits already made in a batch.

## Quick start

The examples use the current source checkout. The older 0.1.0 release supports
`setValue` and `batch` but predates `store.state` and the path index.

```tsx
import {createReactSignalStore, useStoreSelector, useStorePath} from '@adsq/react-signal-store';

const store = createReactSignalStore({user: {name: 'Ada'}, cart: [{count: 1}]});

function Cart() {
  const name = useStorePath(store, ['user', 'name']);
  const count = useStoreSelector(store, s => s.cart[0]?.count ?? 0);
  return <button onClick={() => { store.state.cart[0]!.count++; }}>
    {name}: {count}
  </button>;
}
```

## Editing JSON

```ts
store.state.user.name = 'Ada Lovelace';
store.state.cart.push({count: 2});
store.batch(state => {
  state.cart[0]!.count++;
  state.cart.splice(1, 1);
});
```

- A property write uses the same path index and immutable update as
  `store.setValue(['user', 'name'], value)`. The store creates the live proxy
  only on first access. Use it outside render. It reads the current transaction,
  creates no subscriptions and keeps literal keys such as `state['a.b']` intact.
- A saved handle such as `const row = store.state.cart[0]!` follows index zero
  after reordering. Read `store.getSnapshot().cart[0]` to retain the old value.
  A handle whose own path disappears or switches between object and array throws
  on access. Reacquire it through `store.state` after changing the shape.
- Array mutators commit once per call. Removed values are detached. Use
  `splice` to remove elements, `push` to extend and `length` to truncate.
  Sparse writes, index deletion, descriptor changes and prototype changes throw.
  Optional object fields support `delete`. Group multiple edits in `batch`.
- `state` and the batch argument are deep writable versions of your schema,
  including readonly arrays and tuples. Narrow discriminated unions before
  editing variant fields. With `setValue`, replace a union in full to change
  its discriminant. Tuple paths support eight segments by default.

## React reads and commits

- Use `useStorePath(store, tuple)` for a known field. The store indexes observed
  paths: a write wakes changed ancestors and descendants, not sibling paths.
  Unchanged references or primitive values are silent. For React-free listeners,
  use `subscribeStorePath(store, tuple, notify)` and call the returned cleanup.
  During a batch, the index can use visited keys to skip untouched subscribers.
  Replacing a branch, moving a row or changing an array's length falls back to
  comparing the observed children where necessary.
- `useStore` observes the whole store. General `useStoreSelector` and
  `subscribeSelector` intentionally check every commit: a selector can read
  different fields on its next call. Equality controls delivery and React
  renders, not whether an arbitrary selector runs. Use a pure custom equality
  for equivalent freshly allocated results.
- `setValue(['cart', 0, 'count'], 2)` checks the value type; missing path
  parents throw. `useStorePath` can return undefined for missing indexes.
  Array length is a valid read path, e.g. `useStorePath(store, ['cart', 'length'])`.
- Subscribers observe only the committed snapshot. Nested writes share a
  single transaction. An exception (even a caught nested failure) rolls back;
  async callbacks aren't supported. A direct assignment in a batch such as
  `state.row = external` also copies the input before the next
  edit. Rollback leaves the caller's object unchanged.
- The callback argument to `batch` and `transaction` is a revocable JSON view.
  A saved callback row follows that object through a reorder. A saved
  `store.state.rows[i]` follows the index. Only the live state handle works
  after the callback returns. The TypeScript `Draft` and `Immutable` exports
  remain compatible. The native callback uses the store's own proxy, so
  Immer runtime helpers such as `current` and `isDraft` do not apply to it.
  Keep a previous `getSnapshot()` to compare committed versions.
  Listener failures don't roll back a committed write. Other subscribers
  are still notified.
- Plain data objects/dense arrays only. The store owns frozen snapshots and
  copies external objects on insertion, retaining unchanged branches. Cycles,
  accessors, class instances, nonfinite numbers and unsafe keys are rejected.
- For SSR instantiate a store per request and use the exact same initial
  payload to create the browser store. The cached initial snapshot hydrates
  before switching to current client state. Do not share global server stores.
  If serializing into HTML, use your framework's safe serialization; omitting
  undefined properties on serialization can alter selectors that inspect keys.
- Use `@adsq/react-signal-store/core` for React-free scripts/server core code.

## Optional React devtools

Available in this source revision through `@adsq/react-signal-store/devtools`. This entry has no React runtime dependency. The root, core and JSNQ entries do not import the observer. Attach one to a store only for the lifetime of a diagnostics view.

```ts
import { createStore } from '@adsq/react-signal-store/core';
import { createReactDevtools } from '@adsq/react-signal-store/devtools';

const store = createStore({ cart: [{ count: 1 }], draft: '' });
const dev = createReactDevtools(store, {
  storeName: 'checkout',
  path: ['cart', 0, 'count'],
  label: 'first item',
  project: count => (count ?? 0) > 0,
});
const subscription = dev.action$.subscribe(event => console.log(event));

store.batch(state => {
  state.cart[0]!.count = 3;
  state.cart[0]!.count = 4;
});
store.state.draft = 'unsent';  // unrelated to the watched path
dev.action$.get();              // one PATH_CHANGE, sequence 1, value true

subscription.unsubscribe();
dev.destroy();
```

| Mode | Event | When it fires |
| --- | --- | --- |
| `createReactDevtools(store)` | `COMMIT` | On a store notification. One successful batch gives one notification. Rollback and unchanged snapshots are silent. |
| `{ path: ['cart', 0, 'count'] }` | `PATH_CHANGE` | On a changed value at that path. Uses the store’s path index where available. A missing row yields `undefined` to a projection. |
| `{ select: s => s.cart.length }` | `SELECTOR_CHANGE` | After a selector result changes. The selector runs at setup and on each store notification. Comparison defaults to `Object.is`. Pass `equals` for custom equality. |

The service reports committed observations. It does not instrument reads, proxy creation or React render counts. Each observer maintains its own sequence and **one replay slot**. `action$.get()` starts at `null`. Late subscribers immediately receive the last event if present. `destroy()` detaches the observer from the store, clears listeners and drops the replay slot. In React, create the observer in an effect and return `() => dev.destroy()` from it.

By default, events contain only the type, sequence and any explicit `storeName` or `label`. Path names, full snapshots, previous values and selector results stay out of the replay slot. A path or selector may opt in to a scalar `project` result. Use safe labels and projections. A selector retains its last successful result for comparison, so prefer a small result. For a boolean that should fire only on transitions, select the boolean directly. A projection changes the displayed value after the observer fires.

Callbacks are synchronous. Subscriber exceptions are isolated, including during replay. If a selector or comparator throws, the next successful evaluation compares against the previous baseline. Failed or invalid projections produce metadata only. An optional `onError(error, source)` receives these failures locally. The observer has no global bus, history log, polling or network transport.

### Measure observer overhead

Run `npm run bench:devtools` to compare repeating a direct `store.state.tick` assignment on a two-field store. The script rotates the order, warms each mode with 5,000 writes, then reports seven rounds of 25,000 writes. It checks event counts, sequence checksums and teardown. Each attached service has one metadata-only subscriber. These local Node 24.24.0 measurements include the write itself on a shared host.

| Mode | Events per round | Median µs per write |
| --- | ---: | ---: |
| No observer | 0 | 0.487 |
| All commits | 25,000 | 0.759 |
| Observe sibling path | 0 | 1.501 |
| Observe changed path | 25,000 | 1.882 |
| Select the changed number | 25,000 | 0.789 |

Index maintenance costs more than a trivial selector in this small case. The path index helps avoid running unrelated work across many subscriptions. The script prints raw wall-clock samples so contention is visible. React rendering and browser layout are outside this benchmark.

## Optional JSNQ

For the source revision, install the pinned JSNQ 0.2.1 build to use
`@adsq/react-signal-store/jsnq`. It is an optional peer, not bundled or
imported by the root or core. No global bridge registration is needed.
The adapter operates on the same store and transaction as the hooks.

```sh
npm install 'git+https://github.com/adsqx/jsnq.git#304ed864b2b745facb0048cce5aa944b21adeeea'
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

## Source layout

- `src/core.ts` exports the React-free API. `src/core/` owns transactions,
  frozen snapshots, subscriptions, the observed path index and public types.
  `transaction.ts` copies a branch on its first edit and freezes only changed
  containers at commit or a JSNQ checkpoint. Writing to a wide array still
  copies its slots once, while unchanged rows retain their identity.
- `src/proxy/state.ts` handles live JSON access. `src/array/array-ops.ts`
  groups native mutations into transactions. Both reuse the store's validation
  and commit logic. `src/internal/` handles literal paths and view unwrapping.
- `src/hooks.ts` connects snapshots to React. `src/jsnq.ts` is the optional
  pipeline adapter. Both accept the structural `StoreSource<S>` contract for
  custom implementations without a live proxy or a native path index.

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

## Stage benchmarks

The three stores use one [JSNQ benchmark runner](https://github.com/adsqx/jsnq/tree/main/bench).
Check out the current JSNQ `main` at `../jsnq` next to this repository.
Tests and benchmarks use the full Git SHA in `devDependencies` and the lockfiles.
Use `npm ci` with lifecycle scripts enabled so the Git dependency builds from source.
The two benchmark commands check the Git declaration against both the npm lock and
the installation record in `node_modules` before measuring. From the store checkout run

```sh
npm ci
npm run --silent bench:pipeline -- --quick --stage=state --stage=state-cached
npm run --silent bench:pipeline -- --quick --stage=batch-sparse --stage=batch-repeat --rows=512 --writes=8 --observers=64
npm run --silent bench:pipeline -- --stage=notify --rows=512 --observers=64 --profile --jsonl
npm ci --prefix ../jsnq/bench
npm run --silent bench:pipeline -- --quick --compare
npm run --silent bench:size
```

The store-only measurements require only the checkout and the built store. The last two use
the separate comparison dependencies. The JSON report includes round medians, p95, projection counts for notifications, and optional V8 self-time samples.
These are store operations. To measure a component, profile its rendering separately.
