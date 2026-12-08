import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {clock,windowOf,scheduleDefaults} from '../server/schedule.mjs';
const real=clock.now;after(()=>{clock.now=real});const day='2026-10-12';const at=t=>clock.now=()=>Date.parse(day+'T'+t+':00+08:00');
function setup(version=3){
 at('09:31');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(r,p={},m='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'qa'},m);
 for(let i=0;i<3;i++)assert.equal(admin('/members',{phone:'1990000010'+i,nickName:'净额'+i,password:'135790',payPassword:'246810'},'POST').code,200);
 for(const u of state.users){u.certification={status:'已通过'};u.e_card_number='500.00';u.payment={bank:'测试银行',bank_name:u.nickName,bank_card:'6222000000000000'}}
 state.content.store.pay={bank:'测试银行',bank_name:'平台',bank_card:'6222000000000001'};
 const tokens=state.users.map(u=>store.login(u));const h5=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 if(version!==3)state.offlineSessions={[day]:{day,sessionId:'default',mode:'perOrder',routingVersion:version,grabStart:'09:30',grabEnd:'09:35',status:'collecting',endAt:windowOf(scheduleDefaults,'grab').end}};
 const list=(i,price)=>{const id=store.id(),w={order_id:id,order_no:'W'+id,goods_id:77,goods_name:'净额茶品',image:'/tea.png',pay_price:price.toFixed(2),sale_price:price.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0,grab_day:'2026-10-09'};state.users[i].warehouse.push(w);return w};
 const buy=(i,w)=>{const r=h5('/order/toAddOrder',{order_id:w.order_id,request_id:'buy-order-'+w.order_id},i);assert.equal(r.code,1,r.msg);return r};
 const gen=()=>{at('09:37');assert.equal(admin('/settlements/generate',{date:day},'PUT').code,200)};
 const proof=t=>'data:image/png;base64,'+Buffer.from('proof-'+t).toString('base64');
 const collect=()=>{for(const t of state.offlineTransfers.filter(t=>t.payerId!==0&&t.status==='pending')){const i=state.users.findIndex(u=>u.member_id===t.payerId),image=proof(t.id);assert.equal(h5('/_upload',{image},i).code,1);assert.equal(h5('/settlement/voucher',{transferId:t.id,payment_voucher:image,request_id:'payment-'+t.id},i).code,1);assert.equal(admin('/settlements/'+t.id,{action:'approve',remark:'到账'},'PUT').code,200)}};
 const pay=()=>{const p=admin('/settlements/platform-payout-all',{date:day}).data;return admin('/settlements/platform-payout-all',{date:day,revision:p.revision,request_id:'all-payment-request',voucher:proof('batch'),bankReference:'batch-001',remark:'逐一确认到账',confirmed:true},'PUT')};
 const maintain=()=>sharedAdmin(store,'/tea/_settlement-maintenance',{}, {userId:0,userName:'system-settlement'},'PUT');
 return {state,store,admin,h5,list,buy,gen,collect,pay,maintain,proof};
}
test('personal net receiver buys and sells but owes no voucher; payer only pays difference and profit posts once',()=>{
 const f=setup();f.buy(1,f.list(0,206));f.buy(0,f.list(1,103));f.gen();
 const a=f.h5('/settlement/session',{date:day},0).data,b=f.h5('/settlement/session',{date:day},1).data;
 assert.equal(a.summary.netAmount,'103.00');assert.equal(a.personalNet,true);assert(a.tasks.every(t=>t.direction==='receive'&&t.payerId===0));assert.equal(b.tasks[0].amount,'103.00');assert.equal(f.state.offlineTransfers.length,2);
 assert.equal(f.h5('/settlement/voucher',{transferId:a.tasks[0].transferId},0).code,0);
 assert.equal(f.admin('/settlements/platform-payout-all',{date:day}).data.count,0);
 f.collect();const preview=f.admin('/settlements/platform-payout-all',{date:day}).data;assert.equal(preview.memberCount,1);assert.equal(preview.rows[0].netAmount,'103.00');assert.equal(preview.rows[0].grossBuy,'103.00');assert.equal(preview.rows[0].amount,'103.00');assert.equal(f.pay().code,200);assert(f.state.offlineTrades.every(t=>t.status==='settled'));assert.equal(f.state.users[0].score,'2.06');assert.equal(f.state.users[1].score,'1.03');
});
test('migration replans untouched frozen sessions and retains all started sessions exactly, including rejected evidence',()=>{
 for(const status of ['pending','review','paid','rejected']){const f=setup(2);f.buy(1,f.list(0,206));f.buy(0,f.list(1,103));f.gen();if(status!=='pending')f.state.offlineTransfers[0].status=status;
 const old=JSON.stringify(f.state.offlineTransfers);const r=f.maintain();assert.equal(r.code,200);
 if(status==='pending'){assert.equal(f.state.offlineTransfers.length,2);assert.equal(f.state.offlineSessions[day].routingVersion,3);assert.equal(f.state.settlementRoutingMigrations.length,1)}else{assert.equal(JSON.stringify(f.state.offlineTransfers),old);assert.equal(f.state.offlineSessions[day].routingVersion,2)}
 const next=JSON.stringify(f.state);f.maintain();assert.equal(JSON.stringify(f.state),next)}
});
test('legacy batch payout groups same member while keeping original unpaid gross obligations',()=>{
 const f=setup(2);f.buy(1,f.list(0,103));f.buy(1,f.list(0,206));f.gen();f.collect();f.maintain();const p=f.admin('/settlements/platform-payout-all',{date:day}).data;assert.equal(p.memberCount,1);assert.equal(p.count,2);assert.equal(p.rows[0].amount,'309.00');assert.equal(p.rows[0].transferIds.length,2);assert.equal(p.rows[0].personalNet,false);
});
test('automatic consignment waits for all session receipts and the configured time; repeated runs cannot reprice or charge twice',()=>{
 const f=setup();f.buy(1,f.list(0,206));f.buy(0,f.list(1,103));f.gen();f.collect();at('14:31');assert.equal(f.maintain().data.items,0);assert.equal(f.pay().code,200);at('14:29');assert.equal(f.maintain().data.items,0);at('14:30');assert.equal(f.maintain().data.items,2);
 const bought=f.state.users.flatMap(u=>u.warehouse).filter(w=>w.offlineTradeId);assert(bought.every(w=>w.listing_method==='automatic'&&w.pay_status==='寄卖中'));assert.deepEqual(bought.map(w=>w.sale_price).sort(),['106.00','212.00']);const snapshot=JSON.stringify(f.state);assert.equal(f.maintain().data.items,0);assert.equal(JSON.stringify(f.state),snapshot);
});
test('after closing time auto-consignment waits for next opening; zero net needs administrator confirmation',()=>{
 const f=setup();f.buy(1,f.list(0,103));f.buy(0,f.list(1,103));f.gen();assert.equal(f.state.offlineTransfers.length,0);at('14:31');assert.equal(f.maintain().data.items,0);assert.equal(f.admin('/settlements/confirm-zero',{batchId:f.state.offlineBatches[0].id,remark:'核实零净额'},'PUT').code,200);at('17:31');assert.equal(f.maintain().data.items,0);clock.now=()=>Date.parse('2026-10-13T14:30:00+08:00');assert.equal(f.maintain().data.items,2);
});
test('project, payment status, date and member filters combine before pagination and summary never embeds account images',()=>{
 const f=setup();f.state.content.store.pay.wx_image='data:image/png;base64,'+'A'.repeat(400000);f.buy(1,f.list(0,206));f.gen();
 const rows=f.admin('/settlements',{summary:1,project:'payout',status:'pending',businessDate:day,memberId:f.state.users[0].member_id}).data;assert.equal(rows.total,1);assert(rows.rows.every(r=>r.platformPayout&&!r.payment));assert(JSON.stringify(rows).length<10000);assert.equal(f.admin('/settlements',{project:'collection',status:'paid'}).data.total,0);f.collect();assert.equal(f.admin('/settlements',{project:'collection',status:'paid'}).data.total,1);assert.equal(f.admin('/settlements',{businessDate:'2026-10-11'}).data.total,0);
});
test('no public admin identity can invoke the internal maintenance route',()=>{const f=setup();assert.equal(f.admin('/_settlement-maintenance',{},'PUT').code,403);assert.equal(f.h5('/tea/_settlement-maintenance').code,0)});

test('admin session header omits embedded vouchers but keeps them accessible in individual payment details',()=>{
 const f=setup();f.buy(1,f.list(0,206));f.gen();f.collect();const t=f.state.offlineTransfers.find(t=>t.leg==='collection');t.voucher='data:image/png;base64,'+'A'.repeat(1000000);
 const header=f.admin('/settlements',{view:'session',date:day}).data;
 assert.equal(header.sessionId,'default');assert(JSON.stringify(header).length<20000);assert(header.tasks.find(x=>x.transferId===t.id).hasVoucher);
 assert.equal(f.admin('/settlements/'+t.id,{view:'details'}).data.payment_voucher,t.voucher);
});
