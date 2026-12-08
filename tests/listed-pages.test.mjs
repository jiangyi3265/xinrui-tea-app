import assert from 'node:assert/strict';
import test from 'node:test';
import { grabGoodsList, grabSession, marketplacePage } from '../server/grab.mjs';
import { privateState } from '../server/clone-state.mjs';
import { clock, scheduleDefaults } from '../server/schedule.mjs';
import { publicCatalog } from '../server/demo/data.mjs';

function product(id, category = 2) {
  return {goods_id:id, goods_name:'货品' + id, category_id:category, goods_min_price:'100.00', approvalStatus:10, spec:[{stock_num:1}]};
}
function lot(goods_id, order_id) {
  return {goods_id, order_id, sale_price:'103.00', pay_status:'寄卖中'};
}
const owner = {member_id:20, nickName:'周先生'};
function snapshot(warehouse) {
  return {users:[{member_id:21}, {...owner,warehouse}], catalog:[product(1),product(2,3)],
    auctions:[],auctionBids:[],auctionSeedVersion:1};
}
function read(snapshot) {
  return {mode:'shared',state:privateState(snapshot),readSnapshot:snapshot,save() {}};
}
function ids(data) { return data.map(row => [row.goods_id,row.order_id]); }

test('grab pages and home use fresh cards with the same sort, source, category and viewer for each snapshot', () => {
  const w = [lot(2,12), {...lot(2,17), listing:{category_id:4}}, {...lot(1,19),pay_status:'已售出'}];
  const original = snapshot(w);
  const list = (state,viewer,p) => grabGoodsList(read(state),viewer,scheduleDefaults,p).data.list;
  const page = list(original,owner,{listRows:2});
  assert.deepEqual(ids(page.data),[[2,17],[2,12]]);
  assert.equal(page.total,4);
  assert.equal(page.data[0].consignment_member_name,'周**');
  assert.equal(page.data[0].is_own,true);
  page.data[0].spec[0].stock_num=999;
  const another = list(original,{member_id:21},{listRows:1}).data[0];
  assert.equal(another.is_own,false);
  assert.equal(another.spec[0].stock_num,1);
  assert.deepEqual(ids(list(original,null,{page:2,listRows:2}).data),[[1,0],[2,0]]);
  const home = (state,p) => {const s=read(state);return marketplacePage(s,publicCatalog(s),p);};
  assert.deepEqual(ids(home(original,{homepage:1}).data),[[2,17],[2,12],[1,undefined]]);
  assert.deepEqual(ids(home(original,{category_id:3}).data),[[2,12]]);
  assert.deepEqual(ids(home(original,{category_id:4}).data),[[2,17]]);
  const changed = {...original,users:[original.users[0],{...owner,warehouse:[w[0],{...w[1],listing:{approvalStatus:20}},w[2]]}]};
  assert.deepEqual(ids(list(changed,owner,{listRows:2}).data),[[2,12],[1,0]]);
  assert.deepEqual(ids(list(original,owner,{listRows:2}).data),[[2,17],[2,12]]);
  const catalogEdit = {...original,catalog:[product(1),product(2,6)]};
  assert.deepEqual(ids(home(catalogEdit,{category_id:6}).data),[[2,12]]);
  assert.deepEqual(ids(home(original,{category_id:6}).data),[]);
  assert.equal(list(catalogEdit,null,{listRows:2}).data[1].category_id,6);
  const renamed = {...original, users:[original.users[0],{...original.users[1],nickName:'刘女士'}]};
  assert.equal(list(renamed,owner,{listRows:1}).data[0].consignment_member_name,'刘**');
  assert.equal(list(original,owner,{listRows:1}).data[0].consignment_member_name,'周**');
  const repriced = {...original, users:[original.users[0],{...owner,warehouse:[w[0],{...w[1],sale_price:'121.00'}]}]};
  assert.equal(list(repriced,null,{listRows:1}).data[0].goods_price,'121.00');
  assert.equal(list(original,null,{listRows:1}).data[0].goods_price,'103.00');
});

test('only visible cards are built, and retained warehouse indexes skip historical entries even after unrelated writes', t => {
  t.mock.method(clock,'now',()=>Date.parse('2026-12-01T09:31:00+08:00'));
  let statusReads=0, detailReads=0;
  const warehouse = Array.from({length:100},(_,i)=>Object.defineProperty({goods_id:2,order_id:i+100},'pay_status',{enumerable:true,get(){statusReads++; return '已售出';}}));
  warehouse.push(lot(2,10));
  const state = snapshot(warehouse);
  state.catalog[0].details = {get description(){detailReads++;return '说明';}};
  const list = (s,p) => grabGoodsList(read(s),owner,scheduleDefaults,p).data;
  const full = list(state,{listRows:1});
  assert.equal(detailReads,0);
  assert.equal(statusReads,100);
  assert.deepEqual(list(state,{time_only:'1'}),{time_info:full.time_info});
  assert.equal(detailReads,0);
  assert.equal(statusReads,100);
  const loginChange = {...state,users:[{...state.users[0],nickName:'更新'},state.users[1]]};
  assert.deepEqual(ids(list(loginChange,{listRows:1}).list.data),[[2,10]]);
  assert.equal(statusReads,100);
  const soldOut = snapshot([]);
  soldOut.catalog=[];
  const sold = list(soldOut,{time_only:1});
  assert.deepEqual(sold.time_info,list(soldOut,{}).time_info);
  assert.deepEqual(sold.time_info,grabSession(read(soldOut),owner,scheduleDefaults).time_list.time);
});

test('available platform stock follows each catalog commit and auction reservations', () => {
  const state=snapshot([]);
  const goods=s=>ids(grabGoodsList(read(s),null,scheduleDefaults,{}).data.list.data);
  assert.deepEqual(goods(state),[[1,0],[2,0]]);
  const out={...state,catalog:[{...state.catalog[0],spec:[{stock_num:0}]},state.catalog[1]]};
  assert.deepEqual(goods(out),[[2,0]]);
  const bidding={...state,auctions:[{auctionId:5,goodsId:2,status:'running',startPrice:30}]};
  assert.deepEqual(goods(bidding),[[1,0]]);
  assert.deepEqual(goods(state),[[1,0],[2,0]]);
});
