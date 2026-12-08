import test from 'node:test';
import assert from 'node:assert/strict';
import {monthlyMemberStats} from '../server/monthly-stats.mjs';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin} from '../server/shared-api.mjs';
const ledger = (field,amount,remark,create_time) => ({field,amount,remark,create_time});
const member = (id,ledgerRows,extra={}) => ({member_id:id,nickName:'会员'+id,memberRemark:'备注'+id,phone:'1990000000'+id,ledger:ledgerRows,...extra});
const store = users => ({state:{users}});

test('monthly statistics use actual postings, not current balances, pending profit or recharges',()=>{
 const s=store([member(1,[
  ledger('score','15.45','寄售利润','2026-10-31 23:59:59'),
  ledger('amount','3.11','订单收货分佣','2026-10-20 10:00:00'),
  ledger('score','999','充值审核通过','2026-10-20 10:00:00'),
  ledger('e_card_number','-30.15','抢购燃料费','2026-10-20 10:00:00'),
  ledger('e_card_number','10.05','取消抢购退回燃料费','2026-10-20 10:00:00'),
  ledger('e_card_number','1000','燃料费充值（后台）：充值','2026-10-20 10:00:00'),
  ledger('e_card_number','-200','燃料费核减（后台）：充错','2026-10-20 10:00:00'),
  ledger('e_card_number','-50','转赠给 19900000002','2026-10-20 10:00:00'),
  ledger('e_card_number','20','收到 19900000002 的转赠','2026-10-20 10:00:00')
 ],{score:'99999',profits:[{amount:999}],warehouse:[{fuel_paid:999}],pendingProfit:999})]);
 const before=JSON.stringify(s),r=monthlyMemberStats(s,{month:'2026-10'});assert.equal(r.code,200);
 assert.deepEqual(r.data.totals,{consignmentProfit:15.45,distributionProfit:3.11,profit:18.56,fuelCharged:30.15,fuelRefunded:10.05,fuelNet:20.1,fuelRecharged:1000,fuelDeducted:200,fuelOther:-30});
 assert.equal(r.data.invalidRecords,0);assert.equal(JSON.stringify(s),before);
});

test('Beijing month boundaries, ISO zones, cross-month refunds and leap days',()=>{
 const s=store([member(1,[
  ledger('score','7','寄售利润','2026-10-31T15:59:59.999Z'),
  ledger('score','9','寄售利润','2026-10-31T16:00:00Z'),
  ledger('score','3','寄售利润','2026-11-01T00:00:00+08:00'),
  ledger('e_card_number','-20.61','抢购燃料费','2026-10-31T23:59:59'),
  ledger('e_card_number','20.61','取消抢购退回燃料费','2026-11-01 00:00:01'),
  ledger('score','2','寄售利润','2028-02-29 20:00:00')
 ])]);
 assert.equal(monthlyMemberStats(s,{month:'2026-10'}).data.totals.profit,7);
 const november=monthlyMemberStats(s,{month:'2026-11'}).data.totals;
 assert.equal(november.profit,12);assert.equal(november.fuelNet,-20.61);assert.equal(november.fuelCharged,0);
 assert.equal(monthlyMemberStats(s,{month:'2028-02'}).data.totals.profit,2);
});

test('filters recompute totals, zero members remain visible and deleted members retain active history',()=>{
 const s=store([member(1,[ledger('score','.10','寄售利润','2026-10-01 00:00:00')]),member(2,[ledger('score','.20','寄售利润','2026-10-01 00:00:00')],{deletedAt:'2026-10-02'}),member(3,[]),member(4,[],{deletedAt:'2026-10-02'})]);
 const all=monthlyMemberStats(s,{month:'2026-10'}).data;assert.equal(all.count,3);assert.equal(all.totals.profit,.3);assert(all.rows.find(r=>r.memberId===2).deleted);
 for(const keyword of ['备注2','会员2','19900000002']){const r=monthlyMemberStats(s,{month:'2026-10',keyword}).data;assert.equal(r.count,1);assert.equal(r.totals.profit,.2)}
 assert.equal(monthlyMemberStats(s,{month:'2026-10',memberId:'1'}).data.totals.profit,.1);
 assert.equal(monthlyMemberStats(s,{month:'2026-10',keyword:'不存在'}).data.count,0);
});

test('malformed queries return a business error and malformed historical entries are flagged',()=>{
 const s=store([member(1,[ledger('score','NaN','寄售利润','2026-10-01 00:00:00'),ledger('score',null,'寄售利润','2026-10-01 00:00:00'),ledger('score','10','寄售利润','bad'),ledger('score','2.45','寄售利润','2026-10-01 00:00:00')])]);
 for(const month of ['',null,202610,'2026-13','2026-00','2026-1','2026-10-01'])assert.equal(monthlyMemberStats(s,{month}).code,400);
 const r=monthlyMemberStats(s,{month:'2026-10'}).data;assert.equal(r.invalidRecords,3);assert.equal(r.totals.profit,2.45);
});

test('monthly view is wired through the administrator ledger route',()=>{
 const s=createMemoryStore({users:[],catalog:[],sessions:{},nextId:1,content:{},auctions:[],auctionBids:[]},()=>{},'shared');
 const result=sharedAdmin(s,'/tea/ledger',{view:'monthly',month:'2026-10'},{userId:1,userName:'qa'},'GET');
 assert.equal(result.code,200);assert.equal(result.data.month,'2026-10');assert.deepEqual(result.data.rows,[]);
 assert.equal(sharedAdmin(s,'/tea/ledger',{view:'monthly',month:'invalid'},{userId:1,userName:'qa'},'GET').code,400);
});
