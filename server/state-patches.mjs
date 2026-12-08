import { isDeepStrictEqual } from 'node:util';

// Paths contain typed segments, never executable SQL or unescaped JSON paths.
// Sets precede removals; array tails are removed in descending index order.
export function statePatches(before, after) {
  const sets = [], removes = [];
  const set = (path, value) => sets.push({ op: 'set', path, value: JSON.parse(JSON.stringify(value)) });
  const walk = (a, b, path) => {
    if (isDeepStrictEqual(a, b)) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (!b.length) { set(path, []); return; }
      const added = b.length - a.length;
      if (added > 0 && a.length > 0 && a.every((value, i) => isDeepStrictEqual(value, b[i + added]))) {
        // New orders/ledger entries are prepended. Rewriting every shifted
        // historical field makes a single purchase slower as history grows.
        sets.push({ op: 'prepend', path, value: JSON.parse(JSON.stringify(b.slice(0, added))) });
        return;
      }
      for (let i = 0; i < b.length; i++) {
        const item = b[i] === undefined ? null : b[i];
        if (i >= a.length) set([...path, i], item);
        else if (!Object.is(a[i],item)) walk(a[i], item, [...path, i]);
      }
      for (let i = a.length - 1; i >= b.length; i--) removes.push({ op: 'remove', path: [...path, i] });
    } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of Object.keys(b)) {
        if (b[key] === undefined) continue;
        if (!Object.hasOwn(a, key)) set([...path, key], b[key]);
        else if (!Object.is(a[key],b[key])) walk(a[key], b[key], [...path, key]);
      }
      for (const key of Object.keys(a)) if (!Object.hasOwn(b, key) || b[key] === undefined) removes.push({ op: 'remove', path: [...path, key] });
    } else set(path, b);
  };
  walk(before, after, []);
  return [...sets, ...removes];
}
