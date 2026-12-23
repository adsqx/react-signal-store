export type Key = string | number;
export type RecordShape = Record<string, unknown>;

export function asKey(segment: Key): string {
  if (typeof segment !== 'string' && !Number.isSafeInteger(segment)) throw new TypeError('Invalid store key');
  const key = String(segment);
  if (key === '__proto__' || key === 'prototype' || key === 'constructor')
    throw new TypeError('Unsafe store key: ' + key);
  return key;
}

export const isIndex = (key: string) => /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 4_294_967_295;

export function writeKey(parent: object, segment: Key): string {
  const key = asKey(segment);
  if (Array.isArray(parent) && (!isIndex(key) || Number(key) > parent.length))
    throw new TypeError('Invalid array index');
  return key;
}

export function asParent(value: unknown, array?: boolean): RecordShape {
  if (value === null || typeof value !== 'object') throw new TypeError('Store path parent is missing');
  if (array !== undefined && Array.isArray(value) !== array) throw new TypeError('Store path changed container type');
  return value as RecordShape;
}

export const childValue = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as RecordShape)[key] : undefined;

/** For internal paths validated at binding time. */
export function readKeys(root: unknown, keys: readonly string[]): unknown {
  let value = root;
  for (const key of keys) value = childValue(value, key);
  return value;
}

export function readPath(root: unknown, path: readonly Key[]): unknown {
  let value = root;
  for (const segment of path) value = childValue(value, asKey(segment));
  return value;
}
