import { isDeepStrictEqual } from 'node:util';
import { statePatches } from './state-patches.mjs';
import { snapshotReadAllowed } from './read-routes.mjs';
import { cloneState, privateState, finishPrivateState } from './clone-state.mjs';

const estimateBytes = value => {
  if (typeof value === 'string') return value.length * 2 + 64;
  if (!value || typeof value !== 'object') return 16;
  if (Array.isArray(value)) return 64 + value.reduce((sum, item) => sum + 8 + estimateBytes(item), 0);
  let bytes = 64;
  for (const name of Object.keys(value)) bytes += 48 + name.length * 2 + estimateBytes(value[name]);
  return bytes;
};

// SQL remains authoritative. Inputs use content keys; protocol 4 also retains
// candidate outputs under unique keys that the caller publishes only on commit.
// Each execution owns a clone. A rollback cannot alter any earlier snapshot;
// eviction and restart request a refill from the caller's SQL transaction.
export class EngineStateCache {
  constructor(maxBytes = 256 * 1024 * 1024) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.entries = new Map();
    this.readRefill = null;
  }
  discardReadRefill() {
    if (this.readRefill) this.bytes -= this.readRefill.bytes;
    this.readRefill = null;
  }
  rememberReadRefill(key, state) {
    if (this.readRefill?.key === key) return;
    // A delayed MVCC reader can refill a revision older than every active
    // writer. Keep one such exact revision only if spare capacity permits.
    const bytes = estimateBytes(state) + 1024;
    if (this.bytes - (this.readRefill?.bytes || 0) + bytes > this.maxBytes) return;
    this.discardReadRefill();
    this.readRefill = { key, state, bytes };
    this.bytes += bytes;
  }
  remember(key, state, multiple = false, upperBound) {
    if (this.entries.has(key)) return;
    // Estimate retained JSON containers and strings without copying every image
    // into a new multi-megabyte serialized string after each small purchase.
    const bytes = upperBound !== undefined && upperBound <= this.maxBytes ? upperBound : estimateBytes(state) + 1024;
    if (bytes > this.maxBytes) return;
    if (this.bytes + bytes > this.maxBytes) this.discardReadRefill();
    while (this.entries.size && (this.bytes + bytes > this.maxBytes || this.entries.size >= (multiple ? 3 : 1))) {
      this.dropOldest();
    }
    this.entries.set(key, { state, bytes, group: { count:1, bytes } });
    this.bytes += bytes;
  }
  dropOldest() {
    const first = this.entries.keys().next().value;
    const group = this.entries.get(first).group;
    this.entries.delete(first);
    if (--group.count === 0) this.bytes -= group.bytes;
  }
  rememberShared(key, state, previous, extra) {
    // Account for shared branches once until the last version in this group
    // leaves the cache. Rebase from the actual tree when the bound fills.
    if (!previous || previous.group.bytes + extra > this.maxBytes) {
      this.remember(key,state,true);
      return;
    }
    const group = previous.group;
    if (this.bytes + extra > this.maxBytes) this.discardReadRefill();
    group.count++;
    group.bytes += extra;
    this.bytes += extra;
    this.entries.set(key,{state,bytes:previous.bytes + extra,group});
    while (this.entries.size > 16 || this.bytes > this.maxBytes) this.dropOldest();
  }
  inputState(request) {
    if (request.state !== undefined) return request.state;
    if (![2,3,4].includes(request.stateProtocol)) return undefined;
    return this.entries.get(request.stateKey)?.state ??
      (request.stateProtocol === 4 && this.readRefill?.key === request.stateKey ? this.readRefill?.state : undefined);
  }
  execute(request, run) {
    if (request.readOnly && !snapshotReadAllowed(request)) throw new Error('Route is not snapshot read only');
    const protocol = request.stateProtocol;
    const compact = protocol === 2 || protocol === 3 || protocol === 4;
    const key = request.stateKey;
    if (compact && !/^[a-f0-9]{64}$/.test(key || '')) throw new Error('Invalid state key');
    if (protocol === 4 && (!/^[a-f0-9]{64}$/.test(request.nextStateKey || '') || request.nextStateKey === key || this.entries.has(request.nextStateKey) || this.readRefill?.key === request.nextStateKey)) throw new Error('Invalid next state key');
    const before = this.inputState(request);
    if (!before || typeof before !== 'object' || Array.isArray(before)) {
      if (compact && request.state === undefined) return { stateProtocol: protocol, stateRequired: true };
      throw new Error('Missing state');
    }
    if (protocol === 4 && !request.readOnly && this.readRefill?.key === key) {
      const bytes = this.readRefill.bytes;
      this.discardReadRefill();
      this.remember(key, before, true, request.state === undefined ? bytes : undefined);
    } else if (protocol === 4 && request.readOnly && request.state !== undefined && this.entries.size && !this.entries.has(key)) {
      this.rememberReadRefill(key, before);
    } else if (compact && request.state !== undefined && !this.entries.has(key)) {
      this.remember(key, before, protocol === 4);
    }
    const draftWrite = protocol === 4 && !request.actor && request.method === 'POST'
      && (request.route === '/member/accountLogin' || request.route === '/order/toAddOrder');
    let state = request.readOnly || draftWrite ? privateState(before) : cloneState(before);
    const { result, subject } = run(state, request.readOnly ? before : undefined);
    // Read projections run against a committed snapshot and own their clone.
    // Never return patches, even when compatibility defaults were initialized.
    if (request.readOnly) return { stateProtocol: protocol === 4 ? 4 : 3, result, subject, stateChanged: false };
    const success = result.code === (request.actor ? 200 : 1);
    const allocation = {bytes:1024};
    if (draftWrite) state = success ? finishPrivateState(state,allocation) : before;
    if (!compact) return { result, state: success ? state : before, subject };
    if (protocol === 3 || protocol === 4) {
      const patches = success && before !== state ? statePatches(before, state) : [];
      if (protocol === 4) {
        const newVoucherClaims = state.voucherClaims === before.voucherClaims ? {} :
          Object.fromEntries(Object.entries(state.voucherClaims || {}).filter(([claim]) => !Object.hasOwn(before.voucherClaims || {}, claim)));
        // The private caller publishes this unique candidate key ONLY after SQL
        // commit. A rollback never selects it; a cache miss reloads SQL truth.
        if (patches.length && draftWrite) {
          this.rememberShared(request.nextStateKey,state,this.entries.get(key),allocation.bytes);
        } else if (patches.length) {
          // Existing bytes plus all patch values is a conservative bound: old
          // replaced/removed values are not deducted. Recount on a cold refill.
          const previousBytes = this.entries.get(key)?.bytes;
          const extra = patches.reduce((sum, patch) => sum + estimateBytes(patch.value) + patch.path.length * 128 + 256, 0);
          this.remember(request.nextStateKey, state, true, previousBytes === undefined ? undefined : previousBytes + extra);
        }
        return { stateProtocol: 4, result, subject, stateChanged: patches.length > 0,
          ...(patches.length ? { patches, newVoucherClaims, nextStateKey: request.nextStateKey } : {}) };
      }
      return { stateProtocol: 3, result, subject, stateChanged: patches.length > 0,
        ...(patches.length ? { patches, voucherClaims: state.voucherClaims || {} } : {}) };
    }
    const changed = success && !isDeepStrictEqual(before, state);
    return { stateProtocol: 2, result, subject, stateChanged: changed, ...(changed ? { state } : {}) };
  }
}
