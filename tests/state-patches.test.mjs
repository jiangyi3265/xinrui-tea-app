import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { statePatches } from '../server/state-patches.mjs';
import { EngineStateCache } from '../server/engine-state.mjs';

function apply(before, patches) {
  const result = structuredClone(before);
  for (const p of patches) {
    const parent = p.path.slice(0, -1).reduce((node, key) => node[key], result), key = p.path.at(-1);
    if (p.op === 'set') parent[key] = structuredClone(p.value);
    else if (p.op === 'prepend') parent[key].unshift(...structuredClone(p.value));
    else if (Array.isArray(parent)) parent.splice(key, 1);
    else delete parent[key];
  }
  return result;
}
test('patches preserve scalars, nulls and quoted keys while adding, prepending, shrinking and clearing arrays', () => {
  const a = { users: [{ id: 1, rows: [{ id: 10, value: 0 }, { id: 11, value: 1 }], obsolete: true }], '中.文"\\': { '0': [1, 2, 3] }, money: '12.30' };
  for (const b of [
    { users: [{ id: 1, rows: [{ id: 9, value: 1 }, ...a.users[0].rows], name: '姓名' }, { id: 2, rows: [] }], '中.文"\\': { '0': [null] }, money: '12.30' },
    { ...a, users: [] }, { ...a, users: [{ id: 1, rows: [1, false, null], obsolete: null }], money: 12.3 }
  ]) assert.deepEqual(apply(a, statePatches(a, b)), b);
});

test('adding new ledger records transmits only the new rows and preserves old images and order', () => {
  const a={rows:Array.from({length:500},(_,id)=>({id,image:'A'.repeat(10000)}))};
  const b={rows:[{id:502},{id:501},...a.rows]};const patches=statePatches(a,b);
  assert(JSON.stringify(patches).length<200);assert.deepEqual(apply(a,patches),b);
  const changed=structuredClone(b);changed.rows[50].image='changed';
  assert.deepEqual(apply(a,statePatches(a,changed)),changed);
});
test('deterministic generated nested edits round-trip without losing untouched fields', () => {
  let seed = 9137; const random = n => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 300; i++) {
    const a = { rows: Array.from({ length: random(12) }, (_, id) => ({ id, value: random(100), image: 'retained'.repeat(100), obsolete: true })), keep: ['1', 1, null] };
    const b = structuredClone(a);
    if (b.rows.length) { b.rows[random(b.rows.length)].value = random(100); delete b.rows[random(b.rows.length)].obsolete; }
    b.rows.splice(random(b.rows.length + 1), random(4), { id: 99, added: '真实姓名', value: false });
    if (random(3) === 0) b.rows.length = random(b.rows.length + 1);
    b.extra = { nested: [null, 'false', false] };
    assert.deepEqual(apply(a, statePatches(a, b)), b);
  }
});
test('protocol 3 small writes on a 28 MB state return only changes and never commit rejected mutations into cache', () => {
  const cache = new EngineStateCache(), state = { users: [{ id: 1, note: '', image: 'x'.repeat(28_000_000) }], voucherClaims: {} };
  const key = crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
  const request = { stateProtocol: 3, stateKey: key, state, actor: { userId: 1 } };
  const result = cache.execute(request, s => { s.users[0].note = '王测试'; return { result: { code: 200 }, subject: 'admin:1' }; });
  assert.equal(result.stateProtocol, 3); assert.equal(result.stateChanged, true);
  assert(JSON.stringify(result).length < 1000); assert(!Object.hasOwn(result, 'state'));
  assert.deepEqual(apply(state, result.patches).users[0].note, '王测试');
  const rejected = cache.execute({ ...request, state: undefined }, s => { s.users = []; return { result: { code: 400 } }; });
  assert.equal(rejected.stateChanged, false); assert(!rejected.patches);
  assert.equal(cache.execute({ ...request, state: undefined }, s => ({ result: { code: 200, data: s.users[0].note } })).result.data, '');
  assert.equal(new EngineStateCache().execute({ ...request, state: undefined }, () => assert.fail()).stateProtocol, 3);
});
test('adding an omitted optional property is a JSON no-op, not an empty failing database update', () => {
  const state = { settings: {} }, cache = new EngineStateCache();
  const request = { stateProtocol: 3, stateKey: crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex'), state };
  const result = cache.execute(request, s => { s.settings.optional = undefined; return { result: { code: 1 } }; });
  assert.equal(result.stateChanged, false); assert(!result.patches);
});
