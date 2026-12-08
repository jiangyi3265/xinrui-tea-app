import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {defaults} from '../server/workflows.mjs';
import {clock} from '../server/schedule.mjs';
import {generateClosedSettlements} from '../server/settlement-maintenance.mjs';
const real=clock.now;after(()=>clock.now=real);
const day='2026-10-21',at=(time,date=day)=>clock.now=()=>Date.parse(date+'T'+time+':00+08:00');
function fixture(){
 at('09:31');const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]};
 const store=createMemoryStore(state,()=>{},'shared'),actor={userId:1,userName:'补开验收'};
 const admin=(route,p={},method='GET')=>sharedAdmin(store,'/tea'+route,p,actor,method);
 for(let i=0;i<2;i++)assert.equal(admin('/members',{phone:'1990000000'+i,nickName:'会员'+i,password:'135790',payPassword:'246810'},'POST').code,200);
 const users=state.users,tokens=users.map(u=>store.login(u));users.forEach(u=>{u.certification={status:'已通过'};u.e_card_number='1000.00'});
 state.content.business={...defaults,grabLimit:2};
 const product=admin('/products',{goods_name:'补开茶品',price:100,stock:20},'POST').data;
 const h=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 const buy=(session='default',p={},i=0)=>h('/order/toAddOrder',{goods_id:product.goods_id,session_id:session,request_id:'buy-'+crypto.randomUUID(),...p},i);
 const info=()=>admin('/content/grab-reopen').data;
 const draft=(p={})=>({date:day,start:'10:30',end:'10:35',quotaMode:'dailyRemaining',reason:'网络异常补抢',revision:info().revision,request_id:'reopen-'+crypto.randomUUID(),...p});
 const schedule=(p={})=>admin('/content/grab-reopen',draft(p),'PUT');
 return {state,store,users,admin,h,buy,product,info,draft,schedule};
}
test('reopening is explicit, today-only, future-only and cannot overlap the daily room',()=>{
 const f=fixture();assert.equal(f.schedule().code,400);at('10:00');
 for(const p of [{date:'2026-10-22'},{start:'09:59'},{start:'10:01'},{start:'25:00'},{end:'10:20'},{quotaMode:'all'},{reason:''}])assert.equal(f.schedule(p).code,400);
 assert.equal(f.state.offlineSessions,undefined);
 assert.equal(f.schedule().code,200);assert.equal(f.info().session.status,'scheduled');
 assert.equal(f.h('/goods/getLootList').data.list.length,1);assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab:reopen');
 assert.equal(f.state.content.business.grabStart,'09:30');
});
test('creation retries and concurrent editors cannot create duplicate schedules or overwrite newer settings',()=>{
 const f=fixture();at('10:00');const a=f.draft(),b=f.draft({end:'10:40'});
 assert.equal(f.admin('/content/grab-reopen',a,'PUT').code,200);
 assert.equal(f.admin('/content/grab-reopen',a,'PUT').code,200);
 assert.equal(f.admin('/content/grab-reopen',b,'PUT').code,400);
 assert.equal(f.admin('/content/grab-reopen',{...a,end:'10:50'},'PUT').code,400);
 assert.equal(Object.values(f.state.offlineSessions).filter(s=>s.kind==='emergencyReopen').length,1);
 assert.equal(f.schedule({end:'10:40'}).code,200);
});
test('30-minute browsing opens before purchase; early-access members cannot bypass supplemental start',()=>{
 const f=fixture();f.users[0].advanceMinutes=10;at('09:59');assert.equal(f.schedule().code,200);
 assert.equal(f.h('/index/close_consignment',{session_id:'reopen'}).data.value,20);
 at('10:00');assert.equal(f.h('/index/close_consignment',{session_id:'reopen'}).data.value,10);
 assert.equal(f.h('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab:reopen'}).data.time_info.start_end_time,'10:30');
 at('10:29');assert.equal(f.buy('reopen').code,0);at('10:30');assert.equal(f.buy('reopen').code,1);
 assert.equal(f.schedule({start:'11:00',end:'11:05'}).code,400);
 at('10:36');assert.equal(f.buy('reopen').code,0);
});
test('remaining daily quota counts original orders; cancellation restores quota and fuel exactly once',()=>{
 const f=fixture();assert.equal(f.buy().code,1);at('10:00');assert.equal(f.schedule().code,200);at('10:31');
 const first=f.buy('reopen');assert.equal(first.code,1);assert.equal(f.buy('reopen').code,0);
 for(let i=0;i<2;i++)assert.equal(f.h('/order/cancel_grab',{order_id:first.data.order_id}).code,1);
 assert.equal(f.users[0].e_card_number,'998.00');assert.equal(f.buy('reopen').code,1);assert.equal(f.users[0].e_card_number,'996.00');
});
test('independent quota uses member override, zero-limit blocks, successful retry never charges twice',()=>{
 const f=fixture();f.users[0].grabLimit=1;assert.equal(f.buy().code,1);at('10:00');assert.equal(f.schedule({quotaMode:'independent'}).code,200);at('10:31');
 const p={request_id:'fixed-reopen-123'};const first=f.buy('reopen',p);assert.equal(first.code,1);assert.equal(f.buy('reopen',p).data.order_id,first.data.order_id);
 assert.equal(f.buy('reopen').code,0);assert.equal(f.users[0].e_card_number,'996.00');
 f.users[1].grabLimit=0;assert.equal(f.buy('reopen',{},1).code,0);assert.equal(f.users[1].e_card_number,'1000.00');
});
test('paid original transfers stay immutable; supplemental settlement waits for cancellation and reports sum both',()=>{
 const f=fixture();assert.equal(f.buy().code,1);at('09:40');generateClosedSettlements(f.store);
 const preview=f.admin('/settlements/confirm-all',{date:day,session_id:'default'}).data;
 assert.equal(f.admin('/settlements/confirm-all',{date:day,session_id:'default',revision:preview.revision,remark:'线下已核对'},'PUT').code,200);
 const original=JSON.stringify([f.state.offlineBatches,f.state.offlineTransfers,f.state.offlineTrades]);
 at('10:00');assert.equal(f.schedule().code,200);at('10:34');assert.equal(f.buy('reopen').code,1);
 at('10:36');assert.equal(f.admin('/settlements/generate',{date:day,session_id:'reopen'},'PUT').code,400);
 assert.equal(f.admin('/ledger',{view:'statement',date:day}).data.rows[0].outstandingPayable,100);
 at('10:40');assert.equal(generateClosedSettlements(f.store),1);
 assert.equal(JSON.stringify([f.state.offlineBatches.filter(x=>x.sessionId==='default'),f.state.offlineTransfers.filter(x=>x.sessionId==='default'),f.state.offlineTrades.filter(x=>x.sessionId==='default')]),original);
 const report=f.admin('/ledger',{view:'statement',date:day}).data;assert.equal(report.rows[0].buy,200);assert.equal(report.rows[0].fuel,4);assert.equal(report.rows[0].outstandingPayable,100);
 assert.equal(f.h('/settlement/session',{date:day,session_id:'reopen'}).data.summary.payable,'100.00');
 assert.equal(f.h('/settlement/session',{date:day,session_id:'default'}).data.summary.paid,'100.00');
});
test('cancelled schedules disappear and do not break periodic settlement; reschedule only before activation',()=>{
 const f=fixture();at('10:00');assert.equal(f.schedule().code,200);
 assert.equal(f.admin('/content/grab-reopen',f.draft({action:'cancel'}),'PUT').code,200);
 at('11:00');assert.equal(generateClosedSettlements(f.store),0);assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy('reopen').code,0);
 assert.equal(f.schedule({start:'11:10',end:'11:15'}).code,200);at('11:10');assert.equal(f.admin('/content/grab-reopen',f.draft({action:'cancel'}),'PUT').code,400);
});
test('a saved empty original room cannot be reopened by changing general hours, tomorrow returns to normal',()=>{
 const f=fixture();at('10:00');assert.equal(f.schedule().code,200);f.state.content.business.grabStart='10:30';f.state.content.business.grabEnd='10:40';
 at('10:31');assert.equal(f.buy('default').code,0);assert.equal(f.buy('reopen').code,1);
 at('10:31','2026-10-22');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy('reopen').code,0);assert.equal(f.buy().code,1);
});
test('an explicit weekend exception expires at Beijing midnight and normal weekend rules remain unchanged',()=>{
 const f=fixture();at('10:00','2026-10-24');assert.equal(f.schedule({date:'2026-10-24'}).code,200);at('10:31','2026-10-24');assert.equal(f.buy('reopen').code,1);
 at('09:31','2026-10-25');assert.equal(f.buy().code,0);assert.equal(f.state.content.business.grabSaturday,false);
});
test('anonymous actors and wrong methods cannot create a reopening',()=>{
 const f=fixture();at('10:00');const p=f.draft();
 assert.equal(sharedAdmin(f.store,'/tea/content/grab-reopen',p,null,'PUT').code,403);
 assert.equal(f.admin('/content/grab-reopen',p,'POST').code,400);assert.equal(f.state.offlineSessions,undefined);
});

function planner(f,date='2026-10-22') {
 const info=()=>f.admin('/content/grab-plan',{date}).data;
 const draft=(p={})=>({date,start:'10:30',end:'10:35',quotaMode:'dailyRemaining',reason:'提前安排临时抢购',revision:info().revision,request_id:'planned-'+crypto.randomUUID(),...p});
 return {info,draft,save:(p={})=>f.admin('/content/grab-plan',draft(p),'PUT')};
}
test('a future dated plan has no effect today and does not hide the normal morning room on its date',()=>{
 const f=fixture(),p=planner(f);assert.equal(p.save().code,200);assert.equal(f.state.offlineSessions['2026-10-22'],undefined);
 assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy().code,1);
 at('09:31','2026-10-22');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy().code,1);
 at('10:31','2026-10-22');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab:reopen');assert.equal(f.buy('reopen').code,1);assert.equal(f.buy('reopen').code,0);
 at('09:31','2026-10-23');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy().code,1);
});
test('planning during the original room is permitted but cannot change original trade snapshots',()=>{
 const f=fixture();assert.equal(f.buy().code,1);const snapshot=JSON.stringify(f.state.offlineSessions[day]);
 assert.equal(planner(f,day).save().code,200);assert.equal(JSON.stringify(f.state.offlineSessions[day]),snapshot);
 assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');at('09:40');generateClosedSettlements(f.store);assert.equal(f.state.offlineBatches.length,1);
 at('10:31');assert.equal(f.buy('reopen').code,1);
});
test('a planned morning slot runs before the normal room and quota remains daily across both',()=>{
 const f=fixture();assert.equal(planner(f).save({start:'08:10',end:'08:15'}).code,200);
 at('08:11','2026-10-22');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab:reopen');assert.equal(f.buy('reopen').code,1);
 at('09:31','2026-10-22');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab');assert.equal(f.buy().code,1);assert.equal(f.buy().code,0);
});
test('planning rejects daily and early-access overlaps, past dates, impossible dates and quota resets',()=>{
 const f=fixture(),p=planner(f);
 for(const times of [{start:'09:30',end:'09:40'},{start:'09:10',end:'09:20'},{start:'09:35',end:'09:50'}])assert.equal(p.save(times).code,400);
 assert.equal(p.save({start:'09:10',end:'09:19'}).code,200);
 for(const date of ['2026-02-30','2026-10-20','2028-01-01'])assert.equal(planner(f,date).save().code,400);
 assert.equal(p.save({quotaMode:'independent'}).code,400);
});
test('changing the daily recurring schedule cannot collide with a planned exception',()=>{
 const f=fixture(),p=planner(f);assert.equal(p.save().code,200);
 const configure=update=>f.admin('/content/business',{revision:f.admin('/content').data.rows.find(x=>x.id==='business').revision,value:{...f.state.content.business,...update}},'PUT');
 assert.equal(configure({grabStart:'10:35',grabEnd:'10:40'}).code,400);
 assert.equal(configure({grabStart:'11:00',grabEnd:'11:05'}).code,200);
 assert.equal(p.info().normalStart,'11:00');assert.equal(f.state.offlineSessions['2026-10-22'],undefined);
});
test('weekend plans can use closed normal hours but later enabling the weekend cannot create overlap',()=>{
 const f=fixture(),p=planner(f,'2026-10-24');assert.equal(p.save({start:'09:30',end:'09:35'}).code,200);
 const response=f.admin('/content/business',{revision:f.admin('/content').data.rows.find(x=>x.id==='business').revision,value:{...f.state.content.business,grabSaturday:true}},'PUT');assert.equal(response.code,400);
 at('09:31','2026-10-24');assert.equal(f.h('/goods/getLootList').data.list[0].name,'grab:reopen');assert.equal(f.buy('reopen').code,1);
});
test('plans are listed by date, revisions isolate dates, cancellation keeps periodic settlement healthy',()=>{
 const f=fixture(),p=planner(f),q=planner(f,'2026-10-23');const draft=p.draft();assert.equal(q.save().code,200);
 assert.equal(f.admin('/content/grab-plan',draft,'PUT').code,200);assert.equal(f.admin('/content/grab-plan',draft,'PUT').code,200);
 assert.deepEqual(p.info().plans.map(x=>x.day),['2026-10-22','2026-10-23']);assert.equal(p.save({action:'cancel'}).code,200);
 at('11:00','2026-10-22');assert.equal(generateClosedSettlements(f.store),0);assert.equal(f.buy('reopen').code,0);
});
test('started future plan is immutable and expired plans generate only their own batches',()=>{
 const f=fixture(),p=planner(f);assert.equal(p.save().code,200);at('10:31','2026-10-22');assert.equal(f.buy('reopen').code,1);
 assert.equal(p.save({start:'11:00',end:'11:05'}).code,400);assert.equal(p.save({action:'cancel'}).code,400);
 at('10:41','2026-10-22');assert.equal(generateClosedSettlements(f.store),1);assert.equal(f.state.offlineBatches[0].day,'2026-10-22');assert.equal(f.state.offlineBatches[0].sessionId,'reopen');
 assert.equal(f.admin('/settlements',{view:'session',date:'2026-10-22',session_id:'reopen'}).data.phase,'frozen');
});
test('advance planning follows the current daily member limit rather than a stale global quota',()=>{
 const f=fixture(),p=planner(f);assert.equal(p.save().code,200);f.state.content.business.grabLimit=3;
 at('09:31','2026-10-22');assert.equal(f.buy().code,1);at('10:31','2026-10-22');
 assert.equal(f.buy('reopen').code,1);assert.equal(f.buy('reopen').code,1);assert.equal(f.buy('reopen').code,0);
});
test('future plans capture monetary rules at their first trade and preserve them for later orders',()=>{
 const f=fixture(),p=planner(f);assert.equal(p.save().code,200);f.state.content.business.fuelRate=3;f.state.content.business.settlementMode='teamNet';
 at('10:31','2026-10-22');assert.equal(f.buy('reopen').code,1);assert.equal(f.users[0].e_card_number,'997.00');
 assert.equal(f.state.offlineTrades[0].mode,'teamNet');assert.equal(f.state.offlineSessions['2026-10-22@reopen'].rulesLocked,true);
 f.state.content.business.fuelRate=4;f.state.content.business.settlementMode='perOrder';assert.equal(f.buy('reopen').code,1);assert.equal(f.users[0].e_card_number,'994.00');assert.equal(f.state.offlineTrades[1].mode,'teamNet');
});
