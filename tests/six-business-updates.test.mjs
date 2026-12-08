import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore,passwordHash} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {clock} from '../server/schedule.mjs';
import {splitConsignment} from '../server/consignments.mjs';
const original=clock.now;after(()=>clock.now=original);
const day='2026-10-14',at=time=>clock.now=()=>Date.parse(day+'T'+time+'+08:00');
function setup(){
 at('09:31:00');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(r,p={},method='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'qa'},method);
 for(let i=0;i<3;i++)assert.equal(admin('/members',{phone:'1991000000'+i,nickName:'测试'+i,password:'012345',payPassword:'246810',memberRemark:'姓名'+i},'POST').code,200);
 for(const u of state.users){u.certification={status:'已通过'};u.e_card_number='1000.00'}
 const tokens=state.users.map(u=>store.login(u));
 const h5=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 const list=(i,price)=>{const id=store.id(),w={order_id:id,order_no:'W'+id,member_id:state.users[i].member_id,goods_id:77,goods_name:'测试寄售',image:'/tea.png',pay_price:price.toFixed(2),sale_price:price.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0,grab_day:'2026-10-12'};state.users[i].warehouse.push(w);return w};
 const buy=(i,w)=>{const r=h5('/order/toAddOrder',{order_id:w.order_id,request_id:'grab-six-'+w.order_id},i);assert.equal(r.code,1,r.msg);return r.data.order_id};
 const maintain=()=>sharedAdmin(store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT');
 const collect=()=>{const p=admin('/settlements/confirm-all',{date:day}).data;return admin('/settlements/confirm-all',{date:day,revision:p.revision,remark:'核对线下收款'},'PUT')};
 const payout=()=>{const p=admin('/settlements/platform-payout-all',{date:day}).data;const body={date:day,revision:p.revision,request_id:'offline-batch-six',remark:'已线下核对全部到账',confirmed:true};return {p,body,result:admin('/settlements/platform-payout-all',body,'PUT')}};
 admin('/members');
 return {state,store,admin,h5,tokens,list,buy,maintain,collect,payout};
}

test('member deletion hides account and invalidates sessions while preserving history and team roots',()=>{
 const f=setup(),u=f.state.users[0],child=f.state.users[1];child.parentId=u.member_id;u.ledger.push({id:1,amount:'1.00',title:'保留历史'});const oldLedger=structuredClone(u.ledger);
 assert.equal(f.admin('/members/'+u.member_id,{},'DELETE').code,400);
 assert.equal(f.admin('/members/'+u.member_id,{confirmMemberId:u.member_id},'DELETE').code,200);
 assert.equal(f.h5('/member/getMemberDetails').code,-500);
 assert.equal(f.h5('/member/accountLogin',{phone:u.phone,password:'012345'}).code,0);
 assert(!f.admin('/members').data.rows.some(r=>r.memberId===u.member_id));
 assert.deepEqual(u.ledger,oldLedger);assert.equal(child.parentId,u.member_id);assert(f.admin('/ledger').data.rows.some(r=>r.memberId===u.member_id));
 assert.equal(f.admin('/members/'+u.member_id,{status:'0'},'PUT').code,400);
 assert.equal(f.admin('/members/'+u.member_id,{action:'resume'},'PUT').code,400);
 const snapshot=JSON.stringify(f.state);assert.equal(f.admin('/members/'+u.member_id,{confirmMemberId:u.member_id},'DELETE').code,200);assert.equal(JSON.stringify(f.state),snapshot);
});
test('deletion refuses unpaid trades, inventory and in-flight withdrawals',()=>{
 for(const kind of ['trade','stock','withdrawal']){const f=setup(),u=f.state.users[0];if(kind==='trade')f.buy(0,f.list(1,100));if(kind==='stock')f.list(0,100);if(kind==='withdrawal')u.withdrawals.push({id:90,status:2});const before=JSON.stringify(f.state);assert.equal(f.admin('/members/'+u.member_id,{confirmMemberId:u.member_id},'DELETE').code,400);assert.equal(JSON.stringify(f.state),before)}
});
test('six digit registration/reset preserves leading zero, enforces confirmation and retains old login hashes',()=>{
 const f=setup(),u=f.state.users[0];u.passwordHash=passwordHash('existing-long-password');assert.equal(f.h5('/member/accountLogin',{phone:u.phone,password:'existing-long-password'}).code,1);
 for(const password of ['12345','1234567','abcdef',123456])assert.equal(f.admin('/members/'+u.member_id,{action:'resetPassword',password},'PUT').code,400);
 assert.equal(f.h5('/member/editPwd',{old_password:'existing-long-password',password:'000123',real_pwd:'000123'}).code,1);
 assert.equal(f.h5('/member/getMemberDetails').code,-500);assert.equal(f.h5('/member/accountLogin',{phone:u.phone,password:'000123'}).code,1);
 assert.equal(f.h5('/member/registerAnAccount',{phone:'19910000009',password:'000321',rest_password:'000321'}).code,1);
 assert.equal(f.h5('/member/registerAnAccount',{phone:'19910000008',password:'abcdef',rest_password:'abcdef'}).code,0);
});
test('price ranges filter platform and consigned goods before pagination with no duplicated boundaries',()=>{
 const f=setup();for(const price of [999,1000,1999,2000,2999,3000,5000,5001])f.admin('/products',{goods_name:'金额'+price,price,stock:2},'POST');f.list(0,2500);
 for(const [range,expected] of [['1000-2000',2],['2000-3000',3],['3000-5000',2]]){const p=f.admin('/products',{priceRange:range,pageSize:1}).data;assert.equal(p.total,expected);assert.equal(p.rows.length,1)}
 assert.equal(f.admin('/products',{priceRange:'2000-3000',source:'consignment'}).data.total,1);
 assert.equal(f.admin('/products',{priceRange:'bad'}).code,400);
});
test('over 5000 splits exactly into two owned sellable lots, preserving original costs and idempotency even above 10000',()=>{
 for(const price of [5000,5001,7001,10001,25000]){const f=setup(),u=f.state.users[0],w=f.list(0,price);w.pay_price='4876.55';w.purchase_request='original-grab';w.fuel_paid='99.00';
 const out=splitConsignment(f.store,u,w);assert.equal(out.length,price>5000?2:0);if(!out.length)continue;
 assert.equal(out.reduce((n,x)=>n+Number(x.sale_price),0),price);assert.equal(out.reduce((n,x)=>n+Math.round(Number(x.pay_price)*100),0),487655);assert(out.every(x=>x.member_id===u.member_id&&!x.purchase_request&&!x.fuel_paid));
 assert.equal(w.pay_status,'已拆分');assert.equal(f.admin('/products',{source:'consignment'}).data.total,2);
 const frozen=JSON.stringify(f.state);f.maintain();f.maintain();assert.equal(JSON.stringify(f.state),frozen);
 }
});
test('split children can be independently bought, cancelled with fuel refund and settled without changing original seller',()=>{
 const f=setup(),source=f.list(0,7001),children=splitConsignment(f.store,f.state.users[0],source);const buyer=f.state.users[1],fuel=buyer.e_card_number;
 const cancelled=f.buy(1,children[0]);assert.equal(f.h5('/order/cancel_grab',{order_id:cancelled},1).code,1);assert.equal(buyer.e_card_number,fuel);assert.equal(children[0].pay_status,'寄卖中');
 const id=f.h5('/order/toAddOrder',{order_id:children[0].order_id,request_id:'fresh-child-buy'},1);assert.equal(id.code,1);f.buy(2,children[1]);
 at('09:37:00');assert.equal(f.maintain().data.generated,1);const report=f.admin('/ledger',{view:'statement',date:day}).data;assert.equal(report.rows.find(x=>x.memberId===f.state.users[0].member_id).receivable,7001);
 assert.equal(f.collect().code,200);assert.equal(f.payout().result.code,200);assert(f.state.offlineTrades.filter(t=>t.status!=='cancelled').every(t=>t.sellerId===f.state.users[0].member_id&&t.status==='settled'));
});
test('report includes unsettled sales immediately, updates cancellation, then automatically freezes and generates once',()=>{
 const f=setup();f.buy(1,f.list(0,1000));at('09:34:30');const id=f.buy(0,f.list(1,600));at('09:36:00');f.maintain();
 let report=f.admin('/ledger',{view:'statement',date:day}).data;assert.equal(report.phase,'cancelling');let row=report.rows.find(x=>x.memberId===f.state.users[0].member_id);assert.equal(row.receivable,388);assert.equal(row.fuel,12);assert.equal(row.actual,388);
 assert.equal(f.h5('/order/cancel_grab',{order_id:id}).code,1);report=f.admin('/ledger',{view:'statement',date:day}).data;row=report.rows.find(x=>x.memberId===f.state.users[0].member_id);assert.equal(row.receivable,1000);assert.equal(row.fuel,0);
 at('09:41:00');const first=f.maintain();assert.equal(first.code,200);assert.equal(f.state.offlineTransfers.length,2);const frozen=JSON.stringify(f.state);f.maintain();assert.equal(JSON.stringify(f.state),frozen);
});
test('no QR or member evidence is required: collections and payouts remain separate, retry safe and fully settle exactly once',()=>{
 const f=setup();f.buy(1,f.list(0,1000));f.buy(0,f.list(1,600));at('09:37:00');f.maintain();
 const before=f.admin('/settlements/platform-payout-all',{date:day}).data;assert.equal(before.count,0);assert.equal(before.blocked.collection,1);
 const h=f.h5('/settlement/session',{date:day}).data;assert(h.manualOffline);assert(h.tasks.every(t=>t.manualOffline));
 const stale=f.admin('/settlements/confirm-all',{date:day}).data;assert.equal(stale.transferCount,1);assert.equal(f.collect().data.confirmed,1);assert(f.state.offlineTransfers.find(t=>t.payerId===0).status==='pending');
 assert.equal(f.admin('/settlements/confirm-all',{date:day,revision:stale.revision,remark:'核对线下收款'},'PUT').data.confirmed,1);
 const {p,body,result}=f.payout();assert.equal(p.rows[0].amount,'400.00');assert.equal(p.rows[0].memberRemark,'姓名0');assert.equal(result.code,200,result.msg);assert.equal(result.data.confirmed,1);
 const snapshot=JSON.stringify(f.state);assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,200);assert.equal(JSON.stringify(f.state),snapshot);assert.equal(f.state.users[0].score,'10.00');assert.equal(f.state.users[1].score,'6.00');
 const report=f.admin('/ledger',{view:'statement',date:day}).data;assert.equal(report.totals.outstandingPayable,0);assert.equal(report.totals.outstandingReceivable,0);
});
test('missing QR single payout accepts no evidence, review needs administrator explanation and does not bypass collections',()=>{
 const f=setup();f.buy(1,f.list(0,1000));at('09:37:00');f.maintain();const t=f.state.offlineTransfers.find(t=>t.payerId===0);
 const body={action:'platform-payout',request_id:'single-offline-payout',remark:'线下已支付',paymentKey:'{}'};
 assert.equal(f.admin('/settlements/'+t.id,body,'PUT').code,400);f.collect();assert.equal(f.admin('/settlements/'+t.id,body,'PUT').code,200);assert.equal(f.admin('/settlements/'+t.id,{action:'approve'},'PUT').code,400);assert.equal(f.admin('/settlements/'+t.id,{action:'approve',remark:'已核对到账'},'PUT').code,200);
});
