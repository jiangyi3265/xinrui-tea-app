import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {EngineStateCache} from '../server/engine-state.mjs';
import {clock,cents} from '../server/schedule.mjs';
import {splitConsignment} from '../server/consignments.mjs';
import {commissionSnapshot,settleCommission} from '../server/workflows.mjs';
const oldClock=clock.now;after(()=>clock.now=oldClock);
const day='2026-10-15',at=time=>clock.now=()=>Date.parse(day+'T'+time+'+08:00');
function setup(){
 at('09:31:00');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(r,p={},method='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'qa'},method);
 for(let i=0;i<5;i++)assert.equal(admin('/members',{phone:'1994000000'+i,nickName:'复查'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 for(const u of state.users){u.certification={status:'已通过'};u.e_card_number='1000.00'}
 const tokens=state.users.map(u=>store.login(u)),h5=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 const move=(u,parent,id)=>admin('/members/'+u.member_id,{action:'moveTeam',parentId:parent.member_id,revision:admin('/members/'+u.member_id+'/team').data.revision,request_id:id},'PUT');
 const policy=()=>structuredClone(admin('/content').data.rows.find(r=>r.id==='business'));
 const lot=(owner,price)=>{const id=store.id(),w={order_id:id,order_no:'W'+id,member_id:owner.member_id,goods_id:77,goods_name:'深度复查寄售',image:'/tea.png',pay_price:'4999.99',sale_price:price.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0};owner.warehouse.push(w);return w};
 admin('/members');return {state,store,admin,h5,move,policy,lot};
}

test('two rule editors cannot silently replace each other\'s threshold or split count',()=>{
 const f=setup(),first=f.policy(),second=f.policy();
 const a=f.admin('/content/business',{revision:first.revision,value:{...first.value,consignmentSplitThreshold:7000}},'PUT');assert.equal(a.code,200,a.msg);
 const snapshot=JSON.stringify(f.state);
 const b=f.admin('/content/business',{revision:second.revision,value:{...second.value,consignmentSplitCount:3}},'PUT');
 assert.equal(b.code,400,'stale editor must not restore the old threshold');assert.match(b.msg,/规则已更新/);assert.equal(JSON.stringify(f.state),snapshot);
 assert.equal(f.admin('/content/business',{value:{...second.value,consignmentSplitCount:3}},'PUT').code,400,'an already-open legacy form must refresh before sending its full configuration');assert.equal(JSON.stringify(f.state),snapshot);
 const refreshed=f.policy();assert.equal(refreshed.value.consignmentSplitThreshold,7000);
 assert.equal(f.admin('/content/business',{revision:refreshed.revision,value:{...refreshed.value,consignmentSplitCount:3}},'PUT').code,200);
 assert.equal(f.state.content.business.consignmentSplitThreshold,7000);assert.equal(f.state.content.business.consignmentSplitCount,3);
});

test('retrying a saved rule after a lost response is a no-op, but later edits are protected',()=>{
 const f=setup(),row=f.policy(),body={revision:row.revision,value:{...row.value,consignmentSplitThreshold:6000,consignmentSplitCount:3}};
 assert.equal(f.admin('/content/business',body,'PUT').code,200);const saved=JSON.stringify(f.state);
 assert.equal(f.admin('/content/business',body,'PUT').code,200);assert.equal(JSON.stringify(f.state),saved);
 const current=f.policy();assert.equal(f.admin('/content/business',{revision:current.revision,value:{...current.value,consignmentSplitCount:4}},'PUT').code,200);
 assert.equal(f.admin('/content/business',body,'PUT').code,400);assert.equal(f.state.content.business.consignmentSplitCount,4);
});

test('moving the buyer before settlement keeps prior team transfers and commission recipients intact',()=>{
 const f=setup(),[oldLeader,buyer,seller,newLeader]=f.state.users;buyer.parentId=oldLeader.member_id;seller.parentId=oldLeader.member_id;
 assert.equal(f.admin('/content/business',{value:{settlementMode:'teamNet',directRate:5}},'PUT').code,200);
 const source=f.lot(seller,1000);assert.equal(f.h5('/order/toAddOrder',{order_id:source.order_id,request_id:'team-history-buy'},1).code,1);
 const oldTrade=structuredClone(f.state.offlineTrades[0]);
 const order={order_id:99990,pay_price:'100.00',receipt_status:{value:20},pay_status:{value:20},pay_type:{value:2},commissionPolicy:commissionSnapshot(f.store,buyer)};
 assert.equal(f.move(buyer,newLeader,'team-history-move').code,200);settleCommission(f.store,buyer,order);
 assert.equal(oldLeader.amount,'5.00');assert.equal(newLeader.amount,'0.00');
 at('09:37:00');assert.equal(sharedAdmin(f.store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT').code,200);
 const trade=f.state.offlineTrades[0];assert.equal(trade.buyerRoot,oldTrade.buyerRoot);assert.equal(trade.sellerRoot,oldTrade.sellerRoot);
 assert.equal(f.state.offlineBatches.length,1);assert.equal(f.state.offlineBatches[0].rootId,oldLeader.member_id);assert.equal(f.state.offlineTransfers.length,1);
 assert.equal(f.state.offlineTransfers[0].payerId,buyer.member_id);assert.equal(f.state.offlineTransfers[0].payeeId,seller.member_id);assert.equal(f.state.offlineTransfers[0].amount,'1000.00');
});

test('three split lots settle once, then automatically relist at the new buyer\'s price and ownership',()=>{
 const f=setup(),[seller,buyer]=f.state.users;
 assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:6000,consignmentSplitCount:3,grabLimit:5}},'PUT').code,200);
 const source=f.lot(seller,7001),parts=splitConsignment(f.store,seller,source);assert.equal(parts.length,3);
 for(const part of parts)assert.equal(f.h5('/order/toAddOrder',{order_id:part.order_id,request_id:'deep-buy-'+part.order_id},1).code,1);
 at('09:37:00');assert.equal(sharedAdmin(f.store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT').code,200);
 let p=f.admin('/settlements/confirm-all',{date:day}).data;assert.equal(f.admin('/settlements/confirm-all',{date:day,revision:p.revision,remark:'隔离复查确认'},'PUT').code,200);
 p=f.admin('/settlements/platform-payout-all',{date:day}).data;const payout={date:day,revision:p.revision,request_id:'deep-review-payout',remark:'隔离线下已核对',confirmed:true};assert.equal(f.admin('/settlements/platform-payout-all',payout,'PUT').code,200);
 const profit=seller.score;assert.equal(f.admin('/settlements/platform-payout-all',payout,'PUT').code,200);assert.equal(seller.score,profit);assert(parts.every(w=>w.pay_status==='已售出'));
 assert.equal(buyer.warehouse.reduce((n,w)=>n+cents(w.pay_price),0),700100);
 assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:2000,consignmentSplitCount:2}},'PUT').code,200);
 at('14:31:00');const maintained=sharedAdmin(f.store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT');assert.equal(maintained.code,200,maintained.msg);
 const relisted=buyer.warehouse.filter(w=>w.pay_status==='寄卖中');assert.equal(relisted.length,6);assert(relisted.every(w=>w.member_id===buyer.member_id&&w.splitOwnerId===buyer.member_id));
 assert.equal(relisted.reduce((n,w)=>n+cents(w.pay_price),0),700100);assert.equal(relisted.reduce((n,w)=>n+Number(w.sale_price),0),7211);
 const snapshot=JSON.stringify(f.state);sharedAdmin(f.store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT');assert.equal(JSON.stringify(f.state),snapshot);
});

test('protocol 3 persists team, stock, rules and 100 split children exactly while rejected requests commit nothing',()=>{
 const f=setup(),[seller,child,,target]=f.state.users;child.parentId=seller.member_id;f.lot(seller,10001);
 assert.equal(f.admin('/products',{goods_name:'协议库存',price:500,stock:20},'POST').code,200);
 let committed=JSON.parse(JSON.stringify(f.state));const cache=new EngineStateCache();
 const call=(route,params,method='PUT')=>{
  const before=structuredClone(committed),key=crypto.createHash('sha256').update(JSON.stringify(before)).digest('hex');let expected;
  const response=cache.execute({stateProtocol:3,stateKey:key,state:before,actor:{userId:1}},state=>{const store=createMemoryStore(state,()=>{},'shared');const result=sharedAdmin(store,'/tea'+route,params,{userId:1,userName:'qa'},method);expected=JSON.parse(JSON.stringify(result.code===200?state:before));return {result}});
  for(const p of response.patches||[]){const parent=p.path.slice(0,-1).reduce((o,k)=>o[k],committed),key=p.path.at(-1);if(p.op==='set')parent[key]=structuredClone(p.value);else if(Array.isArray(parent))parent.splice(key,1);else delete parent[key]}
  assert.deepEqual(committed,expected);return response;
 };
 const preview=call('/members/'+child.member_id+'/team',{},'GET').result.data;
 const move={action:'moveTeam',parentId:target.member_id,revision:preview.revision,request_id:'patch-team-request'};
 assert.equal(call('/members/'+child.member_id,move).result.code,200);assert.equal(call('/members/'+child.member_id,move).stateChanged,false);
 const stock={request_id:'patch-stock-request',stock:8,items:[{goodsId:committed.catalog[0].goods_id,expectedStock:20}]};assert.equal(call('/products/bulk-stock',stock).result.code,200);assert.equal(call('/products/bulk-stock',stock).stateChanged,false);
 const conflict=call('/products/bulk-stock',{...stock,request_id:'patch-stock-conflict',stock:4});assert.equal(conflict.result.code,400);assert.equal(conflict.stateChanged,false);
 assert.equal(call('/content/business',{value:{consignmentSplitThreshold:5000,consignmentSplitCount:100}}).result.code,200);
 // The ordinary edit path splits and prepends the child inventory in the same transaction.
 const listing=call('/products',{source:'consignment'},'GET').result.data.rows[0];assert.equal(call('/products/'+listing.product_id,{listing_revision:listing.listing_revision,approvalStatus:10}).result.code,200);
 assert.equal(committed.users[0].warehouse.filter(w=>w.pay_status==='寄卖中').length,100);assert.equal(committed.consignmentSplits.length,1);
});
