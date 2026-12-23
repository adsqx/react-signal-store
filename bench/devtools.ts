import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createStore } from '../src/core.js';
import { createReactDevtools } from '../src/devtools.js';

const modes = ['off', 'commit', 'path-miss', 'path-hit', 'selector'] as const;
type Mode = typeof modes[number];
const iterations = 25_000, rounds = 7, warmup = 5_000;

function run(mode: Mode, count: number) {
  const store = createStore({ tick: 0, idle: 0 });
  const dev = mode === 'off' ? undefined
    : mode === 'commit' ? createReactDevtools(store)
    : mode === 'path-miss' ? createReactDevtools(store, { path: ['idle'] })
    : mode === 'path-hit' ? createReactDevtools(store, { path: ['tick'] })
    : createReactDevtools(store, { select: s => s.tick });
  let events = 0, checksum = 0;
  dev?.action$.subscribe(({ payload }) => {
    events++;
    checksum += payload.sequence;
  });
  const start = performance.now();
  for (let i = 1; i <= count; i++) store.state.tick = i;
  const duration = performance.now() - start;
  const hits = mode === 'off' || mode === 'path-miss' ? 0 : count;
  assert.equal(events, hits);
  assert.equal(checksum, hits * (hits + 1) / 2);
  assert.equal(store.getSnapshot().tick, count);
  dev?.destroy();
  assert.equal(store.listenerCount(), 0);
  return duration;
}

const results = modes.map(mode => ({ mode, milliseconds: [] as number[] }));
for (const mode of modes) run(mode, warmup);
for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < modes.length; i++) {
    const row = results[(round + i) % modes.length]!;
    row.milliseconds.push(run(row.mode, iterations));
  }
}
console.log(JSON.stringify({
  node: process.version, iterations, rounds, warmup,
  results: results.map(({ mode, milliseconds }) => {
    const median = [...milliseconds].sort((a, b) => a - b)[Math.floor(rounds / 2)]!;
    return { mode, median_us_per_write: +(median * 1000 / iterations).toFixed(3),
      samples_ms: milliseconds.map(ms => +ms.toFixed(2)) };
  }),
}, null, 2));
