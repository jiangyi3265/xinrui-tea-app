import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { EngineStateCache } from '../server/engine-state.mjs';
import { snapshotReadRoutes } from '../server/read-routes.mjs';
import { createMemoryStore } from '../server/store.mjs';
import { sharedH5 } from '../server/shared-api.mjs';
import modules from '../src/runtime/application.js';

test('read projections never persist initialization and cannot bypass write authorization', () => {
  const state = { users: [], sessions: {}, nextId: 100, catalog: [], content: {}, auctions: [], auctionBids: [] };
  const raw = JSON.stringify(state), key = crypto.createHash('sha256').update(raw).digest('hex'), cache = new EngineStateCache();
  for (const route of snapshotReadRoutes) {
    const request = { state, stateKey:key, stateProtocol:3, readOnly:true, route, method:'POST' };
    const response = cache.execute(request, s => ({result:sharedH5(createMemoryStore(s,()=>{},'shared'),route,{specialarea_id:'grab'},'', 'POST')}));
    assert.equal(response.stateChanged,false); assert.equal(response.patches,undefined); assert.equal(JSON.stringify(state),raw);
  }
  for (const route of ['/order/toAddOrder','/member/accountLogin','/settlement/session','/member/readNotification','/tea/members']) {
    assert.throws(()=>cache.execute({state,stateKey:key,stateProtocol:3,readOnly:true,route,method:'POST'},()=>{throw Error('business must not run')}), /not snapshot read only/);
  }
  assert.throws(()=>cache.execute({state,stateKey:key,stateProtocol:3,readOnly:true,route:'/goods/getLootList',method:'PUT'},()=>{}),/not snapshot read only/);
  assert.throws(()=>cache.execute({state,stateKey:key,stateProtocol:3,readOnly:true,route:'/goods/getLootList',method:'GET',actor:{userId:1}},()=>{}),/not snapshot read only/);
  // Cross-language drift would either lock a hot read or permit a mutation.
  const java=fs.readFileSync(new URL('../../RuoYi-Vue/ruoyi-admin/src/main/java/com/ruoyi/web/tea/TeaBusinessService.java',import.meta.url),'utf8');
  const list=java.match(/SNAPSHOT_READS = java.util.Set.of\(([\s\S]*?)\);/)[1];
  assert.deepEqual([...list.matchAll(/"([^"\n]+)"/g)].map(x=>x[1]).sort(),[...snapshotReadRoutes].sort());
});

test('request wrapper settles HTTP errors, missing callbacks and synchronous transport failures', async () => {
  const oldUni=globalThis.uni, oldTimeout=globalThis.setTimeout, oldClear=globalThis.clearTimeout;
  try {
    let timer, options, aborted=0;
    globalThis.setTimeout=fn=>{timer=fn;return 1};globalThis.clearTimeout=()=>{};
    globalThis.uni={getStorageSync:()=>'',stopPullDownRefresh(){},request(p){options=p;return{abort(){aborted++}}}};
    const module={exports:{}};modules['6879'](module,module.exports,id=>id==='4ea4'?(x=>({default:x})):id==='f121'?{url:'/app'}:()=>{});
    const request=module.exports.default;
    let p=request('/order/toAddOrder');const rejected=assert.rejects(p,/请求超时/);timer();await rejected;assert.equal(aborted,1);
    options.success({statusCode:200,data:{code:1}}); // Late success must not settle twice.
    p=request('/order/toAddOrder');const http=assert.rejects(p,/服务暂时繁忙/);options.success({statusCode:503,data:{code:503}});await http;
    p=request('/goods/getLootList');options.success({statusCode:200,data:{code:1,data:[]}});assert.equal((await p).data.code,1);
    globalThis.uni.request=()=>{throw new Error('offline')};await assert.rejects(request('/goods/getLootList'),/offline/);
  } finally {globalThis.uni=oldUni;globalThis.setTimeout=oldTimeout;globalThis.clearTimeout=oldClear}
});
