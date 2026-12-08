import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

const source=fs.readFileSync(new URL('../src/pages/pages-loot-listProduct.js',import.meta.url),'utf8');
const wanted=new Set(['updateItemAvailability','softSyncSoldStatus','fetchAllGoodsPages','open_goDetail']);
const methods={};
function visit(node) {
  if(!node || typeof node!=='object')return;
  if(node.type==='Property' && wanted.has(node.key.name))methods[node.key.name]=vm.runInNewContext('('+source.slice(node.value.start,node.value.end)+')');
  for(const value of Object.values(node))if(Array.isArray(value))value.forEach(visit);else if(value && typeof value==='object')visit(value);
}
visit(parse(source,{sourceType:'module',ecmaVersion:'latest'}));
const page=rows=>({...methods,allListData:rows,listData:rows,$set:(item,key,value)=>item[key]=value,applySortAndPagination(){this.listData=this.allListData;}});

test('a successful platform grab remains available while stock remains, and only becomes gray at zero stock',()=>{
  const state=page([{goods_id:9,order_id:0,is_order:0}]);
  state.updateItemAvailability(0,9,0,2);assert.equal(state.listData[0].is_order,0);
  state.updateItemAvailability(0,9,0,0);assert.equal(state.listData[0].is_order,2);
});
test('grabbing one consigned item never marks another consignment or platform stock of the same product sold',()=>{
  const state=page([0,100,101].map(order_id=>({goods_id:9,order_id,is_order:0})));
  state.updateItemAvailability(1,9,100,0);
  assert.deepEqual(state.listData.map(x=>x.is_order),[0,2,0]);
});
test('complete inventory synchronization restores cancelled items, exhausts missing items and adds restored consignments',async()=>{
  const state=page([{goods_id:9,order_id:0,is_order:2},{goods_id:9,order_id:100,is_order:0}]);
  state.fetchAllGoodsPages=async()=>({complete:true,firstData:{},items:[{goods_id:9,order_id:0,is_order:0},{goods_id:9,order_id:101,is_order:0}]});
  await state.softSyncSoldStatus();
  assert.deepEqual(Array.from(state.listData,x=>x.is_order),[0,2,0]);
});
test('partial page fetch failure cannot turn valid stock gray',async()=>{
  const state=page([{goods_id:9,order_id:0,is_order:0}]);
  state.fetchAllGoodsPages=async()=>({complete:false,firstData:{},items:[]});
  await state.softSyncSoldStatus();assert.equal(state.listData[0].is_order,0);assert.equal(state.stockSyncRequesting,false);
});

test('the grab list fetches up to 100 goods per request and follows remaining pages',async()=>{
  const params=[];
  const state=page([]);
  state.fid='grab';state.sid='ordinary';state.pageInfo={per_page:10};
  state.extractGoodsListAndMeta=data=>data;
  state.request=async(_route,p)=>{
    params.push([p.page,p.limit]);
    const count=p.page===1?100:1;
    return {data:{code:1,data:{items:Array.from({length:count},(_,i)=>({id:(p.page-1)*100+i})),perPage:100,lastPage:2}}};
  };
  const result=await state.fetchAllGoodsPages(1,[],null);
  assert.equal(result.complete,true);
  assert.deepEqual(params,[[1,100],[2,100]]);
  assert.equal(result.items.length,101);
  assert.equal(result.items.at(-1).id,100);
});

test('own consignment remains visible but cannot open a purchase confirmation',()=>{
  let tip='';const state=page([{goods_id:9,order_id:100,is_order:0,is_own:true}]);
  state.canBuyNow=true;state.payflag1=false;state.$tip=message=>{tip=message};
  state.open_goDetail(9,100,0,0);assert.equal(state.payflag1,false);assert.match(tip,/本人寄售/);assert.equal(state.listData.length,1);
});
