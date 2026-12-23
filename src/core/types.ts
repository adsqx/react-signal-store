import type { Draft, Immutable } from 'immer';
import type { Key } from '../internal/path.js';

type Depth = [1,1,1,1,1,1,1,1];
type TupleIndex<T> = (keyof T & `${number}`) extends infer K
  ? K extends `${infer N extends number}` ? N : never : never;

// Fixed tuples must preserve the relationship between each index and its own
// descendants. Ordinary arrays intentionally accept arbitrary numeric indices.
type PathKeys<T> = T extends readonly unknown[]
  ? number extends T['length'] ? number | 'length' : TupleIndex<T> | 'length'
  : Exclude<keyof T & Key, '__proto__' | 'prototype' | 'constructor'>;

export type StorePath<T, D extends readonly unknown[] = Depth> =
  D extends readonly [unknown, ...infer R]
    ? T extends object
      ? { [K in PathKeys<T> & keyof T]:
          readonly [K] | readonly [K, ...StorePath<NonNullable<T[K]>, R>]
        }[PathKeys<T> & keyof T]
      : never
    : never;

// A read can select a branch-specific field. The hook handles missing keys.
export type PathValue<T, P extends readonly Key[]> =
  P extends readonly [infer K extends Key, ...infer R extends Key[]]
    ? T extends object ? K extends keyof T ? PathValue<T[K], R> : never : never
    : T;

// Distribute over parent variants, then intersect the accepted write types.
// Replacing a complete union is fine. Changing its discriminant alone is unsafe.
type Setter<T, P extends readonly Key[]> =
  P extends readonly [infer K extends Key, ...infer R extends Key[]]
    ? T extends null | undefined ? never
      : K extends keyof T
        ? T extends readonly unknown[]
          ? K extends 'length' ? (value: never) => void : Setter<T[K], R>
          : Setter<T[K], R>
        : (value: never) => void
    : (value: T) => void;

type WriteValue<T, P extends readonly Key[]> = Setter<T, P> extends (value: infer V) => void ? V : never;

export type Listener = () => void;
export type Equality<V> = (a: V, b: V) => boolean;
export type PathSubscription = (path: readonly Key[], listener: Listener) => () => void;

/** Structural contract for existing external stores and the optional JSNQ adapter. */
export interface StoreSource<S extends object> {
  readonly getSnapshot: () => NoInfer<Immutable<S>>;
  readonly getServerSnapshot: () => NoInfer<Immutable<S>>;
  readonly subscribe: (listener: Listener) => () => void;
  readonly subscribePath?: PathSubscription;
  readonly subscribeSelector: <V>(select: (state: NoInfer<Immutable<S>>) => V,
    listener: (value: V, previous: V) => void, equals?: Equality<V>) => () => void;
  readonly transaction: (mutate: (draft: Draft<S>) => void) => void;
  readonly batch: StoreSource<S>['transaction'];
  readonly setValue: <const P extends StorePath<S>>(path: P, value: WriteValue<S, P>) => void;
  readonly replace: (value: S) => void;
  readonly listenerCount: () => number;
}

export interface ReactSignalStore<S extends object> extends StoreSource<S> {
  /** Live JSON view for event handlers. Read snapshots via hooks during render. */
  readonly state: Draft<S>;
  readonly subscribePath: PathSubscription;
}
