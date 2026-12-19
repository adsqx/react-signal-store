type Path = readonly string[];

const childValue = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key] : undefined;

interface Node<E> {
  parent?: Node<E>;
  key?: string;
  children?: Map<string, Node<E>>;
  entries?: Set<E>;
}

/** Index only observed branches; snapshots supply the Object.is pruning boundary. */
export class PathIndex<E> {
  private readonly root: Node<E> = {};

  add(path: Path, entry: E) {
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

  collect(before: unknown, after: unknown, target: Set<E>, knownPath?: Path) {
    // An arbitrary transaction/replacement may change several branches. Walk only
    // observed leaves below changed references; never inspect unobserved values.
    const all = (node: Node<E>, prev: unknown, next: unknown): void => {
      if (Object.is(prev, next)) return;
      if (node.entries) for (const e of node.entries) target.add(e);
      if (node.children) for (const [k, child] of node.children)
        all(child, childValue(prev, k), childValue(next, k));
    };

    let node = this.root;
    // A validated setValue write changes the ancestors plus the written subtree.
    // Array append also changes the parent's length, without changing siblings.
    if (knownPath) for (const key of knownPath) {
      if (Object.is(before, after)) return;
      if (node.entries) for (const e of node.entries) target.add(e);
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
    all(node, before, after);
  }
}
