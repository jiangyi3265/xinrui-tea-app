import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryStore} from '../server/store.mjs';
import {sharedAdmin,sharedH5} from '../server/shared-api.mjs';
import {clock,cents} from '../server/schedule.mjs';
import {splitConsignment,splitExistingConsignments} from '../server/consignments.mjs';
const original=clock.now;after(()=>clock.now=original);
function setup(){
 clock.now=()=>Date.parse('2026-10-15T09:31:00+08:00');
 const state={users:[],sessions:{},nextId:100,catalog:[],content:{},auctions:[],auctionBids:[]},store=createMemoryStore(state,()=>{},'shared');
 const admin=(r,p={},method='GET')=>sharedAdmin(store,'/tea'+r,p,{userId:1,userName:'qa'},method);
 for(let i=0;i<6;i++)assert.equal(admin('/members',{phone:'1992000000'+i,nickName:'成员'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 for(const u of state.users){u.certification={status:'已通过'};u.e_card_number='1000.00'}
 const tokens=state.users.map(u=>store.login(u));const h5=(r,p={},i=0)=>sharedH5(store,r,p,tokens[i],'POST');
 const product=(price=100,stock=20)=>{const r=admin('/products',{goods_name:'平台'+price,price,stock,goods_image:'/tea.png'},'POST');assert.equal(r.code,200);return state.catalog[0]};
 const lot=price=>{const u=state.users[0],id=store.id(),w={order_id:id,order_no:'W'+id,member_id:u.member_id,goods_id:77,goods_name:'会员寄售',image:'/tea.png',pay_price:'6000.01',sale_price:price.toFixed(2),goods_num:1,pay_status:'寄卖中',is_consignment:1,is_delivery:0};u.warehouse.push(w);return w};
 admin('/members');return {state,store,admin,h5,product,lot};
}
function tree(f){const u=f.state.users;u[1].parentId=u[0].member_id;u[2].parentId=u[1].member_id;u[3].parentId=u[2].member_id;return u;}
const moveBody=(f,from,to,id='team-request-001')=>({action:'moveTeam',parentId:to.member_id,revision:f.admin('/members/'+from.member_id+'/team').data.revision,request_id:id});
test('moving a direct or indirect member migrates all descendants and updates team projections without rewriting old trade roots',()=>{
 const f=setup(),u=tree(f),p=f.product();
 assert.equal(f.h5('/order/toAddOrder',{goods_id:p.goods_id,request_id:'before-team-move'},2).code,1);
 const trades=structuredClone(f.state.offlineTrades),warehouse=structuredClone(u.map(x=>x.warehouse)),ledger=structuredClone(u.map(x=>x.ledger));
 const body=moveBody(f,u[1],u[4]);const preview=f.admin('/members/'+u[1].member_id+'/team').data;
 assert.equal(preview.descendantCount,2);assert(!preview.candidates.some(c=>[u[0],u[1],u[2],u[3]].some(x=>x.member_id===c.memberId)));
 const r=f.admin('/members/'+u[1].member_id,body,'PUT');assert.equal(r.code,200,r.msg);assert.equal(r.data.movedMemberIds.length,3);
 assert.equal(u[1].parentId,u[4].member_id);assert.equal(u[2].parentId,u[1].member_id);assert.equal(u[3].parentId,u[2].member_id);
 assert.deepEqual(f.state.offlineTrades,trades);assert.deepEqual(u.map(x=>x.warehouse),warehouse);assert.deepEqual(u.map(x=>x.ledger),ledger);
 assert.equal(f.h5('/team/dashboard',{},0).data.summary.memberCount,0);
 const fans=f.h5('/team/dashboard',{},4).data.summary;
 assert.equal(fans.directCount,1);
 assert.equal(fans.memberCount,1);
 assert.equal(fans.indirectCount,0);
 assert.equal(f.admin('/members/'+u[4].member_id+'/team').data.descendantCount,3);
 assert.equal(f.h5('/order/toAddOrder',{goods_id:p.goods_id,request_id:'after-team-move'},2).code,1);assert.equal(f.state.offlineTrades.at(-1).buyerRoot,u[4].member_id);assert.equal(f.state.offlineTrades[0].buyerRoot,u[0].member_id);
 const snapshot=JSON.stringify(f.state);assert.equal(f.admin('/members/'+u[1].member_id,body,'PUT').code,200);assert.equal(JSON.stringify(f.state),snapshot);
 const indirect=f.admin('/members/'+u[3].member_id,moveBody(f,u[3],u[5],'team-request-002'),'PUT');assert.equal(indirect.code,200);assert.equal(u[3].parentId,u[5].member_id);
});
test('team move rejects self, descendants, stale previews, disabled targets, malformed IDs and corrupted target chains atomically',()=>{
 const f=setup(),u=tree(f),body=moveBody(f,u[1],u[4]);
 for(const id of [u[1].member_id,u[2].member_id,u[3].member_id,99999,'104',null,'',-1]){const snap=JSON.stringify(f.state);assert.equal(f.admin('/members/'+u[1].member_id,{...body,parentId:id},'PUT').code,400);assert.equal(JSON.stringify(f.state),snap)}
 u[4].status='1';assert.equal(f.admin('/members/'+u[1].member_id,body,'PUT').code,400);u[4].status='0';
 u[5].parentId=u[2].member_id;assert.match(f.admin('/members/'+u[1].member_id,body,'PUT').msg,/已变化/);u[5].parentId=0;
 u[4].parentId=u[5].member_id;u[5].parentId=u[4].member_id;const snap=JSON.stringify(f.state);assert.equal(f.admin('/members/'+u[1].member_id,body,'PUT').code,400);assert.equal(JSON.stringify(f.state),snap);
});
test('bulk stock changes only selected platform stock, zero is valid and retries cannot overwrite later sales',()=>{
 const f=setup(),a=f.product(100,20),b=f.product(200,30),other=f.product(300,40);f.lot(500);
 const before=structuredClone(f.state.users.map(u=>u.warehouse));const body={request_id:'stock-request-001',stock:7,items:[{goodsId:a.goods_id,expectedStock:20},{goodsId:b.goods_id,expectedStock:30}]};
 assert.equal(f.admin('/products/bulk-stock',body,'PUT').code,200);assert.equal(a.spec[0].stock_num,7);assert.equal(b.spec[0].stock_num,7);assert.equal(other.spec[0].stock_num,40);assert.deepEqual(f.state.users.map(u=>u.warehouse),before);
 assert.equal(f.h5('/order/toAddOrder',{goods_id:a.goods_id,request_id:'stock-after-sale'},1).code,1);assert.equal(a.spec[0].stock_num,6);
 assert.equal(f.admin('/products/bulk-stock',body,'PUT').code,200);assert.equal(a.spec[0].stock_num,6);assert.equal(f.state.inventoryEdits.length,1);
 assert.equal(f.admin('/products/bulk-stock',{...body,stock:8},'PUT').code,400);
 assert.equal(f.admin('/products/bulk-stock',{request_id:'stock-request-002',stock:0,items:[{goodsId:a.goods_id,expectedStock:6}]},'PUT').code,200);assert.equal(a.spec[0].stock_num,0);
});
test('bulk stock rejects stale stock, missing products, active auctions and invalid input without partial writes',()=>{
 const f=setup(),a=f.product(100,20),b=f.product(200,30);const body={request_id:'stock-request-003',stock:5,items:[{goodsId:a.goods_id,expectedStock:20},{goodsId:b.goods_id,expectedStock:31}]};
 let snap=JSON.stringify(f.state);assert.equal(f.admin('/products/bulk-stock',body,'PUT').code,400);assert.equal(JSON.stringify(f.state),snap);
 body.items[1].expectedStock=30;f.state.auctions.push({auctionId:300,goodsId:b.goods_id,stockReserved:true,status:'running'});snap=JSON.stringify(f.state);assert.equal(f.admin('/products/bulk-stock',body,'PUT').code,400);assert.equal(JSON.stringify(f.state),snap);
 f.state.auctions=[];
 for(const patch of [{stock:-1},{stock:1.5},{stock:1000001},{stock:'8'},{items:[]},{items:[body.items[0],body.items[0]]},{items:[{goodsId:99999,expectedStock:0}]},{items:[{goodsId:'consignment-101',expectedStock:1}]}]){snap=JSON.stringify(f.state);assert.equal(f.admin('/products/bulk-stock',{...body,...patch},'PUT').code,400);assert.equal(JSON.stringify(f.state),snap)}
});
test('homepage caps mixed product rows at two featured plus ten more while category browsing remains fully paginated',()=>{
 const f=setup();for(let i=0;i<16;i++)f.product(100+i,5);f.lot(500);f.lot(600);
 const home=f.h5('/category/getCategoryGoodsList',{homepage:1,marketplace:1,page:5,listRows:100}).data.list;assert.equal(home.data.length,12);assert.equal(home.data.slice(2).length,10);assert.equal(home.current_page,1);assert.equal(home.last_page,1);assert(home.data.some(x=>x.order_id));
 const all=f.h5('/category/getCategoryGoodsList',{marketplace:1,listRows:100}).data.list;assert.equal(all.total,18);assert.equal(all.data.length,18);
 const page2=f.h5('/category/getCategoryGoodsList',{marketplace:1,page:2}).data.list;assert.equal(page2.data.length,8);
 assert.equal(f.h5('/category/getCategoryGoodsList',{homepage:1,category_id:999}).data.list.data.length,0);
});
test('configurable threshold and count preserve integer prices, cent costs, source ownership and existing split idempotency',()=>{
 const f=setup();assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:6000,consignmentSplitCount:3}},'PUT').code,200);
 assert.equal(splitConsignment(f.store,f.state.users[0],f.lot(6000)).length,0);
 const parent=f.lot(7001),children=splitConsignment(f.store,f.state.users[0],parent);assert.equal(children.length,3);assert.deepEqual(children.map(c=>Number(c.sale_price)),[2333,2334,2334]);assert.equal(children.reduce((s,c)=>s+cents(c.pay_price),0),600001);assert(children.every(c=>c.member_id===f.state.users[0].member_id && c.autoSplitParentOrderId===parent.order_id));
 assert.equal(f.state.consignmentSplits[0].threshold,6000);assert.equal(f.state.consignmentSplits[0].count,3);
 assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:1000,consignmentSplitCount:5}},'PUT').code,200);
 const oldIds=children.map(c=>c.order_id);splitExistingConsignments(f.store);assert(children.every(c=>c.pay_status==='寄卖中'));assert.deepEqual(children.map(c=>c.order_id),oldIds);
 const newChildren=splitConsignment(f.store,f.state.users[0],f.lot(1001));assert.equal(newChildren.length,5);assert.equal(newChildren.reduce((s,c)=>s+Number(c.sale_price),0),1001);
 const saved=JSON.stringify(f.state);splitExistingConsignments(f.store);assert.equal(JSON.stringify(f.state),saved);
});
test('invalid split policies fail without changing saved configuration; defaults remain 5000 and two',()=>{
 const f=setup();const original=structuredClone(f.state.content.business);
 for(const value of [{consignmentSplitThreshold:0},{consignmentSplitThreshold:1.5},{consignmentSplitThreshold:1000001},{consignmentSplitCount:1},{consignmentSplitCount:101},{consignmentSplitCount:2.5},{consignmentSplitCount:'3'},{consignmentSplitThreshold:1,consignmentSplitCount:3}]){assert.equal(f.admin('/content/business',{value},'PUT').code,400);assert.deepEqual(f.state.content.business,original)}
 const parts=splitConsignment(f.store,f.state.users[0],f.lot(5001));assert.equal(parts.length,2);assert.deepEqual(parts.map(c=>Number(c.sale_price)),[2500,2501]);
});
test('saved team, stock and splitting configuration survive store reload with audit records',()=>{
 const f=setup(),u=tree(f),p=f.product();assert.equal(f.admin('/members/'+u[1].member_id,moveBody(f,u[1],u[4]),'PUT').code,200);
 assert.equal(f.admin('/products/bulk-stock',{request_id:'stock-reload-01',stock:9,items:[{goodsId:p.goods_id,expectedStock:20}]},'PUT').code,200);
 assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:7000,consignmentSplitCount:4}},'PUT').code,200);
 const state=JSON.parse(JSON.stringify(f.state)),store=createMemoryStore(state,()=>{},'shared');const rows=sharedAdmin(store,'/tea/members',{}, {userId:1,userName:'qa'},'GET').data.rows;
 assert.equal(rows.find(r=>r.memberId===u[1].member_id).parentName,u[4].nickName);assert.equal(state.catalog[0].spec[0].stock_num,9);assert.equal(state.content.business.consignmentSplitCount,4);assert.equal(state.teamMoves.length,1);assert.equal(state.inventoryEdits.length,1);
});

test('stale product editors cannot overwrite a newer bulk stock adjustment',()=>{
 const f=setup(),p=f.product(),old=f.admin('/products').data.rows.find(r=>r.goods_id===p.goods_id);
 assert.equal(f.admin('/products/bulk-stock',{request_id:'stock-editor-race',stock:9,items:[{goodsId:p.goods_id,expectedStock:20}]},'PUT').code,200);
 for(const payload of [{...old,stock:8,expectedStock:20},{...old,approvalStatus:20}]){
  const snapshot=JSON.stringify(f.state);
  const result=f.admin('/products/'+p.goods_id,payload,'PUT');assert.equal(result.code,400,result.msg);assert.match(result.msg,/库存已变化/);assert.equal(JSON.stringify(f.state),snapshot);
 }
 const fresh=f.admin('/products').data.rows.find(r=>r.goods_id===p.goods_id);
 assert.equal(f.admin('/products/'+p.goods_id,{...fresh,stock:8,expectedStock:9},'PUT').code,200);
 assert.equal(f.state.catalog.find(x=>x.goods_id===p.goods_id).spec[0].stock_num,8);
});

test('platform status-only edits preserve current stock and product details after a batch update',()=>{
 const f=setup(),p=f.product();const before=structuredClone(p);
 assert.equal(f.admin('/products/bulk-stock',{request_id:'stock-status-race',stock:7,items:[{goodsId:p.goods_id,expectedStock:20}]},'PUT').code,200);
 const r=f.admin('/products/'+p.goods_id,{approvalStatus:20},'PUT');assert.equal(r.code,200,r.msg);
 const current=f.state.catalog.find(x=>x.goods_id===p.goods_id);assert.equal(current.spec[0].stock_num,7);assert.equal(current.approvalStatus,20);assert.equal(current.goods_name,before.goods_name);assert.equal(current.goods_min_price,before.goods_min_price);
 assert.equal(f.admin('/products/'+p.goods_id,{approvalStatus:99},'PUT').code,400);
});

test('cancelling a reserved purchase returns one item to the revised available stock only once',()=>{
 const f=setup(),p=f.product();const bought=f.h5('/order/toAddOrder',{goods_id:p.goods_id,request_id:'bulk-cancel-purchase'},1);assert.equal(bought.code,1,bought.msg);
 assert.equal(f.admin('/products/bulk-stock',{request_id:'bulk-cancel-stock',stock:0,items:[{goodsId:p.goods_id,expectedStock:19}]},'PUT').code,200);
 const fuel=f.state.users[1].e_card_number;
 const cancel=f.h5('/order/cancel_grab',{order_id:bought.data.order_id},1);assert.equal(cancel.code,1,cancel.msg);assert.equal(p.spec[0].stock_num,1);assert(Number(f.state.users[1].e_card_number)>Number(fuel));
 f.h5('/order/cancel_grab',{order_id:bought.data.order_id},1);assert.equal(p.spec[0].stock_num,1);
});

test('team search can locate leaders beyond the first 50 and competing moves reject a stale preview',()=>{
 const f=setup(),u=tree(f);
 for(let i=0;i<55;i++)assert.equal(f.admin('/members',{phone:String(19930000000+i),nickName:'候选'+i,password:'012345',payPassword:'246810'},'POST').code,200);
 const target=f.state.users.at(-1),route='/members/'+u[1].member_id,preview=f.admin(route+'/team').data;
 assert.equal(preview.candidates.length,50);assert(!preview.candidates.some(c=>c.memberId===target.member_id));
 assert.equal(f.admin(route+'/team',{keyword:target.phone}).data.candidates[0].memberId,target.member_id);
 const old={action:'moveTeam',parentId:u[5].member_id,revision:preview.revision,request_id:'stale-team-move'};
 assert.equal(f.admin(route,moveBody(f,u[1],target,'new-team-move'),'PUT').code,200);
 assert.equal(f.admin(route,old,'PUT').code,400);assert.equal(u[1].parentId,target.member_id);
});

test('maximum split count conserves prices and cost for low and high thresholds without recursive splitting',()=>{
 for(const [threshold,price] of [[99,100],[5000,5001],[1000000,1000001]]){
  const f=setup();assert.equal(f.admin('/content/business',{value:{consignmentSplitThreshold:threshold,consignmentSplitCount:100}},'PUT').code,200);
  const parent=f.lot(price);parent.pay_price='0.99';const children=splitConsignment(f.store,f.state.users[0],parent);
  assert.equal(children.length,100);assert.equal(children.reduce((s,c)=>s+cents(c.sale_price),0),price*100);assert.equal(children.reduce((s,c)=>s+cents(c.pay_price),0),99);assert(children.every(c=>Number(c.sale_price)>=1&&c.member_id===parent.member_id));
  assert.equal(splitExistingConsignments(f.store),0);assert.equal(f.state.consignmentSplits.length,1);
 }
});
