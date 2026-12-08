import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneState, privateState, finishPrivateState, hasTruthyField } from '../server/clone-state.mjs';
import { seedUser } from '../server/demo/data.mjs';
import { workflowsH5 } from '../server/workflows.mjs';

test('JSON snapshot clones isolate every mutable branch and preserve money, images and special keys', () => {
  const original = JSON.parse('{"users":[{"balance":"10.00","warehouse":[{"id":1}],"pay":null}],"__proto__":{"polluted":true},"empty":[],"flag":false,"zero":0}');
  original.image = 'data:image/png;base64,'+'A'.repeat(20*1024*1024);
  const copy = cloneState(original);
  assert.deepEqual(copy,structuredClone(original));
  copy.users[0].balance='0.00';copy.users[0].warehouse[0].id=2;copy.users.push({});copy.empty.push('x');copy.__proto__.polluted=false;
  assert.equal(original.users[0].balance,'10.00');assert.equal(original.users[0].warehouse[0].id,1);assert.equal(original.users.length,1);assert.deepEqual(original.empty,[]);assert.equal(original.__proto__.polluted,true);assert.equal({}.polluted,undefined);
  assert.equal(Object.getPrototypeOf(copy),Object.prototype);
});

test('simultaneous browse views can edit nested fields and auction arrays without changing their source', () => {
  const original=JSON.parse('{"users":[{"warehouse":[{"stock":2}]}],"auctions":[{"status":"running"}],"__proto__":{"flag":false}}');
  const a=privateState(original), b=privateState(original);
  Object.getOwnPropertyDescriptor(a.users[0], 'warehouse').value[0].stock--;
  a.auctions[0].status='ended'; a.auctions.unshift({status:'scheduled'});
  delete a.users[0].warehouse; a.__proto__.flag=true;
  assert.deepEqual(cloneState(b), original);
  assert.equal(original.users[0].warehouse[0].stock,2);
  assert.equal(original.auctions.length,1);
  assert.equal(original.auctions[0].status,'running');
  assert.equal(original.__proto__.flag,false);
  assert.equal(JSON.parse(JSON.stringify(a)).auctions[1].status,'ended');
});

test('candidate snapshots share untouched history and preserve array shifts, deletes and newly assigned nested values', () => {
  const before={users:[{warehouse:[{id:9}]},{warehouse:[{id:3}]}],sessions:{old:{memberId:1}},history:[{past:true}]};
  const mutate=s=>{
    s.users[0].warehouse.unshift({...s.users[1].warehouse[0],id:11});
    s.sessions.next={memberId:2}; delete s.sessions.old;
    s.summary={rows:s.users[0].warehouse.slice()};
  };
  const expected=cloneState(before);mutate(expected);
  const draft=privateState(before);mutate(draft);
  const after=finishPrivateState(draft);
  assert.deepEqual(after,expected);
  assert.equal(after.history,before.history);
  assert.equal(after.users[1],before.users[1]);
  assert.equal(before.users[0].warehouse.length,1);
  assert.deepEqual(structuredClone(after),expected);
});

test('empty, missing and nested JSON values retain the same serialization', () => {
  for(const v of [null,0,false,'',[],{},[{x:undefined,y:[],z:{a:null}}],Object.assign(Object.create(null),{a:{x:1}})]) {
    const cloned=cloneState(v);assert.equal(JSON.stringify(cloned),JSON.stringify(v));assert.deepEqual(cloned,v);
  }
});
test('compatibility defaults use current draft truthiness without copying unrelated member history', () => {
  let copies = 0;
  const history = new Proxy([{id:1}],{get(target,key,receiver) {
    if (key === 'slice') copies++;
    return Reflect.get(target,key,receiver);
  }});
  const previous = {member_id:2, orders:history, ledger:history, warehouse:history,
    profits:history, notifications:history, payment:{name:'original'}, cards:null};
  const state = privateState({users:[previous], sessions:{}});
  const member = state.users[0];
  member.payment = false;
  delete member.cards;
  const store = {mode:'shared', state, user:()=>member};
  seedUser(store,member);
  assert.equal(workflowsH5(store,'/member/share',{},'token','GET').code,1);
  assert.equal(copies,0);
  assert.equal(hasTruthyField(member,'orders'),true);
  assert.deepEqual(member.payment,{});
  assert.deepEqual(member.cards,[]);
  assert.deepEqual(previous.payment,{name:'original'});
  assert.equal(previous.cards,null);
  member.orders[0].id=3;
  assert.equal(copies,1);
  const committed=finishPrivateState(state);
  assert.equal(committed.users[0].orders[0].id,3);
  assert.equal(committed.users[0].ledger,previous.ledger);
  assert.equal(previous.orders[0].id,1);
});
