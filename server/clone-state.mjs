// Persisted business state is a JSON tree. Copy every mutable container while
// retaining immutable strings (notably historical embedded payment images).
// structuredClone copies those large strings again on every browse request.
export function cloneState(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneState);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return structuredClone(value);
  const copy = prototype === null ? Object.create(null) : {};
  for (const key of Object.keys(value)) {
    const item = cloneState(value[key]);
    if (key === '__proto__') Object.defineProperty(copy, key, { value: item, writable: true, enumerable: true, configurable: true });
    else copy[key] = item;
  }
  return copy;
}

// The engine's persisted inputs are JSON trees. Each read gets private
// containers, materializing their descendants only when the handler uses them.
const drafts = new WeakMap();

// Checking a compatibility default should not copy the existing array into a
// private draft. Only the boolean escapes; subsequent reads still get a draft.
export function hasTruthyField(value, key) {
  const current = drafts.get(value)?.target ?? value;
  return Boolean(current[key]);
}

// A login needs the matching member's draft. Scanning the other members' IDs
// or phone numbers must not materialize their entire account records.
export function findByField(rows, key, value) {
  const current = drafts.get(rows)?.target ?? rows;
  const index = current.findIndex(row => row[key] === value);
  return index < 0 ? undefined : rows[index];
}

export function privateState(source) {
  if (source === null || typeof source !== 'object') return source;
  const prototype = Object.getPrototypeOf(source);
  const array = Array.isArray(source);
  if (!array && prototype !== Object.prototype && prototype !== null) return cloneState(source);
  const target = array ? source.slice() : { ...source };
  if (!array && prototype === null) Object.setPrototypeOf(target, null);
  function materialize(key, value) {
    if (value && typeof value === 'object' && Object.hasOwn(source, key) && value === source[key]) {
      value = privateState(value);
      target[key] = value;
    }
    return value;
  }
  const view = new Proxy(target, {
    get(target, key) { return materialize(key, Reflect.get(target, key)); },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (descriptor && 'value' in descriptor) descriptor.value = materialize(key, descriptor.value);
      return descriptor;
    }
  });
  drafts.set(view, { source, target });
  return view;
}

// Produce plain JSON for the candidate revision. Unchanged branches keep the
// old reference so patch generation can skip years of unrelated history.
export function finishPrivateState(value, allocation) {
  if (value === null || typeof value !== 'object') return value;
  const draft = drafts.get(value);
  const target = draft?.target ?? value;
  const source = draft?.source;
  const keys = Object.keys(target);
  let unchanged = !!source && keys.length === Object.keys(source).length
    && (!Array.isArray(target) || target.length === source.length);
  const result = Array.isArray(target) ? new Array(target.length) : Object.create(Object.getPrototypeOf(target));
  for (const key of keys) {
    const existed = !!source && Object.hasOwn(source,key);
    const current = target[key];
    const item = existed && current === source[key] ? current : finishPrivateState(current, allocation);
    if (!existed || item !== source[key]) unchanged = false;
    if (key === '__proto__') Object.defineProperty(result,key,{value:item,writable:true,enumerable:true,configurable:true});
    else result[key] = item;
  }
  if (unchanged) return source;
  if (allocation) {
    allocation.bytes += 128 + keys.length * 64;
    for (const key of keys) {
      allocation.bytes += key.length * 2;
      if (typeof result[key] === 'string') allocation.bytes += 64 + result[key].length * 2;
    }
  }
  return result;
}
