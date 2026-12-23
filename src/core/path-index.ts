import { childValue, type Key } from '../internal/path.js';

// A branch with no direct assignments can only have changed through one
// of its visited children. Retain the base identity to detect moved handles.
export interface BranchChanges {
  readonly original: object;
  readonly direct: boolean;
  readonly children?: ReadonlyMap<string, BranchChanges>;
}

interface Node<E> {
  parent?: Node<E>;
  key?: string;
  children?: Map<string, Node<E>>;
  entries?: Set<E>;
}

/** Index only observed branches; snapshots supply the Object.is pruning boundary. */
export class PathIndex<E> {
  private readonly root: Node<E> = {};

  add(path: readonly string[], entry: E) {
    let node = this.root;
    for (const key of path) {
      const children: Map<string, Node<E>> = node.children ??= new Map();
      let next = children.get(key);
      if (!next) children.set(key, next = {parent: node, key});
      node = next;
    }
    (node.entries ??= new Set()).add(entry);
    return () => {
      node.entries!.delete(entry);
      let empty: Node<E> = node;
      while (!empty.entries?.size && !empty.children?.size && empty.parent) {
        const parent: Node<E> = empty.parent;
        parent.children!.delete(empty.key!);
        empty = parent;
      }
    };
  }

  collect(before: unknown, after: unknown, enqueue: (entry: E, next: unknown) => void,
          knownPath?: readonly Key[], changes?: BranchChanges) {
    // An arbitrary transaction/replacement may change several branches. Walk only
    // observed leaves below changed references; never inspect unobserved values.
    const all = (node: Node<E>, prev: unknown, next: unknown, hint?: BranchChanges): void => {
      if (Object.is(prev, next)) return;
      if (node.entries) for (const e of node.entries) enqueue(e, next);
      if (!node.children) return;
      const verified = hint?.original === prev ? hint : undefined;
      const visited = verified?.children;
      if (visited && !verified?.direct && visited.size < node.children.size) {
        for (const [k, nested] of visited) {
          const child = node.children.get(k);
          if (child) all(child, childValue(prev, k), childValue(next, k), nested);
        }
      } else {
        for (const [k, child] of node.children)
          all(child, childValue(prev, k), childValue(next, k), visited?.get(k));
      }
    };

    let node = this.root;
    // A validated setValue write changes the ancestors plus the written subtree.
    // Array append also changes the parent's length, without changing siblings.
    if (knownPath) for (const segment of knownPath) {
      const key = String(segment);
      if (Object.is(before, after)) return;
      if (node.entries) for (const e of node.entries) enqueue(e, after);
      if (Array.isArray(before) && Array.isArray(after) && before.length !== after.length) {
        const length = node.children?.get('length');
        if (length) all(length, before.length, after.length);
      }
      const child = node.children?.get(key);
      if (!child) return;
      node = child;
      before = childValue(before, key);
      after = childValue(after, key);
    }
    all(node, before, after, changes);
  }
}
