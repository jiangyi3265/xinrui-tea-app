import { clone, money, now } from './demo/data.mjs';
import { cents } from './schedule.mjs';

export const splitDefaults = { consignmentSplitThreshold: 5000, consignmentSplitCount: 2 };
export function splitRulesValid(rules) {
  return Number.isSafeInteger(rules.consignmentSplitThreshold) && rules.consignmentSplitThreshold >= 1 && rules.consignmentSplitThreshold <= 1000000
    && Number.isSafeInteger(rules.consignmentSplitCount) && rules.consignmentSplitCount >= 2 && rules.consignmentSplitCount <= 100
    && rules.consignmentSplitThreshold + 1 >= rules.consignmentSplitCount;
}
// Each listing is split once at its current price, even if the configuration
// changes later. Original purchases and member ownership remain unchanged.
export function splitConsignment(store, member, item, actor = '系统自动拆分') {
  const rules = { ...splitDefaults, ...store.state.content?.business };
  if (!splitRulesValid(rules)) throw new Error('寄售拆分规则无效，请检查后台配置');
  const threshold = rules.consignmentSplitThreshold, count = rules.consignmentSplitCount;
  const price = Math.round(Number(item.sale_price));
  if (item.pay_status !== '寄卖中' || item.pendingOfflineTradeId || !Number.isSafeInteger(price) || price <= threshold || Number(item.autoSplitPrice) === price) return [];
  const cost = cents(item.pay_price);
  if (!Number.isSafeInteger(cost) || cost < 0) throw new Error('寄售成本金额不合法，不能拆分');
  const divide = total => Array.from({length:count}, (_,i) => Math.floor(total/count) + (i >= count-total%count ? 1 : 0));
  const prices = divide(price), costs = divide(cost);
  const children = prices.map((value, index) => {
    const child = { ...clone(item), order_id: store.id(), member_id: member.member_id,
      autoSplitParentOrderId: item.order_id, autoSplitRootOrderId: item.autoSplitRootOrderId || item.order_id,
      splitOwnerId: member.member_id, autoSplitPrice: value, splitPart: index + 1,
      goods_num: 1, total_num: 1, goods_price: money(costs[index] / 100), pay_price: money(costs[index] / 100),
      sale_price: money(value), create_time: now(), listing_revision: 0 };
    child.order_no = 'W' + child.order_id;
    for (const key of ['offlineTradeId','purchase_request','fuel_paid','fuel_refunded','stock_reserved','stock_released','splitChildIds','is_split']) delete child[key];
    return child;
  });
  Object.assign(item, { pay_status: '已拆分', is_split: 1, splitChildIds: children.map(x => x.order_id), splitAt: now() });
  member.warehouse.unshift(...children);
  (store.state.consignmentSplits ||= []).push({ parentOrderId: item.order_id, memberId: member.member_id,
    threshold, count, totalSalePrice: money(price), totalCost: item.pay_price, children: children.map(x => ({orderId:x.order_id,salePrice:x.sale_price,cost:x.pay_price})), at: now(), by: actor });
  return children;
}

export function splitExistingConsignments(store) {
  let count = 0;
  for (const member of store.state.users) for (const item of [...member.warehouse]) if (splitConsignment(store, member, item).length) count++;
  return count;
}

// A resale is a member-owned warehouse lot, never additional platform stock.
export const listedForSale = item => item.pay_status === '寄卖中' && Number(item.listing?.approvalStatus ?? 10) === 10;
export function consignmentProduct(store, seller, item) {
  const base = store.state.catalog.find(x => String(x.goods_id) === String(item.goods_id)) || {};
  const listing = item.listing || {};
  return { ...clone(base), goods_id: item.goods_id, order_id: item.order_id, product_id: 'consignment-' + item.order_id,
    source: 'consignment', goods_name: listing.goods_name ?? item.goods_name, goods_image: listing.goods_image ?? item.image,
    description: listing.description ?? base.description ?? '', category_id: listing.category_id ?? base.category_id ?? 0,
    goods_min_price: money(item.sale_price), goods_price: money(item.sale_price), approvalStatus: Number(listing.approvalStatus ?? 10),
    spec: [{ spec_sku_id: 'consignment-' + item.order_id, goods_price: money(item.sale_price), stock_num: 1 }],
    stock: Number(item.goods_num || 1), goods_sales: 0, member_name: seller.nickName, member_id: seller.member_id,
    status: listedForSale(item) ? '上架' : '下架', listed_day: item.listed_day, listing_revision: Number(item.listing_revision || 0),
    split_parent_order_id: item.autoSplitParentOrderId || null };
}

export function consignmentAdmin(store, route, p, actor, method) {
  const ok = (data, msg = '操作成功') => ({ code: 200, data, msg });
  const fail = msg => ({ code: 400, data: {}, msg });
  if (route === '/tea/products/round-prices' && method === 'PUT') {
    let count = 0;
    for (const seller of store.state.users) for (const item of seller.warehouse) {
      // Reserved and completed orders retain the amount agreed at purchase.
      if (item.pay_status !== '寄卖中' || item.pendingOfflineTradeId || !Number.isFinite(Number(item.sale_price))) continue;
      const price = money(Math.max(1,Math.round(Number(item.sale_price))));
      if (price === money(item.sale_price)) continue;
      const before = consignmentProduct(store,seller,item);
      item.sale_price = price; item.listing_revision = before.listing_revision + 1;
      (store.state.consignmentEdits ||= []).push({orderId:item.order_id,memberId:seller.member_id,before,after:consignmentProduct(store,seller,item),actor:actor.userName,at:now(),reason:'寄售价格四舍五入取整'});
      count++;
    }
    return ok({count},'未成交寄售价格已取整，成交及待收款订单保持原金额');
  }
  if (route === '/tea/products' && method === 'GET') {
    const keyword = String(p.keyword || p.goodsName || '').trim();
    let rows = [
      ...store.state.users.flatMap(s => s.warehouse.filter(w => w.pay_status === '寄卖中').map(w => consignmentProduct(store, s, w))),
      ...store.state.catalog.map(x => ({ ...clone(x), product_id: String(x.goods_id), source: 'platform', stock: Number(x.spec?.[0]?.stock_num || 0), status: Number(x.approvalStatus ?? 10) === 10 ? '上架' : '下架' }))
    ];
    rows = rows.filter(x => (!keyword || x.goods_name.includes(keyword)) && (!p.source || x.source === p.source));
    const ranges = { '1000-2000': [1000,2000,false], '2000-3000': [2000,3000,false], '3000-5000': [3000,5000,true] };
    if (p.priceRange) {
      if (!Object.hasOwn(ranges,p.priceRange)) return fail('请选择有效的售价范围');
      const [min,max,inclusive] = ranges[p.priceRange];
      rows = rows.filter(x => Number(x.goods_min_price) >= min && (inclusive ? Number(x.goods_min_price) <= max : Number(x.goods_min_price) < max));
    }
    const page = Math.max(1, Number(p.pageNum) || 1), size = Math.min(100, Math.max(1, Number(p.pageSize) || 10));
    return ok({ rows: rows.slice((page - 1) * size, page * size), total: rows.length });
  }
  const match = route.match(/^\/tea\/products\/consignment-(\d+)$/);
  if (!match) return;
  if (method !== 'PUT') return fail('寄售商品仅支持编辑及上下架，不能删除会员库存');
  const seller = store.state.users.find(s => s.warehouse.some(w => String(w.order_id) === match[1]));
  const item = seller?.warehouse.find(w => String(w.order_id) === match[1]);
  if (!item || item.pay_status !== '寄卖中') return fail('寄售商品已成交或状态已变更，请刷新商品列表');
  const before = consignmentProduct(store, seller, item);
  if (!Number.isInteger(p.listing_revision) || p.listing_revision !== before.listing_revision) return fail('寄售资料已更新，请刷新商品列表后重新操作');
  if ((p.goods_id !== undefined && String(p.goods_id) !== String(item.goods_id)) || (p.order_id !== undefined && String(p.order_id) !== match[1]) || (p.stock !== undefined && Number(p.stock) !== before.stock)) return fail('不能修改寄售商品归属、编号或库存数量');
  const next = { ...before, ...p };
  if (typeof next.goods_name !== 'string' || !next.goods_name.trim() || next.goods_name.length > 60 || /[<>\x00-\x1f]/.test(next.goods_name)) return fail('请输入60字以内商品名称');
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(next.goods_min_price)) || Number(next.goods_min_price) <= 0 || Number(next.goods_min_price) > 1000000) return fail('请输入有效寄售总价，最多两位小数');
  if (![10, 20].includes(Number(next.approvalStatus))) return fail('请选择上架或下架');
  if (!Number.isInteger(Number(next.category_id)) || (Number(next.category_id) !== 0 && !(store.state.content.categories || []).some(c => Number(c.category_id) === Number(next.category_id)))) return fail('请选择已配置的商品分类');
  if (typeof next.description !== 'string' || next.description.length > 5000 || /[<>]|(?:javascript|vbscript)\s*:/i.test(next.description)) return fail('商品描述仅支持5000字以内纯文本');
  if (typeof next.goods_image !== 'string' || next.goods_image.length > 2000 || !/^(?:\/(?!\/)|https?:\/\/)/i.test(next.goods_image) || /[<>\x00-\x1f]/.test(next.goods_image)) return fail('请输入有效图片地址');
  const roundedPrice = Math.round(Number(next.goods_min_price));
  if (roundedPrice < 1) return fail('寄售总价四舍五入后不能小于1元');
  item.sale_price = money(roundedPrice);
  item.listing = { goods_name: next.goods_name.trim(), goods_image: next.goods_image, description: next.description,
    category_id: Number(next.category_id), approvalStatus: Number(next.approvalStatus) };
  item.listing_revision = before.listing_revision + 1;
  store.state.consignmentEdits ||= [];
  store.state.consignmentEdits.push({ orderId: item.order_id, memberId: seller.member_id,
    before, after: consignmentProduct(store, seller, item), actor: actor.userName, at: now() });
  const children = splitConsignment(store,seller,item,actor.userName);
  return ok(children.length ? {split:true,products:children.map(child=>consignmentProduct(store,seller,child))} : consignmentProduct(store, seller, item), children.length ? `已按后台规则平均拆为${children.length}件，所属会员和总金额不变` : '寄售商品已保存，首页与抢购列表同步更新');
}
