import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EngineStateCache } from '../server/engine-state.mjs';

const key = state => crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
const input = state => ({ stateProtocol: 2, stateKey: key(state), state });
const success = state => ({ result: { code: 1, data: state.balance }, subject: 'member:1' });
const v4 = (state, next = crypto.randomBytes(32).toString('hex')) => ({ ...input(state), stateProtocol: 4, nextStateKey: next });

test('protocol 4 reuses candidate output without mutating the committed input; rollback uses old key', () => {
  const cache = new EngineStateCache(), initial = { balance: 50, history: [] }, request = v4(initial);
  const changed = cache.execute(request, s => { s.balance -= 2; s.history.unshift('purchase'); return success(s); });
  assert.equal(changed.nextStateKey, request.nextStateKey);
  assert.equal(changed.stateChanged, true);
  assert.equal('state' in changed, false);
  const read = stateKey => cache.execute({ stateProtocol: 4, stateKey, nextStateKey: crypto.randomBytes(32).toString('hex') }, success);
  assert.equal(read(request.stateKey).result.data, 50);
  assert.equal(read(changed.nextStateKey).result.data, 48);
  assert.deepEqual(initial, { balance: 50, history: [] });
  assert.throws(() => cache.execute({ ...request, nextStateKey: request.stateKey }, success), /Invalid next/);
  assert.throws(() => cache.execute(request, success), /Invalid next/);
});

test('protocol 4 emits only newly claimed vouchers and never caches a rejected mutation', () => {
  const cache = new EngineStateCache(), initial = { balance: 50, voucherClaims: { old: 'member:1' } };
  const accepted = cache.execute(v4(initial), s => { s.voucherClaims.fresh = 'member:2'; return success(s); });
  assert.deepEqual(accepted.newVoucherClaims, { fresh: 'member:2' });
  const rejectedRequest = v4(initial);
  const rejected = cache.execute(rejectedRequest, s => { s.balance = 0; s.voucherClaims.bad = 'member:3'; return { result: { code: 0 } }; });
  assert.equal(rejected.stateChanged, false);
  assert.equal(cache.entries.has(rejectedRequest.nextStateKey), false);
  assert.equal('newVoucherClaims' in rejected, false);
});

test('protocol 4 committed key survives successive writes; eviction and restart request SQL refill', () => {
  const cache = new EngineStateCache(16000); let request = v4({ balance: 50 });
  for (let i = 0; i < 12; i++) {
    const result = cache.execute(request, s => { s.balance--; return success(s); });
    assert.equal(result.result.data, 49-i);
    request = { stateProtocol: 4, stateKey: result.nextStateKey, nextStateKey: crypto.randomBytes(32).toString('hex') };
  }
  assert.ok(cache.entries.size <= 3);
  assert.ok(cache.bytes <= cache.maxBytes);
  assert.equal(new EngineStateCache().execute(request, () => assert.fail('must not execute a miss')).stateRequired, true);
  assert.equal(cache.execute({ ...v4({ balance: 50 }), state: undefined }, success).stateRequired, true);
});

test('cache miss never executes a business operation; an unchanged read omits state', () => {
  const cache = new EngineStateCache(), state = { balance: 5, voucher: 'data:image/png;base64,' + 'A'.repeat(12_000_000) };
  const request = input(state);
  assert.equal(cache.execute({ ...request, state: undefined }, () => { throw Error('must not execute'); }).stateRequired, true);
  assert.deepEqual(cache.execute(request, success), { stateProtocol: 2, result: { code: 1, data: 5 }, subject: 'member:1', stateChanged: false });
  assert.equal(JSON.stringify(cache.execute({ ...request, state: undefined }, success)).length < 200, true);
});

test('overlapping reads retain their own committed revision across login and order writes within the byte limit', () => {
  const initial={history:['x'.repeat(16000)],balance:50};
  const cache=new EngineStateCache(96000);
  const first=v4(initial);
  let stateKey=first.stateKey;
  const keys=[];
  for(let i=0;i<27;i++) {
    const req={...v4(initial),stateKey,state:i ? undefined : initial,method:'POST',route:'/order/toAddOrder'};
    const changed=cache.execute(req,s=>{s.balance--;return success(s)});
    keys.push(changed.nextStateKey);
    assert.ok(changed.stateChanged);
    stateKey=changed.nextStateKey;
    assert.ok(cache.bytes <= cache.maxBytes);
    assert.ok(cache.entries.size <= 16);
  }
  const read=k=>cache.execute({...v4(initial),state:undefined,stateKey:k,readOnly:true,route:'/goods/getLootList',method:'GET'},success);
  assert.equal(read(keys[26]).result.data,23);
  assert.equal(read(keys[25]).result.data,24);
  assert.equal(initial.balance,50);
  const rejected=cache.execute({...v4(initial),stateKey,state:undefined,method:'POST',route:'/order/toAddOrder'},s=>{
    s.balance=0;return {result:{code:0}};
  });
  assert.equal(rejected.stateChanged,false);
  assert.equal(read(stateKey).result.data,23);
});

test('uncommitted success and rejected mutations cannot change a cached snapshot', () => {
  const cache = new EngineStateCache(), state = { balance: 5, history: [] }, request = input(state);
  const changed = cache.execute(request, s => { s.balance -= 2; s.history.push('pending'); return success(s); });
  assert.equal(changed.stateChanged, true); assert.equal(changed.state.balance, 3);
  const rejected = cache.execute({ ...request, state: undefined }, s => { s.balance = 0; return { result: { code: 0 }, subject: 'member:1' }; });
  assert.equal(rejected.stateChanged, false); assert.equal('state' in rejected, false);
  assert.equal(cache.execute({ ...request, state: undefined }, success).result.data, 5);
  assert.deepEqual(state, { balance: 5, history: [] });
});

test('out-of-order SQL refills serve the exact read version without evicting login and rollback keys', () => {
  const cache = new EngineStateCache(96000);
  const initial = {balance: 50, history: ['x'.repeat(4000)]};
  const coldRead = (stateKey, state) => cache.execute({
    ...v4(initial), stateKey, state, readOnly: true, method: 'POST', route: '/goods/getLootList'
  }, draft => {
    const response = success(draft);
    draft.balance = 999;
    return response;
  });
  const initialKey = key(initial);
  assert.equal(coldRead(initialKey).stateRequired, true);
  assert.equal(coldRead(initialKey, initial).result.data, 50);
  let latest = initialKey;
  const revisions = [latest];
  for (let n = 0; n < 12; n++) {
    const written = cache.execute({
      ...v4(initial), state: undefined, stateKey: latest, route: '/member/accountLogin', method: 'POST'
    }, draft => { draft.balance++; return success(draft); });
    revisions.push(latest = written.nextStateKey);
  }
  const occupied = cache.bytes;
  const historical = {balance: 1, history: initial.history}, first = key(historical);
  assert.equal(coldRead(first, historical).result.data, 1);
  assert.equal(coldRead(first).result.data, 1);
  assert.ok(cache.bytes > occupied && cache.bytes <= cache.maxBytes);
  assert.throws(() => cache.execute({...v4(initial, first), state: undefined}, success), /Invalid next/);
  const secondHistorical = {balance: 2, history: initial.history}, second = key(secondHistorical);
  assert.equal(coldRead(second, secondHistorical).result.data, 2);
  assert.equal(coldRead(first).stateRequired, true);
  const oversized = {balance: 3, history: ['x'.repeat(cache.maxBytes)]};
  assert.equal(coldRead(key(oversized), oversized).result.data, 3);
  assert.equal(coldRead(key(oversized)).stateRequired, true);
  for (const [index, revision] of revisions.entries()) {
    assert.equal(coldRead(revision).result.data, 50 + index);
  }
  // A transaction that selects the refill itself can still write or roll back.
  const promote = cache.execute({
    ...v4(initial), state: undefined, stateKey: second, route: '/member/accountLogin', method: 'POST'
  }, draft => { draft.balance++; return success(draft); });
  assert.equal(coldRead(promote.nextStateKey).result.data, 3);
  assert.equal(coldRead(second).result.data, 2);
  assert.equal(coldRead(latest).result.data, 62);
  assert.ok(cache.bytes <= cache.maxBytes);
});

test('writes reclaim the historical read slot first when retained bytes approach the limit', () => {
  const first = {balance: 1, history: ['x'.repeat(3000)]};
  const past = {balance: 9, history: first.history};
  const cache = new EngineStateCache(15800);
  const read = (stateKey, state) => cache.execute({
    ...v4(first), stateKey, state, readOnly: true, method: 'GET', route: '/goods/getLootList'
  }, success);
  read(key(first), first);
  read(key(past), past);
  assert.equal(read(key(past)).result.data, 9);
  let current = key(first);
  for (let n = 0; n < 3; n++) {
    const changed = cache.execute({
      ...v4(first), stateKey: current, state: undefined, route: '/member/accountLogin', method: 'POST'
    }, draft => { draft.balance++; return success(draft); });
    current = changed.nextStateKey;
    assert.ok(cache.bytes <= cache.maxBytes);
  }
  assert.equal(read(key(past)).stateRequired, true);
  assert.equal(read(key(first)).result.data, 1);
  assert.equal(read(current).result.data, 4);
});

test('rollback retry and a committed new snapshot use their exact content keys', () => {
  const cache = new EngineStateCache(), old = { balance: 5 }, next = { balance: 3 };
  cache.execute(input(old), success); cache.execute(input(next), success);
  assert.equal(cache.execute({ ...input(old), state: undefined }, success).stateRequired, true);
  assert.equal(cache.execute(input(old), success).result.data,5);
  cache.execute(input(next),success);
  assert.equal(cache.execute({ ...input(next), state: undefined }, success).result.data, 3);
});

test('eviction, engine restart and oversized snapshots safely request refill', () => {
  const cache = new EngineStateCache(1100), state = { balance: 5 };
  cache.execute(input(state), success);
  cache.execute(input({ balance: 6 }), success);
  assert.equal(cache.execute({ ...input(state), state: undefined }, success).stateRequired, true);
  assert.equal(new EngineStateCache().execute({ ...input(state), state: undefined }, success).stateRequired, true);
  const big = { balance: 7, image: 'A'.repeat(2000) };
  assert.equal(cache.execute(input(big), success).result.data, 7);
  assert.equal(cache.execute({ ...input(big), state: undefined }, success).stateRequired, true);
});

test('legacy protocol retains full state and rolls back failed operations', () => {
  const cache = new EngineStateCache(), state = { balance: 5 };
  const result = cache.execute({ state }, s => { s.balance = 0; return { result: { code: 0 }, subject: 'anonymous' }; });
  assert.deepEqual(result.state, state);
  assert.deepEqual(cache.execute({ state }, success).state, state);
});

test('cached snapshots do not cache authorization or time dependent results', () => {
  const cache = new EngineStateCache(), state = { users: [{ id: 1, enabled: true }] }, request = input(state);
  let actor = 1, now = 1;
  const run = s => ({ result: { code: 1, data: { authorized: s.users.some(u => u.id === actor && u.enabled), now } } });
  assert.deepEqual(cache.execute(request, run).result.data, { authorized: true, now: 1 });
  actor = 2; now = 2;
  assert.deepEqual(cache.execute({ ...request, state: undefined }, run).result.data, { authorized: false, now: 2 });
  const disabled = { users: [{ id: 1, enabled: false }] }; actor = 1;
  assert.equal(cache.execute(input(disabled), run).result.data.authorized, false);
});
