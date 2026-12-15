# React Signal Store (local prototype)

A framework-appropriate React companion to Solid and Angular Signal Store.
It keeps typed nested updates and batched commits, but reads through React's
external-store hooks, not a mutable render-time signal proxy.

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

- `useStore` subscribes to the whole store. Select primitives or stable branch
  references with `useStoreSelector`. Allocated results (e.g. filtered arrays)
  can supply a pure custom equality. The official selector-aware external
  store hook preserves the last equivalent selection across snapshots.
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

This prototype does not implement the optional JSNQ or devtools entrypoints,
the Solid/Angular named singleton registry, or RxJS interop. Its path API is
deliberately tuples (including numeric array indexes) rather than dot strings.

`npm ci && npm run typecheck && npm test && npm run build`
