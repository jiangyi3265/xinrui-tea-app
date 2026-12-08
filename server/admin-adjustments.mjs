import crypto from 'node:crypto';
import { now } from './demo/data.mjs';

const ok = (data, msg='操作成功') => ({code:200,data,msg});
const fail = msg => ({code:400,data:{},msg});
const requestValid = id => typeof id==='string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const memberCard = u => u ? {memberId:u.member_id,nickName:u.nickName,phone:u.phone,memberRemark:u.memberRemark||''} : null;

function subtree(users, member) {
  const children=new Map();
  for(const u of users) { const key=Number(u.parentId||0);if(!children.has(key))children.set(key,[]);children.get(key).push(u); }
  const result=[],seen=new Set(),queue=[member];
  for(let i=0;i<queue.length;i++) { const u=queue[i];if(seen.has(u.member_id))throw new Error('团队关系存在循环，请先核对');seen.add(u.member_id);result.push(u);queue.push(...(children.get(u.member_id)||[])); }
  return result;
}
function ancestors(users, member) {
  const byId=new Map(users.map(u=>[u.member_id,u])),result=[],seen=new Set();let u=member;
  while(u) { if(seen.has(u.member_id))throw new Error('团队关系存在循环，请先核对');seen.add(u.member_id);result.push(u);if(!u.parentId)break;u=byId.get(Number(u.parentId));if(!u)throw new Error('目标团队关系不完整，请先核对'); }
  return result;
}
function teamScope(users, member) {
  const items=subtree(users,member);
  return {items,revision:hash(items.map(u=>[u.member_id,Number(u.parentId||0),u.deletedAt||'']).sort((a,b)=>a[0]-b[0]))};
}

export function adjustmentsAdmin(store, route, p, actor, method) {
  const users=store.state.users;
  const team=route.match(/^\/tea\/members\/(\d+)\/team$/);
  const move=route.match(/^\/tea\/members\/(\d+)$/);
  if(team || (move && method==='PUT' && p.action==='moveTeam')) {
    const member=users.find(u=>String(u.member_id)===(team||move)[1]);
    if(!member || member.deletedAt)return fail('会员不存在或已删除');
    if(team && method!=='GET')return fail('请通过调整团队入口保存');
    let scope;try{scope=teamScope(users,member);}catch(e){return fail(e.message);}
    if(team) {
      const excluded=new Set(scope.items.map(u=>u.member_id)), keyword=String(p.keyword||'').trim();
      const candidates=users.filter(u=>!excluded.has(u.member_id) && !u.deletedAt && u.status!=='1' && u.member_id!==Number(member.parentId||0)
        && (!keyword || [u.member_id,u.nickName,u.phone,u.memberRemark,u.invitation_code].some(v=>String(v||'').includes(keyword))));
      return ok({member:memberCard(member),parent:memberCard(users.find(u=>u.member_id===Number(member.parentId))),parentId:Number(member.parentId||0),
        descendantCount:scope.items.length-1,revision:scope.revision,candidates:candidates.slice(0,50).map(memberCard),candidateTotal:candidates.length});
    }
    if(!requestValid(p.request_id))return fail('缺少有效请求编号');
    const previous=(store.state.teamMoves||[]).find(x=>x.id===p.request_id);
    if(previous) return previous.memberId===member.member_id && previous.toParentId===p.parentId ? ok(previous,'该团队调整已完成，未重复处理') : fail('请求编号已被其他团队调整使用');
    if(!Number.isSafeInteger(p.parentId) || p.parentId<0)return fail('请选择新的上级团队长或无上级');
    const parent=users.find(u=>u.member_id===p.parentId && !u.deletedAt && u.status!=='1');
    if(p.parentId!==0 && !parent)return fail('新团队长不存在或已停用');
    if(scope.items.some(u=>u.member_id===p.parentId))return fail('不能转到本人或自己的下级名下');
    if(Number(member.parentId||0)===p.parentId)return fail(p.parentId===0 ? '该会员已经无上级' : '该会员已在所选团队长名下');
    if(p.revision!==scope.revision)return fail('团队关系已变化，请重新打开调整窗口');
    let target;try{target=parent ? ancestors(users,parent) : [member];}catch(e){return fail(e.message);}
    // Existing trades already contain buyerRoot/sellerRoot and order commission
    // snapshots. Only this parent edge changes; every historical record stays intact.
    const record={id:p.request_id,memberId:member.member_id,fromParentId:Number(member.parentId||0),toParentId:p.parentId,
      targetRootId:target.at(-1).member_id,movedMemberIds:scope.items.map(u=>u.member_id),at:now(),by:actor.userName};
    member.parentId=p.parentId;
    (store.state.teamMoves||=[]).push(record);
    return ok(record,p.parentId===0 ? `已设为无上级，会员及其${scope.items.length-1}名下级组成独立团队` : `已调整团队，会员及其${scope.items.length-1}名下级一起迁移`);
  }
  if(route==='/tea/products/bulk-stock') {
    if(method!=='PUT')return fail('请勾选平台商品后保存库存');
    if(!requestValid(p.request_id))return fail('缺少有效请求编号');
    if(!Number.isSafeInteger(p.stock) || p.stock<0 || p.stock>1000000)return fail('库存须为0–1000000的整数');
    if(!Array.isArray(p.items)||!p.items.length||p.items.length>100)return fail('每次请选择1–100个不同的平台商品');
    if(p.items.some(x=>!x||!Number.isSafeInteger(x.goodsId)||x.goodsId<=0||!Number.isSafeInteger(x.expectedStock)||x.expectedStock<0)
      || new Set(p.items.map(x=>x.goodsId)).size!==p.items.length)return fail('请选择有效且不重复的平台商品');
    const payload=hash({stock:p.stock,items:[...p.items].sort((a,b)=>a.goodsId-b.goodsId)});
    const previous=(store.state.inventoryEdits||[]).find(x=>x.id===p.request_id);
    if(previous)return previous.payload===payload ? ok(previous,'该批库存已更新，未重复处理') : fail('请求编号已被其他库存调整使用');
    const products=[];
    for(const item of p.items) {
      const product=store.state.catalog.find(x=>Number(x.goods_id)===item.goodsId);
      if(!product || product.spec?.length!==1)return fail('商品不存在或包含多个规格，请刷新列表后逐规格处理');
      if(Number(product.spec[0].stock_num)!==item.expectedStock)return fail(`「${product.goods_name}」库存已变化，请刷新后重新勾选`);
      if((store.state.auctions||[]).some(a=>Number(a.goodsId)===item.goodsId && a.stockReserved && !['cancelled','settled'].includes(a.status)))return fail(`「${product.goods_name}」存在未完成拍卖，暂不能修改库存`);
      products.push(product);
    }
    // Validate every row before any write: a conflict never partially updates a batch.
    const record={id:p.request_id,payload,stock:p.stock,items:products.map(x=>({goodsId:x.goods_id,before:Number(x.spec[0].stock_num),after:p.stock})),at:now(),by:actor.userName};
    for(const product of products)product.spec[0].stock_num=p.stock;
    (store.state.inventoryEdits||=[]).push(record);
    return ok(record,`已统一设置${products.length}个商品的库存`);
  }
}
