import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {clock,scheduleDefaults,grabDayOpen,memberGrabPhase,phase,lootTime,scheduleValid} from '../server/schedule.mjs';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
const real=clock.now;after(()=>clock.now=real);
const at=day=>clock.now=()=>Date.parse(day+'T09:31:00+08:00');
test('weekend days are closed by default in Beijing time, including early-opening members; consignment remains available',()=>{
 for(const day of ['2026-10-10','2026-10-11']){
  at(day);assert.equal(grabDayOpen(scheduleDefaults),false);assert.equal(memberGrabPhase(scheduleDefaults,{advanceMinutes:10}),'closed');assert.equal(phase(scheduleDefaults,'grab'),'closed');
  assert.equal(lootTime(scheduleDefaults,false).status,20);assert.equal(lootTime(scheduleDefaults,false).is_grab_day,false);assert.equal(phase(scheduleDefaults,'consign'),'before');
 }
 at('2026-10-12');assert.equal(grabDayOpen(scheduleDefaults),true);assert.equal(memberGrabPhase(scheduleDefaults,{}),'open');
 clock.now=()=>Date.parse('2026-10-09T16:01:00Z');assert.equal(grabDayOpen(scheduleDefaults),false,'UTC Friday is already Beijing Saturday');
});
test('Saturday and Sunday switches are independent and accept boolean values only',()=>{
 at('2026-10-10');assert.equal(grabDayOpen({...scheduleDefaults,grabSaturday:true}),true);assert.equal(grabDayOpen({...scheduleDefaults,grabSunday:true}),false);
 at('2026-10-11');assert.equal(grabDayOpen({...scheduleDefaults,grabSunday:true}),true);assert.equal(grabDayOpen({...scheduleDefaults,grabSaturday:true}),false);
 assert.equal(scheduleValid({...scheduleDefaults,grabSaturday:'false'}),false);assert.equal(scheduleValid({...scheduleDefaults,grabSunday:1}),false);
});
test('closed weekend purchases leave stock and fuel unchanged, administrator settings persist and first sale locks that session',()=>{
 const state={users:[],sessions:{},catalog:[],auctions:[],auctionBids:[],adminNotices:[],nextId:100,content:{}};
 const store=createMemoryStore(state,()=>{},'shared'),actor={userId:1,userName:'周末验收'};
 const admin=(route,p={},method='PUT')=>sharedAdmin(store,'/tea'+route,p,actor,method);
 admin('/members',{phone:'19900000001',password:'135790',payPassword:'246810',nickName:'周末会员'},'POST');
 const user=state.users[0];user.certification={status:'已通过'};user.e_card_number='100.00';user.advanceMinutes=10;
 const token=store.login(user),h=(r,p={})=>sharedH5(store,r,p,token,'POST');
 const product=admin('/products',{goods_name:'周末测试茶',price:25,stock:4},'POST').data;
 at('2026-10-10');let before=JSON.stringify(state);assert.equal(h('/order/toAddOrder',{goods_id:product.goods_id}).code,0);assert.equal(JSON.stringify(state),before);
 assert.equal(admin('/content/business',{value:{grabSaturday:'true'}}).code,400);
 assert.equal(admin('/content/business',{value:{grabSaturday:true,grabSunday:false}}).code,200);
 assert.equal(h('/order/toAddOrder',{goods_id:product.goods_id}).code,1);
 admin('/content/business',{value:{grabSaturday:false}});assert.equal(h('/order/toAddOrder',{goods_id:product.goods_id}).code,1,'an already opened session retains its Saturday setting');
 at('2026-10-11');before=JSON.stringify(state);assert.equal(h('/order/toAddOrder',{goods_id:product.goods_id}).code,0);assert.equal(JSON.stringify(state),before);
});
