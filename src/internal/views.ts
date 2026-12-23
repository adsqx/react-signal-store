/** Resolve assignments even across stores or inside an inserted plain record.
 * The proxy's backing target is deliberately empty and never contains user data. */
export const views = new WeakMap<object, () => object>();

export function unwrap(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? views.get(value)?.() ?? value : value;
}
