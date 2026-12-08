import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../server/store.mjs';
import { sharedAdmin, sharedH5 } from '../server/shared-api.mjs';
import { clock } from '../server/schedule.mjs';
const original=clock.now;after(()=>{clock.now=original});
function setup(){
  const state={users:[],sessions:{},nextId:100,catalog:[],auctions:[],auctionBids:[],adminNotices:[],content:{}};
  const store=createMemoryStore(state,()=>{},'shared');
  const admin=(route,p={},method='GET',actor={userId:1,userName:'qa'})=>sharedAdmin(store,'/tea'+route,p,actor,method);
  for(let i=0;i<2;i++)admin('/members',{phone:'1990000000'+i,nickName:'qa'+i,password:'135790',payPassword:'246810'},'POST');
  const tokens=state.users.map(u=>store.login(u));
  const h5=(route,p={},i=0,method='POST')=>sharedH5(store,route,p,tokens[i],method);
  return {state,store,admin,h5,tokens};
}
test('avatar saves only an owned uploaded image, survives reload, rejects silent empty or foreign updates',()=>{
  const {state,admin,h5}=setup(); const first=state.users[0].headimg;
  for(const p of [{},{avatarUrl:'/profile/upload/unverified.jpg'},{headimg:'javascript:alert(1)'}])assert.equal(h5('/member/editMember',p).code,0);
  assert.equal(state.users[0].headimg,first);
  const image='data:image/png;base64,'+Buffer.from('avatar-fixture').toString('base64');
  assert.equal(h5('/_upload',{image}).code,1);assert.equal(h5('/member/editMember',{avatarUrl:image},1).code,0);
  assert.equal(h5('/member/editMember',{avatarUrl:image}).code,1);assert.equal(h5('/member/getMemberDetails').data.headimg,image);
  const state2=structuredClone(state),restarted=createMemoryStore(state2,()=>{},'shared');
  assert.equal(sharedH5(restarted,'/member/getMemberDetails',{},Object.keys(state.sessions)[0],'GET').data.headimg,image);
});
test('policies are separate, publicly readable, escaped, and never fall back to unrelated announcements',()=>{
  const {state,admin,h5}=setup();state.adminNotices.push({noticeId:333,noticeTitle:'广告',noticeContent:'不应出现在协议',status:'0'});
  for(const id of [12,7,10,9,11])assert(!h5('/notice/getNoticeInfo',{id}).data.content.includes('不应'));
  assert.equal(admin('/content/policies',{type:'privacy',content:'隐私正文\n<script>alert(1)</script>'},'PUT').code,200);
  const privacy=h5('/notice/getNoticeInfo',{id:7},0,'GET').data;
  assert(privacy.content.includes('&lt;script&gt;'));assert(!privacy.content.includes('<script>'));
  assert.equal(admin('/content/policies').data.rows.find(x=>x.type==='privacy').content,'隐私正文\n<script>alert(1)</script>');
  assert(!h5('/notice/getNoticeInfo',{id:12}).data.content.includes('隐私正文'));
});
test('per-member limit overrides global, zero blocks, cancellations release capacity, forged profile setting fails',()=>{
  const {state,admin,h5}=setup();clock.now=()=>Date.parse('2026-10-05T09:31:00+08:00');
  for(const u of state.users){u.certification={status:'已通过'};u.e_card_number='500.00'}
  const product=admin('/products',{goods_name:'限抢商品',price:100,stock:10},'POST').data;
  const id=state.users[0].member_id;
  for(const value of [-1,101,'3',1.5,undefined,true])assert.equal(admin('/members/'+id,{action:'setGrabLimit',grabLimit:value},'PUT').code,400);
  assert.equal(admin('/members/'+id,{action:'setGrabLimit',grabLimit:1},'PUT').code,200);
  const buy=h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-one-buy'});assert.equal(buy.code,1);
  assert.equal(h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-two-buy',grabLimit:99}).code,0);
  assert.equal(h5('/member/editMember',{grabLimit:99}).code,0);
  assert.equal(h5('/order/cancel_grab',{order_id:buy.data.order_id}).code,1);
  assert.equal(h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-new-buy'}).code,1);
  assert.equal(admin('/members/'+id,{action:'setGrabLimit',grabLimit:0},'PUT').code,200);
  assert.equal(h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-zero-buy'}).code,0);
  assert.equal(admin('/members/'+id,{action:'setGrabLimit',grabLimit:null},'PUT').code,200);
  assert.equal(admin('/members').data.rows.find(r=>r.memberId===id).effectiveGrabLimit,2);
  assert.equal(h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-global-buy'}).code,1);
  assert.equal(h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'limit-other-buy'},1).code,1);
});
test('reset needs superadmin, backup handshake, exact confirmation, stable financial preview; preserves configuration and retries once',()=>{
  const {state,admin,h5}=setup();const u=state.users[0];u.amount='50.00';u.score='8.00';u.e_card_number='25.00';u.warehouse.push({order_id:123});u.ledger.push({id:33});u.payment={bank:'keep'};u.parentId=state.users[1].member_id;
  state.catalog.push({goods_id:90,spec:[{stock_num:3}]});state.content.policies={privacy:{content:'keep'}};state.offlinePayoutProofs={old:{voucher:'receipt'}};
  assert.equal(admin('/content/reset-trades',{},'GET',{userId:2,userName:'operator'}).code,403);
  const preview=admin('/content/reset-trades').data,body={revision:preview.revision,request_id:'reset-fixture-01',confirmation:'清空交易并将资产归零',zeroAssets:true,backupPrepared:true};
  const baseline=JSON.stringify(state);
  for(const change of [{backupPrepared:false},{confirmation:'清空'},{zeroAssets:false},{revision:'stale'}]){assert.equal(admin('/content/reset-trades',{...body,...change},'PUT').code,400);assert.equal(JSON.stringify(state),baseline)}
  u.amount='51.00';assert.equal(admin('/content/reset-trades',body,'PUT').code,400);u.amount='50.00';
  assert.equal(admin('/content/reset-trades',body,'PUT').code,200);
  assert.equal(u.amount,'0.00');assert.equal(u.score,'0.00');assert.equal(u.e_card_number,'0.00');assert.deepEqual(u.warehouse,[]);assert.deepEqual(u.payment,{bank:'keep'});assert.equal(u.parentId,state.users[1].member_id);assert.equal(state.catalog[0].spec[0].stock_num,3);assert.equal(state.content.policies.privacy.content,'keep');assert.deepEqual(state.sessions,{});assert.deepEqual(state.offlinePayoutProofs,{});
  const after=JSON.stringify(state);assert.equal(admin('/content/reset-trades',body,'PUT').code,200);assert.equal(JSON.stringify(state),after);assert.equal(h5('/member/getMemberDetails').code,-500);
});
