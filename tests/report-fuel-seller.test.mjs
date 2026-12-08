import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {clock,fuelFee} from '../server/schedule.mjs';
const original=clock.now;after(()=>clock.now=original);
const day='2026-10-19',at=t=>clock.now=()=>Date.parse(day+'T'+t+'+08:00');
function setup(){
 at('09:31:00');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(r,p={},method='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'qa'},method);
 for(let i=0;i<3;i++)assert.equal(admin('/members',{phone:'1997100000'+i,nickName:'对账验收'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 admin('/members');
 const users=state.users;for(const u of users){u.certification={status:'已通过'};u.e_card_number='1000.00'}
 const tokens=users.map(u=>store.login(u)),h5=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 const lot=(owner,price)=>{const id=store.id(),w={order_id:id,order_no:'W'+id,member_id:users[owner].member_id,goods_id:77,goods_name:'报表寄售'+price,image:'/tea.png',pay_price:price.toFixed(2),sale_price:price.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0,grab_day:'2026-10-16'};users[owner].warehouse.push(w);return w};
 const buy=(i,w)=>{const r=h5('/order/toAddOrder',{order_id:w.order_id,request_id:'report-buy-'+w.order_id},i);assert.equal(r.code,1,r.msg);return r.data.order_id};
 const report=()=>admin('/ledger',{view:'statement',date:day}).data;
 const freeze=()=>{at('09:37:00');assert.equal(admin('/settlements/generate',{date:day},'PUT').code,200)};
 return{state,store,users,admin,h5,lot,buy,report,freeze};
}

test('report nets include fuel on either side, while both pending and frozen cash tasks keep the goods difference',()=>{
 const f=setup();f.buy(1,f.lot(0,1000));f.buy(0,f.lot(1,600));
 const assertReport=()=>{const report=f.report(),a=report.rows.find(x=>x.memberId===f.users[0].member_id),b=report.rows.find(x=>x.memberId===f.users[1].member_id);
 assert.deepEqual([a.diff,a.fuel,a.actual,a.receivable,a.payable,a.outstandingReceivable],[400,12,388,388,0,400]);
 assert.deepEqual([b.diff,b.fuel,b.actual,b.receivable,b.payable,b.outstandingPayable],[-400,20,-420,0,420,400]);
 assert.equal(report.totals.fuel,32);assert.equal(report.totals.actual,-32);assert.equal(report.totals.receivable,388);assert.equal(report.totals.payable,420);};
 assertReport();f.freeze();const snapshot=JSON.stringify(f.state);assertReport();assert.equal(JSON.stringify(f.state),snapshot);assert.deepEqual(f.state.offlineTransfers.map(t=>t.amount),['400.00','400.00']);
 const p=f.admin('/settlements/confirm-all',{date:day}).data;assert.equal(f.admin('/settlements/confirm-all',{date:day,revision:p.revision,remark:'隔离收款核对'},'PUT').code,200);
 const payout=f.admin('/settlements/platform-payout-all',{date:day}).data;assert.equal(payout.rows[0].amount,'400.00');
 assert.equal(f.admin('/settlements/platform-payout-all',{date:day,revision:payout.revision,request_id:'report-payout-confirm',remark:'隔离平台打款核对',confirmed:true},'PUT').code,200);
 const closed=f.report();assert.equal(closed.totals.outstandingReceivable,0);assert.equal(closed.totals.outstandingPayable,0);assert.equal(closed.totals.receivable,388);assert.equal(closed.totals.payable,420);
});

test('zero difference and a positive difference smaller than fuel show a positive payable instead of a negative receivable',()=>{
 for(const sell of [1000,1010]){const f=setup();f.buy(1,f.lot(0,sell));f.buy(0,f.lot(1,1000));const a=f.report().rows.find(x=>x.memberId===f.users[0].member_id);assert.equal(a.receivable,0);assert.equal(a.payable,1020-sell);assert.equal(a.actual,sell-1020)}
});

test('fuel rounds each order half up to cents for quotes, balance checks, charges and exact retry-safe refunds',()=>{
 for(const [price,rate,fee] of [[123.24,2,2.46],[123.25,2,2.47],[100.5,1,1.01],[1060.9,2,21.22],[0.01,0,0],[100.01,0.5,0.5]])assert.equal(fuelFee(price,{fuelRate:rate}),fee);
 const f=setup(),u=f.users[0],p=f.admin('/products',{goods_name:'四舍五入茶',price:123.25,stock:2},'POST').data;
 const params={goods_id:p.goods_id,request_id:'rounding-platform-001'},quote=f.h5('/order/getServiceCharge',{type:1,goods_id:p.goods_id}).data;assert.equal(quote.e_price,'2.47');
 u.e_card_number='2.46';const snapshot=JSON.stringify(f.state);assert.equal(f.h5('/order/toAddOrder',params).code,0);assert.equal(JSON.stringify(f.state),snapshot);
 u.e_card_number='2.47';const bought=f.h5('/order/toAddOrder',params);assert.equal(bought.code,1,bought.msg);assert.equal(u.e_card_number,'0.00');assert.equal(u.warehouse[0].fuel_paid,'2.47');assert.equal(f.h5('/order/toAddOrder',params).code,1);assert.equal(u.e_card_number,'0.00');
 assert.equal(f.report().rows[0].fuel,2.47);assert.equal(f.h5('/order/cancel_grab',{order_id:bought.data.order_id}).code,1);assert.equal(u.e_card_number,'2.47');assert.equal(f.h5('/order/cancel_grab',{order_id:bought.data.order_id}).code,1);assert.equal(u.e_card_number,'2.47');assert.equal(f.report().count,0);
});

test('historical charged fuel stays unchanged and cancellation refunds the original amount after rounding rules change',()=>{
 const f=setup(),u=f.users[0],w=f.lot(0,1060.9);Object.assign(w,{grab_day:day,pay_status:'结算完毕',is_consignment:0,fuel_paid:'21.21'});
 const snapshot=JSON.stringify(f.state);assert.equal(f.report().rows[0].fuel,21.21);assert.equal(f.report().rows[0].payable,1082.11);assert.equal(JSON.stringify(f.state),snapshot);
 const p=f.admin('/products',{goods_name:'历史退款',price:1060.9,stock:1},'POST').data;const r=f.h5('/order/toAddOrder',{goods_id:p.goods_id,request_id:'historical-rounded-charge'});assert.equal(r.code,1);const bought=u.warehouse.find(x=>x.order_id===r.data.order_id);bought.fuel_paid='21.21';u.e_card_number='978.79';assert.equal(f.h5('/order/cancel_grab',{order_id:bought.order_id}).code,1);assert.equal(u.e_card_number,'1000.00');
});

test('splitting inventory does not duplicate fuel in the report',()=>{
 const f=setup(),u=f.users[0],w=f.lot(0,1000);Object.assign(w,{grab_day:day,pay_status:'结算完毕',is_consignment:0,goods_num:3,fuel_paid:'20.00'});const before=f.report().totals;
 assert.equal(f.h5('/order/toSplitOrder',{order_id:w.order_id,quantity:1}).code,1);assert.deepEqual(f.report().totals,before);
 const child=u.warehouse.find(x=>x.parent_order_id===w.order_id&&x.goods_num===2);assert.equal(f.h5('/order/toSplitOrder',{order_id:child.order_id,quantity:1}).code,1);assert.deepEqual(f.report().totals,before);
});

test('seller warehouse hides completed sales while admin, distribution and financial history retain the records',()=>{
 const f=setup(),sold=f.lot(0,1000),listed=f.lot(0,600);f.buy(1,sold);assert.deepEqual(f.h5('/warehouse/list',{side:'seller'}).data.map(x=>x.order_id),[listed.order_id]);
 f.freeze();let p=f.admin('/settlements/confirm-all',{date:day}).data;f.admin('/settlements/confirm-all',{date:day,revision:p.revision,remark:'隔离确认'},'PUT');p=f.admin('/settlements/platform-payout-all',{date:day}).data;f.admin('/settlements/platform-payout-all',{date:day,revision:p.revision,request_id:'warehouse-hide-sold',remark:'隔离确认打款',confirmed:true},'PUT');
 assert.equal(sold.pay_status,'已售出');assert.deepEqual(f.h5('/warehouse/list',{side:'seller'}).data.map(x=>x.order_id),[listed.order_id]);
 assert(!f.h5('/warehouse/list',{side:'buyer'}).data.some(x=>x.order_id===sold.order_id));assert(f.h5('/warehouse/list').data.some(x=>x.order_id===sold.order_id));
 assert(f.admin('/warehouse').data.rows.some(x=>x.order_id===sold.order_id));assert(f.h5('/team/distribution').data.orders.seller.some(x=>x.orderId===sold.order_id));assert.equal(f.report().totals.sell,1000);
});
