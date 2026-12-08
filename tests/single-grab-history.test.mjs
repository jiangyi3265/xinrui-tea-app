import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {defaults} from '../server/workflows.mjs';
import {clock,dayKey} from '../server/schedule.mjs';
import {makeWarehouse,entry} from '../server/demo/data.mjs';
import {recordOfflineTrade} from '../server/offline-settlement.mjs';
const realClock=clock.now;after(()=>clock.now=realClock);
const day='2026-10-05',at=(time,date=day)=>clock.now=()=>Date.parse(date+'T'+time+':00+08:00');
const oldSlots=[{id:'default',name:'上午场',start:'09:30',end:'09:35'},{id:'archived',name:'历史下午场',start:'14:00',end:'14:05'}];
function fixture(){
 at('09:31');const state={users:[],sessions:{},nextId:100,catalog:[],auctions:[],auctionBids:[],adminNotices:[],content:{}};
 const store=createMemoryStore(state,()=>{},'shared'),admin=(route,p={},method='GET')=>sharedAdmin(store,'/tea'+route,p,{userName:'单场验收',userId:1},method);
 for(let i=0;i<2;i++)assert.equal(admin('/members',{phone:'1990000000'+i,nickName:'验收会员'+i,password:'135790',payPassword:'246810'},'POST').code,200);
 const users=state.users,tokens=users.map(u=>store.login(u));users.forEach(u=>{u.e_card_number='100.00';u.certification={status:'已通过'};u.payment={bank:'隔离银行',bank_name:u.nickName,bank_card:'6222000000000000'}});state.content.store.pay={...users[0].payment,bank_name:'平台'};
 const h=(route,p={},i=0)=>sharedH5(store,route,p,tokens[i],'POST');
 const product=admin('/products',{goods_name:'单场茶品',price:100,stock:20},'POST').data;
 state.content.business={...defaults,grabLimit:2};
 const configure=v=>admin('/content/business',{revision:admin('/content').data.rows.find(row=>row.id==='business').revision,value:{...state.content.business,...v}},'PUT');
 const buy=(p={})=>h('/order/toAddOrder',{goods_id:product.goods_id,request_id:'buy-'+Math.random().toString(36).slice(2),...p});
 // Build the persisted shape produced before the multi-session feature was stopped.
 const historical=(id='archived')=>{const goods=makeWarehouse(store.id(),product);goods.grab_day=day;goods.fuel_paid='2.00';goods.member_id=users[0].member_id;users[0].warehouse.unshift(goods);entry(store,users[0],'e_card_number',-2,'抢购燃料费',goods.order_id);recordOfflineTrade(store,users[0],goods,null,null,{...defaults,grabStart:'14:00',grabEnd:'14:05',grabSessionId:id,grabSessionName:'历史下午场'});return goods};
 const receipt=t=>{const image='data:image/png;base64,'+Buffer.from('receipt-'+t.id).toString('base64');assert.equal(h('/_upload',{image}).code,1);assert.equal(h('/settlement/voucher',{transferId:t.id,payment_voucher:image,request_id:'proof-'+t.id}).code,1)};
 return{state,store,users,admin,h,product,configure,buy,historical,receipt};
}
test('stale multi-session settings cannot create another grab room or reopen the day',()=>{
 const f=fixture();f.state.content.business.grabSessions=oldSlots;const before=JSON.stringify(f.state.content.business);
 const rows=f.h('/goods/getLootList').data.list;assert.equal(rows.length,1);assert.equal(rows[0].time_list.specialarea_id,'grab');assert.equal(rows[0].time_list.time.start_end_time,'09:30');
 at('14:01');assert.equal(f.buy().code,0);assert.equal(f.buy({session_id:'archived'}).code,0);assert.equal(f.h('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab:archived'}).code,0);
 assert.equal(JSON.stringify(f.state.content.business),before);
});
test('admin restores a daily time pair and cannot save multiple or custom sessions',()=>{
 const f=fixture();f.state.content.business.grabSessions=oldSlots;
 for(const grabSessions of [oldSlots,[],[oldSlots[1]]])assert.equal(f.configure({grabSessions}).code,400);
 const value={...f.state.content.business,grabStart:'10:00',grabEnd:'10:05'};delete value.grabSessions;
 assert.equal(f.admin('/content/business',{revision:f.admin('/content').data.rows.find(row=>row.id==='business').revision,value},'PUT').code,200);assert.equal(f.state.content.business.grabSessions,undefined);
 assert.equal(f.buy().code,0);at('10:01');assert.equal(f.buy().code,1);
});
test('recorded extra scenes remain readable but cannot accept new orders even during their old opening time',()=>{
 const f=fixture();at('14:01');f.historical();const before=JSON.stringify(f.state);
 assert.equal(f.h('/goods/getLootList').data.list.length,1);assert.equal(f.h('/settlement/session',{date:day,session_id:'archived'}).data.orders.buyer.length,1);
 assert.equal(f.buy({session_id:'archived'}).code,0);assert.equal(f.h('/order/getServiceCharge',{type:1,goods_id:f.product.goods_id,session_id:'archived'}).code,0);
 assert.equal(f.h('/index/close_consignment',{session_id:'archived'}).data.value,20);assert.equal(JSON.stringify(f.state),before);
});
test('historical multi-session balances and payment review remain isolated after switching back to daily grab',()=>{
 const f=fixture();assert.equal(f.buy().code,1);at('09:37');assert.equal(f.h('/settlement/generate').code,1);
 at('14:01');f.historical();at('14:07');assert.equal(f.admin('/settlements/generate',{date:day,session_id:'archived'},'PUT').code,200);
 assert.equal(f.state.offlineBatches.length,2);const first=f.state.offlineTransfers.find(t=>t.sessionId==='default'),old=f.state.offlineTransfers.find(t=>t.sessionId==='archived');
 f.receipt(old);const preview=f.admin('/settlements/confirm-all',{date:day,session_id:'archived'}).data;assert.equal(preview.transferCount,1);
 assert.equal(f.admin('/settlements/confirm-all',{date:day,session_id:'archived',revision:preview.revision,remark:'核实历史收款'},'PUT').code,200);
 assert.equal(first.status,'pending');assert.equal(old.status,'paid');assert.equal(f.h('/settlement/session',{date:day,session_id:'archived'}).data.canConsign,true);assert.equal(f.h('/settlement/session',{date:day,session_id:'default'}).data.canConsign,false);
 const next=f.h('/goods/getLootList').data.list;assert.equal(next.length,1);assert.equal(next[0].time_list.specialarea_id,'grab');
});
test('existing historical orders still cancel within five minutes and refund fuel once',()=>{
 const f=fixture();at('14:01');const old=f.historical();assert.equal(f.users[0].e_card_number,'98.00');at('14:03');
 assert.equal(f.h('/order/cancel_grab',{order_id:old.order_id}).code,1);assert.equal(f.h('/order/cancel_grab',{order_id:old.order_id}).code,1);assert.equal(f.users[0].e_card_number,'100.00');
 assert.equal(f.state.offlineTrades[0].status,'cancelled');assert.equal(f.users[0].ledger.filter(x=>x.remark==='取消抢购退回燃料费').length,1);
});
test('daily limit, fuel refund and the next day continue to work after rollback',()=>{
 const f=fixture();f.state.content.business.grabLimit=1;const first=f.buy();assert.equal(first.code,1);assert.equal(f.buy().code,0);
 assert.equal(f.h('/order/cancel_grab',{order_id:first.data.order_id}).code,1);assert.equal(f.users[0].e_card_number,'100.00');assert.equal(f.buy().code,1);
 at('09:31','2026-10-06');assert.equal(f.buy().code,1);assert.equal(dayKey(clock.now()),'2026-10-06');
});
test('listed own consignments have a private ownership flag and self-purchase never charges fuel',()=>{
 const f=fixture(),own=makeWarehouse(f.store.id(),f.product),other=makeWarehouse(f.store.id(),f.product);
 for(const [i,w] of [[0,own],[1,other]]){Object.assign(w,{pay_status:'寄卖中',sale_price:'103.00'});f.users[i].warehouse.push(w)}
 const rows=f.h('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab'}).data.list.data;
 assert.equal(rows.length,3);assert.equal(rows.find(x=>x.order_id===own.order_id).is_own,true);assert.equal(rows.find(x=>x.order_id===other.order_id).is_own,false);assert(rows.every(x=>x.member_id===undefined));
 const before=JSON.stringify(f.state);assert.equal(f.buy({order_id:own.order_id}).code,0);assert.equal(f.h('/order/getServiceCharge',{type:1,goods_id:f.product.goods_id,order_id:own.order_id}).code,0);assert.equal(JSON.stringify(f.state),before);
 assert.equal(f.buy({order_id:other.order_id}).code,1);
});
