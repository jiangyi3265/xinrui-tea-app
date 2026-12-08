import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {clock,lootTime,scheduleDefaults} from '../server/schedule.mjs';
import {splitConsignment} from '../server/consignments.mjs';
const old=clock.now;after(()=>clock.now=old);
const day='2026-10-19',at=(time,date=day)=>clock.now=()=>Date.parse(date+'T'+time+'+08:00');
function setup(){
 at('09:31:00');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(route,p={},method='GET')=>sharedAdmin(store,'/tea'+route,p,{userId:1,userName:'qa'},method);
 for(let i=0;i<3;i++)assert.equal(admin('/members',{phone:'1996000000'+i,nickName:'预览利润验收'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 const u=state.users;u.forEach(x=>{x.e_card_number='10000.00';x.certification={status:'已通过'}});const tokens=u.map(x=>store.login(x));
 const h=(route,p={},i=1)=>sharedH5(store,route,p,tokens[i],'POST');
 const lot=(cost,sale)=>{const id=store.id(),w={order_id:id,order_no:'W'+id,member_id:u[0].member_id,goods_id:77,goods_name:'成本利润验收',image:'/tea.png',pay_price:cost.toFixed(2),sale_price:sale.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0,grab_day:'2026-10-16'};u[0].warehouse.push(w);return w};
 const buy=w=>h('/order/toAddOrder',{order_id:w.order_id,request_id:'cost-profit-'+w.order_id});
 const settle=()=>{at('09:37:00');assert.equal(sharedAdmin(store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system'},'PUT').code,200);let p=admin('/settlements/confirm-all',{date:day}).data;assert.equal(admin('/settlements/confirm-all',{date:day,revision:p.revision,remark:'隔离收款确认'},'PUT').code,200);p=admin('/settlements/platform-payout-all',{date:day}).data;const body={date:day,revision:p.revision,request_id:'cost-profit-payout',remark:'隔离打款确认',confirmed:true};assert.equal(admin('/settlements/platform-payout-all',body,'PUT').code,200);return body};
 admin('/members');return{state,store,u,admin,h,lot,buy,settle};
}
test('preview opens exactly 30 minutes before the session, with a server countdown and no early reservations or fuel deductions',()=>{
 const f=setup(),source=f.lot(1000,1030);const goods=f.admin('/products',{goods_name:'平台预览',price:100,stock:5},'POST').data;
 at('08:59:59');assert.equal(f.h('/index/close_consignment').data.value,20);let time=f.h('/goods/getLootList').data.list[0].time_list.time;assert.equal(time.can_enter,false);assert.equal(time.preview_minutes,30);
 at('09:00:00');assert.equal(f.h('/index/close_consignment').data.value,10);time=f.h('/goods/getLootList').data.list[0].time_list.time;assert.equal(time.can_enter,true);assert.equal(time.time,1800);assert.equal(time.start_buy_time-time.preview_start_time,1800);
 const list=f.h('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab'}).data;assert.equal(list.list.total,2);assert.deepEqual(list.time_info,time);
 for(const t of ['09:00:00','09:29:59']){at(t);for(const [route,p] of [['/order/toAddOrder',{goods_id:goods.goods_id}],['/market/buy',{order_id:source.order_id}]]){const before=JSON.stringify(f.state);const r=f.h(route,{...p,advanceMinutes:30,start_buy_time:0,request_id:'forged-preview-001'});assert.equal(r.code,0);assert.match(r.msg,/未到抢购时间/);assert.equal(JSON.stringify(f.state),before)}}
 at('09:30:00');assert.equal(f.buy(source).code,1);assert.equal(f.u[1].e_card_number,'9979.40');
 at('09:35:01');assert.equal(f.h('/index/close_consignment').data.value,20);assert.equal(f.h('/goods/getLootList').data.list[0].time_list.time.can_enter,false);
});
test('preview respects weekend switches and Beijing midnight; member advance permission stays distinct',()=>{
 const f=setup();f.lot(100,103);f.u[1].advanceMinutes=10;
 at('08:50:00');assert.equal(f.h('/index/close_consignment').data.value,20);
 at('09:00:00');const time=f.h('/goods/getLootList').data.list[0].time_list.time;assert.equal(time.time,1200);assert.equal(time.start_buy_time-time.preview_start_time,1200);
 at('09:20:00');assert.equal(f.buy(f.u[0].warehouse[0]).code,1);
 at('09:00:00','2026-10-17');assert.equal(f.h('/index/close_consignment').data.value,20);assert.equal(f.h('/goods/getLootList').data.list[0].time_list.time.is_grab_day,false);
 f.state.content.business.grabSaturday=true;assert.equal(f.h('/index/close_consignment').data.value,10);
 const midnight=Date.parse('2026-10-19T00:00:00+08:00'),t=lootTime({...scheduleDefaults,grabStart:'00:05',grabEnd:'00:10'},false,midnight);
 assert.equal(t.preview_start_time,midnight/1000);assert.equal(t.can_enter,true);assert.equal(t.time,300);
});
test('default seller profit derives 3% minus 2% of prior cost, ignores old independent rates and posts only once',()=>{
 const f=setup();f.state.content.business.profitRate=9;const source=f.lot(1000,1030);assert.equal(f.buy(source).code,1);
 const trade=f.state.offlineTrades[0];assert.equal(trade.amount,'1030.00');assert.equal(trade.profit,'10.00');assert.equal(trade.profitRate,1);assert.equal(trade.profitBase,'1000.00');assert.equal(trade.profitBasis,'purchaseCost');assert.equal(f.u[0].score,'0.00');
 source.pay_price='9000.00';const body=f.settle();assert.equal(f.u[0].score,'10.00');assert.equal(f.u[0].profits[0].pay_price,'1000.00');assert.equal(f.u[0].profits[0].profitBase,'1000.00');
 const before=JSON.stringify(f.state);assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,200);assert.equal(JSON.stringify(f.state),before);
});

test('changing fuel to 1.5% derives 1.5% profit, snapshots new trades and preserves earlier trades through settlement',()=>{
 const f=setup(),first=f.lot(1000,1030);assert.equal(f.buy(first).code,1);
 assert.equal(f.admin('/content/business',{value:{fuelRate:1.5,profitRate:99}},'PUT').code,200);
 assert.equal(f.state.content.business.profitRate,1.5);
 const second=f.lot(1000,1030);assert.equal(f.buy(second).code,1);
 const [old,current]=f.state.offlineTrades;assert.equal(old.profit,'10.00');assert.equal(current.profit,'15.00');assert.equal(current.profitRate,1.5);assert.equal(current.fuelRate,1.5);assert.equal(current.consignUpliftRate,3);
 assert.equal(f.u[1].warehouse.find(w=>w.order_id===current.orderId).fuel_paid,'15.45');
 assert.equal(f.admin('/content/business',{value:{fuelRate:1}},'PUT').code,200);
 const body=f.settle();assert.equal(f.u[0].score,'25.00');assert.equal(f.u[0].profits.find(p=>p.offlineTradeId===current.id).rate,1.5);
 assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,200);assert.equal(f.u[0].score,'25.00');
});

test('fuel and uplift must define a nonnegative profit; zero profit and decimal rates are supported',()=>{
 const f=setup();for(const value of [{fuelRate:3.01},{fuelRate:NaN},{fuelRate:-1},{fuelRate:'1.5'},{consignUpliftRate:null},{consignUpliftRate:101}]){
  const before=JSON.stringify(f.state);assert.equal(f.admin('/content/business',{value},'PUT').code,400);assert.equal(JSON.stringify(f.state),before);
 }
 assert.equal(f.admin('/content/business',{value:{fuelRate:.1,consignUpliftRate:.3}},'PUT').code,200);assert.equal(f.state.content.business.profitRate,.2);
 assert.equal(f.buy(f.lot(1030.99,1033)).code,1);assert.equal(f.state.offlineTrades[0].profit,'2.06');
 assert.equal(f.admin('/content/business',{value:{fuelRate:3,consignUpliftRate:3}},'PUT').code,200);assert.equal(f.buy(f.lot(1000,1030)).code,1);assert.equal(f.state.offlineTrades[1].profit,'0.00');
 f.settle();assert.equal(f.u[0].score,'2.06');assert.equal(f.u[0].profits.length,1);
});

test('derived profit uses split cost allocation and cancellation never posts profit',()=>{
 const f=setup();assert.equal(f.admin('/content/business',{value:{fuelRate:1.5}},'PUT').code,200);
 const parts=splitConsignment(f.store,f.u[0],f.lot(7000,7210));assert.equal(f.buy(parts[0]).code,1);assert.equal(f.state.offlineTrades[0].profit,'52.50');
 const fuelBefore=f.u[1].e_card_number,order_id=f.u[1].warehouse[0].order_id;
 assert.equal(f.h('/order/cancel_grab',{order_id}).code,1);assert.equal(f.u[1].e_card_number,'10000.00');assert.notEqual(fuelBefore,f.u[1].e_card_number);
 assert.equal(f.h('/order/cancel_grab',{order_id}).code,1);assert.equal(f.u[0].score,'0.00');assert.equal(f.u[1].e_card_number,'10000.00');
});

test('actual settlement postings appear once in the member monthly report',()=>{
 const f=setup(),realNow=Date.now;Date.now=()=>clock.now();
 try {
  assert.equal(f.admin('/content/business',{value:{fuelRate:1.5}},'PUT').code,200);
  const source=f.lot(1000,1030);assert.equal(f.buy(source).code,1);
  let r=f.admin('/ledger',{view:'monthly',month:'2026-10'}).data;assert.equal(r.totals.profit,0);assert.equal(r.totals.fuelCharged,15.45);
  f.settle();r=f.admin('/ledger',{view:'monthly',month:'2026-10'}).data;assert.equal(r.totals.profit,15);assert.equal(r.totals.fuelCharged,15.45);assert.equal(r.invalidRecords,0);
  assert.equal(r.rows.find(x=>x.memberId===f.u[0].member_id).consignmentProfit,15);
 } finally {Date.now=realNow}
});

test('planned rooms adopt current rates at first trade and lock both rates together',()=>{
 const f=setup(),date='2026-10-20';at('10:00:00');
 const preview=f.admin('/content/grab-plan',{date}).data;
 const planned=f.admin('/content/grab-plan',{date,start:'10:30',end:'10:35',quotaMode:'dailyRemaining',reason:'隔离费率核对',revision:preview.revision,request_id:'profit-plan-snapshot'},'PUT');assert.equal(planned.code,200,planned.msg);
 assert.equal(f.admin('/content/business',{value:{fuelRate:1.5}},'PUT').code,200);
 at('10:30:00',date);assert.equal(f.buy(f.lot(1000,1030)).code,1);assert.equal(f.state.offlineTrades[0].profitRate,1.5);
 assert.equal(f.admin('/content/business',{value:{fuelRate:1,consignUpliftRate:4}},'PUT').code,200);
 assert.equal(f.buy(f.lot(1000,1030)).code,1);assert.equal(f.state.offlineTrades[1].profitRate,1.5);assert.equal(f.state.offlineTrades[1].fuelRate,1.5);assert.equal(f.state.offlineTrades[1].consignUpliftRate,3);
});
test('split lots use allocated original cost instead of marked-up sale price; unsold pieces earn no profit',()=>{
 const f=setup(),parent=f.lot(7000,7210),parts=splitConsignment(f.store,f.u[0],parent);assert.equal(parts.length,2);assert(parts.every(p=>p.pay_price==='3500.00'&&p.sale_price==='3605.00'));
 assert.equal(f.buy(parts[0]).code,1);assert.equal(f.state.offlineTrades[0].profit,'35.00');f.settle();assert.equal(f.u[0].score,'35.00');assert.equal(parts[1].pay_status,'寄卖中');assert.equal(f.u[0].profits.length,1);
});
test('invalid original cost blocks the transaction atomically and cents are truncated under the existing money rule',()=>{
 const f=setup(),source=f.lot(1030.99,1062);for(const value of [undefined,'',-1,'invalid']){source.pay_price=value;const snapshot=JSON.stringify(f.state);assert.equal(f.buy(source).code,0);assert.equal(JSON.stringify(f.state),snapshot)}
 source.pay_price='1030.99';assert.equal(f.buy(source).code,1);assert.equal(f.state.offlineTrades[0].profit,'10.30');assert.equal(f.u[0].score,'0.00');assert.equal(f.h('/order/cancel_grab',{order_id:f.u[1].warehouse[0].order_id}).code,1);assert.equal(f.u[0].score,'0.00');
});
test('old posted profit and pre-existing trade snapshots are never silently recalculated',()=>{
 const f=setup();f.u[0].score='42.42';f.u[0].profits.push({id:90001,amount:'42.42',profit:'42.42',type:3,create_time:'2026-10-18T01:00:00Z'});const history=structuredClone(f.u[0].profits[0]);f.buy(f.lot(1000,1030));
 const trade=f.state.offlineTrades[0];delete trade.profitBasis;delete trade.profitBase;trade.profit='10.30';trade.profitRate=1;f.settle();assert.equal(f.u[0].score,'52.72');assert.deepEqual(f.u[0].profits[1],history);assert.equal(trade.profit,'10.30');
});
test('summary-only personal income preserves totals and Beijing date filtering while distribution keeps its details',()=>{
 const f=setup();f.u[1].profits=[{id:1,amount:'10.00',profit:'10.00',type:3,create_time:'2026-10-18T16:01:00Z',order_no:'PREVIOUS-UTC-DAY'}, {id:2,amount:'2.00',profit:'2.00',type:1,create_time:'2026-10-19 10:00:00'}, {id:3,amount:'99.00',profit:'99.00',type:3,create_time:'2026-10-18T15:59:59Z'}];
 const before=JSON.stringify(f.state),query={start_time:day+' 00:00:00',end_time:day+' 23:59:59'};
 const full=f.h('/member/getMyProfit',query).data,summary=f.h('/member/getMyProfit',{...query,summary:1}).data;assert.equal(full.list.length,2);assert.equal(summary.total_profit,'12.00');assert.equal(summary.total,2);assert.deepEqual(summary.list,[]);assert.equal(full.total_profit,summary.total_profit);
 assert.equal(f.h('/team/orderDetail').data.length,3);assert.equal(f.h('/member/getMyProfit',{...query,type:3,summary:1}).data.total_profit,'10.00');assert.equal(f.h('/member/getMyProfit',{start_time:'2030-01-01',summary:1}).data.total_profit,'0.00');assert.equal(JSON.stringify(f.state),before);
});
