import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {EngineStateCache} from '../server/engine-state.mjs';
import {clock} from '../server/schedule.mjs';
const original=clock.now;after(()=>clock.now=original);
function setup(){
 clock.now=()=>Date.parse('2026-10-15T09:31:00+08:00');
 const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(route,p={},method='GET')=>sharedAdmin(store,'/tea'+route,p,{userId:1,userName:'fuel-admin'},method);
 for(let i=0;i<4;i++)assert.equal(admin('/members',{phone:'1995000000'+i,nickName:'核减验收'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 const u=state.users;for(let i=0;i<u.length;i++){u[i].certification={status:'已通过'};u[i].e_card_number='1000.00';if(i)u[i].parentId=u[i-1].member_id}
 const token=store.login(u[2]),h5=(route,p={})=>sharedH5(store,route,p,token,'POST');admin('/members');
 const adjust=(p={},i=1)=>admin('/members/'+u[i].member_id,{action:'deductFuel',amount:'100.01',remark:'误充值核减',request_id:'fuel-correction-001',...p},'PUT');
 const move=(p={})=>({action:'moveTeam',parentId:0,request_id:'detach-team-001',revision:admin('/members/'+u[1].member_id+'/team').data.revision,...p});
 return {state,store,admin,u,h5,adjust,move};
}

test('fuel correction preserves the original credit and other assets, appends an attributable negative ledger row',()=>{
 const f=setup(),u=f.u[1];assert.equal(f.adjust({action:'rechargeFuel',amount:'100.01',remark:'误充',request_id:'original-credit-001'}).code,200);
 const original=structuredClone(u.ledger[0]),before=structuredClone(f.state.users);
 assert.equal(f.adjust().code,200);assert.equal(u.e_card_number,'1000.00');assert.deepEqual(u.ledger[1],original);
 assert.equal(u.ledger[0].amount,'-100.01');assert.equal(u.ledger[0].beforeBalance,'1100.01');assert.equal(u.ledger[0].balance,'1000.00');assert.equal(u.ledger[0].operator,'fuel-admin');assert.match(u.ledger[0].remark,/核减.*误充值/);
 for(const field of ['amount','score','orders','warehouse','settlements'])assert.deepEqual(u[field],before[1][field]);
 assert.deepEqual(f.u.filter((_,i)=>i!==1),before.filter((_,i)=>i!==1));
 const rows=f.admin('/ledger',{memberId:u.member_id}).data.rows;assert(rows.some(r=>r.id===u.ledger[0].id && r.amount==='-100.01'));
});

test('fuel deduction rejects invalid amounts, missing reason or request IDs, and insufficient available funds without writes',()=>{
 const f=setup();
 for(const amount of ['0','-1','1.001','1e2','1000001','1000.01','01','NaN',null]){const before=JSON.stringify(f.state);assert.equal(f.adjust({amount}).code,400,String(amount));assert.equal(JSON.stringify(f.state),before)}
 for(const patch of [{remark:''},{remark:'   '},{remark:'x'.repeat(201)},{remark:'<bad>'},{remark:'a\nb'},{request_id:undefined},{request_id:'short'},{request_id:'invalid space 001'}]){const before=JSON.stringify(f.state);assert.equal(f.adjust(patch).code,400);assert.equal(JSON.stringify(f.state),before)}
 f.u[1].deletedAt='2026-10-15';const before=JSON.stringify(f.state);assert.equal(f.adjust().code,400);assert.equal(JSON.stringify(f.state),before);
});

test('deductions use current balance, allow exact zero, and preserve cent precision',()=>{
 const f=setup();f.u[1].e_card_number='0.30';assert.equal(f.adjust({amount:'0.10'}).code,200);assert.equal(f.u[1].e_card_number,'0.20');
 assert.equal(f.adjust({amount:'0.20',request_id:'deduct-to-zero'}).code,200);assert.equal(f.u[1].e_card_number,'0.00');
 assert.equal(f.adjust({amount:'0.01',request_id:'deduct-too-much'}).code,400);assert.equal(f.u[1].ledger.length,2);
});

test('lost-response retry never debits twice or overwrites a later recharge, and changed payload cannot reuse its ID',()=>{
 const f=setup();assert.equal(f.adjust().code,200);assert.equal(f.u[1].e_card_number,'899.99');
 assert.equal(f.adjust({action:'rechargeFuel',amount:'0.01',request_id:'later-credit-001'}).code,200);
 const snapshot=JSON.stringify(f.state);assert.equal(f.adjust().code,200);assert.equal(JSON.stringify(f.state),snapshot);
 for(const patch of [{amount:'10'},{remark:'其他原因'},{action:'rechargeFuel'}]){assert.equal(f.adjust(patch).code,400);assert.equal(JSON.stringify(f.state),snapshot)}
 assert.equal(f.u[1].e_card_number,'900.00');
});

test('new recharge requests are idempotent while existing recharge clients still work',()=>{
 const f=setup();assert.equal(f.adjust({action:'rechargeFuel'}).code,200);const snapshot=JSON.stringify(f.state);
 assert.equal(f.adjust({action:'rechargeFuel',amount:'100.010'}).code,400);assert.equal(f.adjust({action:'rechargeFuel',amount:100.01}).code,200);assert.equal(JSON.stringify(f.state),snapshot);
 assert.equal(f.adjust({action:'rechargeFuel',amount:'1',request_id:undefined,remark:undefined}).code,200);assert.equal(f.u[1].e_card_number,'1101.01');
 assert.equal(f.h5('/member/deductFuel',{amount:'1'}).code,0);
});

test('no-parent move carries all descendants, keeps past transaction roots and assigns future trades to the new independent root',()=>{
 const f=setup();assert.equal(f.admin('/products',{goods_name:'根团队验收',price:100,stock:5},'POST').code,200);const product=f.state.catalog[0];
 assert.equal(f.h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'before-detach-001'}).code,1);
 const old=structuredClone(f.state.offlineTrades),warehouses=structuredClone(f.u.map(u=>u.warehouse)),ledgers=structuredClone(f.u.map(u=>u.ledger));
 const body=f.move(),r=f.admin('/members/'+f.u[1].member_id,body,'PUT');assert.equal(r.code,200,r.msg);assert.equal(r.data.targetRootId,f.u[1].member_id);assert.equal(r.data.toParentId,0);assert.equal(r.data.fromParentId,f.u[0].member_id);
 assert.deepEqual(r.data.movedMemberIds,f.u.slice(1).map(u=>u.member_id));assert.equal(f.u[1].parentId,0);assert.equal(f.u[2].parentId,f.u[1].member_id);assert.equal(f.u[3].parentId,f.u[2].member_id);
 assert.deepEqual(f.state.offlineTrades,old);assert.deepEqual(f.u.map(u=>u.warehouse),warehouses);assert.deepEqual(f.u.map(u=>u.ledger),ledgers);
 assert.equal(f.h5('/order/toAddOrder',{goods_id:product.goods_id,request_id:'after-detach-001'}).code,1);assert.equal(f.state.offlineTrades.at(-1).buyerRoot,f.u[1].member_id);assert.equal(f.state.offlineTrades[0].buyerRoot,f.u[0].member_id);
});

test('detach validates stale previews and empty selections; retries preserve a later reassignment',()=>{
 const f=setup(),route='/members/'+f.u[1].member_id,body=f.move();
 for(const parentId of [null,'',undefined,'0',false,-1,0.5]){const snap=JSON.stringify(f.state);assert.equal(f.admin(route,{...body,parentId},'PUT').code,400);assert.equal(JSON.stringify(f.state),snap)}
 f.u[3].parentId=f.u[1].member_id;assert.match(f.admin(route,body,'PUT').msg,/已变化/);
 const updated=f.move();assert.equal(f.admin(route,updated,'PUT').code,200);const after=JSON.stringify(f.state);assert.equal(f.admin(route,updated,'PUT').code,200);assert.equal(JSON.stringify(f.state),after);
 assert.equal(f.admin(route,f.move({request_id:'detach-already-root'}),'PUT').code,400);
 assert.equal(f.admin(route,f.move({parentId:f.u[0].member_id,request_id:'reattach-team-001'}),'PUT').code,200);
 const reattached=JSON.stringify(f.state);assert.equal(f.admin(route,updated,'PUT').code,200);assert.equal(JSON.stringify(f.state),reattached);
});

test('protocol 3 persists deduction audit and no-parent moves; retries after a reconstructed store are read-only',()=>{
 const f=setup();let committed=JSON.parse(JSON.stringify(f.state));const cache=new EngineStateCache();
 const call=(route,params,method='PUT')=>{
  const before=structuredClone(committed),stateKey=crypto.createHash('sha256').update(JSON.stringify(before)).digest('hex');let expected;
  const response=cache.execute({stateProtocol:3,stateKey,state:before,actor:{userId:1}},state=>{const store=createMemoryStore(state,()=>{},'shared');const result=sharedAdmin(store,'/tea'+route,params,{userId:1,userName:'qa'},method);expected=JSON.parse(JSON.stringify(result.code===200?state:before));return {result}});
  for(const patch of response.patches||[]){const parent=patch.path.slice(0,-1).reduce((o,k)=>o[k],committed),key=patch.path.at(-1);if(patch.op==='set')parent[key]=structuredClone(patch.value);else if(patch.op==='prepend')parent[key].unshift(...structuredClone(patch.value));else if(Array.isArray(parent))parent.splice(key,1);else delete parent[key]}
  assert.deepEqual(committed,expected);return response;
 };
 const route='/members/'+f.u[1].member_id,body={action:'deductFuel',amount:'100.01',remark:'更正多充值',request_id:'persist-fuel-001'};
 assert.equal(call(route,body).result.code,200);assert.equal(committed.users[1].e_card_number,'899.99');assert.equal(call(route,body).stateChanged,false);
 const revision=call(route+'/team',{},'GET').result.data.revision,move={action:'moveTeam',parentId:0,revision,request_id:'persist-root-001'};
 assert.equal(call(route,move).result.code,200);assert.equal(committed.users[1].parentId,0);assert.equal(call(route,move).stateChanged,false);
 const rejected=call(route,{...body,amount:'900',request_id:'persist-insufficient'});assert.equal(rejected.result.code,400);assert.equal(rejected.stateChanged,false);
 const store=createMemoryStore(JSON.parse(JSON.stringify(committed)),()=>{},'shared'),snapshot=JSON.stringify(store.state);
 assert.equal(sharedAdmin(store,'/tea'+route,body,{userId:1,userName:'qa'},'PUT').code,200);assert.equal(sharedAdmin(store,'/tea'+route,move,{userId:1,userName:'qa'},'PUT').code,200);assert.equal(JSON.stringify(store.state),snapshot);
});
