// With the `u` flag a pair of surrogates reads as one character, so only a lone half matches.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;

/**
 * `value`, plain JSON data, with every lone surrogate (half of an emoji a cut went through) turned
 * into U+FFFD, in its keys too. The backend's serde_json refuses one, and with it the whole write,
 * so one cut title would stop every session from being saved. Parts that hold none are the same
 * objects, and so is a value that holds none.
 */
export function wellFormed<T>(value: T): T {
  return repaired(value) as T;
}

function repaired(value: unknown): unknown {
  if (typeof value === 'string') {
    return LONE_SURROGATE.test(value) ? value.replace(LONE_SURROGATES, '\uFFFD') : value;
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => repaired(item));
    return items.every((item, index) => Object.is(item, value[index])) ? value : items;
  }
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value);
  const fixed = entries.map(([key, item]) => [repaired(key), repaired(item)] as [string, unknown]);
  const isWhole = fixed.every(([key, item], index) => key === entries[index][0] && Object.is(item, entries[index][1]));
  return isWhole ? value : Object.fromEntries(fixed);
}
