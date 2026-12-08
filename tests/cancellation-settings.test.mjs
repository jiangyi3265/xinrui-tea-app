import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin, sharedH5} from '../server/shared-api.mjs';
import {defaults} from '../server/workflows.mjs';
import {clock} from '../server/schedule.mjs';
import {cancellationDeadline, settlementReadyAt} from '../server/offline-settlement.mjs';
import {generateClosedSettlements} from '../server/settlement-maintenance.mjs';

const realClock=clock.now; after(()=>clock.now=realClock);
const day='2026-10-21';
const at=(time,date=day)=>clock.now=()=>Date.parse(date+'T'+time+'+08:00');
function fixture() {
  at('09:31:00');
  const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]};
  const store=createMemoryStore(state,()=>{},'shared');
  const admin=(r,p={},method='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'取消时限验收'},method);
  assert.equal(admin('/members',{phone:'19900000001',nickName:'取消验收',password:'135790',payPassword:'246810'},'POST').code,200);
  const user=state.users[0],token=store.login(user);
  user.certification={status:'已通过'};user.e_card_number='1000.00';
  state.content.business={...defaults,grabLimit:10};
  const product=admin('/products',{goods_name:'取消验收茶',price:100,stock:20},'POST').data;
  const h=(r,p={})=>sharedH5(store,r,p,token,'POST');
  const buy=(p={})=>{const r=h('/order/toAddOrder',{goods_id:product.goods_id,request_id:crypto.randomUUID(),...p});assert.equal(r.code,1,r.msg);return r.data.order_id};
  const policy=()=>admin('/content').data.rows.find(r=>r.id==='business');
  const configure=v=>{const p=policy();return admin('/content/business',{revision:p.revision,value:{...p.value,...v}},'PUT')};
  const row=id=>h('/warehouse/list',{side:'buyer'}).data.find(x=>x.order_id===id);
  const cancel=id=>h('/order/cancel_grab',{order_id:id});
  return {state,store,user,admin,h,buy,policy,configure,row,cancel,product};
}

test('cancellation setting validates integer minutes and stale saves without changing other rules',()=>{
  const f=fixture(),before=JSON.stringify(f.state.content.business);
  for(const value of [0,-1,1441,1.5,null,'15',true]) {
    const r=f.configure({grabCancelMinutes:value});assert.equal(r.code,400);assert.match(r.msg,/取消时限/);
    assert.equal(JSON.stringify(f.state.content.business),before);
  }
  const stale=f.policy();
  for(const n of [1,15,1440])assert.equal(f.configure({grabCancelMinutes:n}).code,200);
  assert.equal(f.policy().value.grabCancelMinutes,1440);
  assert.deepEqual({...f.state.content.business,grabCancelMinutes:5},JSON.parse(before));
  assert.equal(f.admin('/content/business',{revision:stale.revision,value:{...stale.value,grabCancelMinutes:30}},'PUT').code,400);
  assert.equal(f.policy().value.grabCancelMinutes,1440);
});

test('each new order snapshots its window, client overrides are ignored, and retries retain the original window',()=>{
  const f=fixture();
  const first=f.buy({request_id:'same-cancel-order'});assert.equal(f.row(first).cancelUntil-clock.now(),5*60000);
  assert.equal(f.configure({grabCancelMinutes:15}).code,200);
  assert.equal(f.buy({request_id:'same-cancel-order'}),first);
  const second=f.buy({grabCancelMinutes:1440,cancelWindowMinutes:1440});
  assert.equal(f.row(first).cancelUntil-clock.now(),5*60000);
  assert.equal(f.row(second).cancelUntil-clock.now(),15*60000);
  assert.equal(f.configure({grabCancelMinutes:1}).code,200);
  const third=f.buy();assert.equal(f.row(third).cancelUntil-clock.now(),60000);
  assert.equal(f.row(second).cancelUntil-clock.now(),15*60000);
  assert.equal(f.state.offlineTrades.length,3);
});

test('historical orders without a snapshot retain exactly five minutes after a configuration change',()=>{
  const f=fixture(),id=f.buy();delete f.state.offlineTrades[0].cancelWindowMinutes;
  assert.equal(f.configure({grabCancelMinutes:60}).code,200);
  at('09:36:00.001');assert.equal(f.row(id).canCancel,false);
  const before=JSON.stringify(f.state);assert.match(f.cancel(id).msg,/超过 5 分钟/);assert.equal(JSON.stringify(f.state),before);
});

test('custom deadline remains inclusive and returns inventory and fuel once; expiry rejects without side effects',()=>{
  const f=fixture();assert.equal(f.configure({grabCancelMinutes:15}).code,200);
  const first=f.buy(),second=f.buy();assert.equal(f.user.e_card_number,'996.00');
  at('09:46:00');assert.equal(f.row(first).canCancel,true);assert.equal(f.cancel(first).code,1);
  assert.equal(f.user.e_card_number,'998.00');assert.equal(f.state.catalog[0].spec[0].stock_num,19);
  const after=JSON.stringify(f.state);assert.equal(f.cancel(first).code,1);assert.equal(JSON.stringify(f.state),after);
  at('09:46:00.001');assert.equal(f.row(second).canCancel,false);
  assert.match(f.cancel(second).msg,/超过 15 分钟/);assert.equal(JSON.stringify(f.state),after);
});

test('manual and automatic settlement wait for the latest live order deadline, even if a later order uses fewer minutes',()=>{
  const f=fixture();assert.equal(f.configure({grabCancelMinutes:30}).code,200);f.buy();
  at('09:34:00');assert.equal(f.configure({grabCancelMinutes:1}).code,200);f.buy();
  at('09:36:00');const session=f.state.offlineSessions[day];
  assert.equal(settlementReadyAt(f.store,session),Date.parse(day+'T10:01:00+08:00'));
  assert.equal(f.h('/settlement/session').data.phase,'cancelling');
  assert.equal(f.admin('/settlements/generate',{date:day},'PUT').code,400);
  assert.equal(generateClosedSettlements(f.store),0);assert.equal((f.state.offlineTransfers||[]).length,0);
  at('10:01:00');assert.equal(generateClosedSettlements(f.store),0);
  at('10:01:00.001');assert.equal(generateClosedSettlements(f.store),1);
  assert.equal(session.status,'frozen');assert.equal(f.state.offlineTransfers.reduce((n,t)=>n+Number(t.amount),0),200);
  assert.equal(generateClosedSettlements(f.store),0);
});

test('cancelling the only long-window order releases settlement for remaining expired orders',()=>{
  const f=fixture();assert.equal(f.configure({grabCancelMinutes:30}).code,200);const long=f.buy();
  assert.equal(f.configure({grabCancelMinutes:1}).code,200);f.buy();at('09:36:00');
  assert.equal(generateClosedSettlements(f.store),0);assert.equal(f.cancel(long).code,1);
  assert.equal(generateClosedSettlements(f.store),1);assert.equal(f.user.e_card_number,'998.00');
  assert.equal(f.state.offlineTransfers.reduce((n,t)=>n+Number(t.amount),0),100);
});

test('cross-midnight windows remain accessible in the buyer warehouse and disappear after cancellation',()=>{
  const f=fixture();assert.equal(f.configure({grabStart:'23:50',grabEnd:'23:55',grabCancelMinutes:30}).code,200);
  at('23:54:00');const id=f.buy();const deadline=cancellationDeadline(f.state.offlineTrades[0]);
  at('00:10:00','2026-10-22');assert.equal(f.row(id).canCancel,true);assert.equal(f.row(id).cancelUntil,deadline);
  assert.equal(generateClosedSettlements(f.store),0);assert.equal(f.cancel(id).code,1);
  assert.equal(f.row(id),undefined);assert.equal(f.user.e_card_number,'1000.00');
  assert.equal(generateClosedSettlements(f.store),1);
});

test('missing legacy configuration uses five minutes without mutating past trades',()=>{
  const f=fixture();delete f.state.content.business.grabCancelMinutes;
  const id=f.buy();assert.equal(f.row(id).cancelUntil-clock.now(),300000);
  assert.equal(f.state.offlineTrades[0].cancelWindowMinutes,5);
});
