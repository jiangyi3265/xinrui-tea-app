// Daily grab (抢购) and consignment (寄售) rules: time windows, per-session
// limit, fuel fee (燃料费 = e_card_number) and the derived seller profit
// (我的利润 = score).  Registered from workflows.mjs; no route here reads state
// that another route could leave half-written, because the engine commits a
// request atomically or not at all.
import crypto from 'node:crypto';
import { ok, fail, money, now, entry, clone, paginate, makeWarehouse, catalog, publicCatalog, isPublished } from './demo/data.mjs';
import { ensureAuctions } from './demo/auction.mjs';
import { clock, phase, memberGrabPhase, dayKey, cents, fuelFee, profitRulesValid, upliftPrice, lootTime, grabClosedReason, sessionIdOf, grabAreaId, grabSelectionId, grabLimitOf, purchaseSessionAllowed } from './schedule.mjs';
import { recordOfflineTrade, offlineTradeProblem } from './offline-settlement.mjs';
import { listedForSale, consignmentProduct, splitConsignment } from './consignments.mjs';

export const GRAB_SESSION_ID = 'grab';
const requestValid = p => /^[A-Za-z0-9_-]{8,80}$/.test(String(p.request_id || ''));
const zh = n => ({ 1: '一', 2: '两', 3: '三', 4: '四', 5: '五' })[n] || String(n);
const stockOf = product => Number(product.spec?.[0]?.stock_num || 0);
const maskName = name => String(name || '').slice(0, 1) + '**';

function biddingGoods(store) {
  return new Set(ensureAuctions(store).filter(a => ['scheduled', 'running'].includes(a.status)).map(a => String(a.goodsId)));
}

function unavailablePlatformProduct(product, bidding) {
  return !isPublished(product) || stockOf(product) < 1 || bidding.has(String(product.goods_id));
}

const platformListings = new WeakMap();
function platformEntries(store) {
  const snapshot = store.readSnapshot;
  if (store.mode === 'shared' && Array.isArray(snapshot?.catalog) && !snapshot.auctions?.length) {
    // Without auctions there are no time-dependent stock reservations to
    // release. Every change to published status or stock replaces the catalog.
    let entries = platformListings.get(snapshot.catalog);
    if (!entries) {
      entries = snapshot.catalog.filter(p => isPublished(p) && stockOf(p) >= 1).map(product => ({product}));
      platformListings.set(snapshot.catalog, entries);
    }
    return entries;
  }
  const bidding = biddingGoods(store);
  return catalog(store).filter(product => !unavailablePlatformProduct(product,bidding)).map(product => ({product}));
}

// Only immutable SQL snapshots may share indexes. A changed warehouse gets a
// new array at commit. Mutable stores and write handlers always use live rows.
const warehouseIndexes = new WeakMap();
const memberLotIndexes = new WeakMap();

function listedIndices(warehouse, immutable) {
  let indices = immutable && warehouseIndexes.get(warehouse);
  if (indices) return indices;
  indices = [];
  for (let i = 0; i < warehouse.length; i++) {
    if (listedForSale(warehouse[i])) indices.push(i);
  }
  if (immutable) warehouseIndexes.set(warehouse, indices);
  return indices;
}

function listedLots(store) {
  const immutable = !!store.readSnapshot;
  const users = (store.readSnapshot || store.state).users;
  let lots = immutable && memberLotIndexes.get(users);
  if (lots) return lots;
  lots = [];
  for (let sellerIndex = 0; sellerIndex < users.length; sellerIndex++) {
    const warehouse = users[sellerIndex].warehouse;
    if (!warehouse) continue;
    for (const itemIndex of listedIndices(warehouse, immutable)) {
      const item = warehouse[itemIndex];
      lots.push({sellerIndex, itemIndex, goodsId:item.goods_id, orderId:item.order_id, category:item.listing?.category_id});
    }
  }
  lots.sort((a,b) => Number(Boolean(b.orderId)) - Number(Boolean(a.orderId)) || Number(b.orderId || 0) - Number(a.orderId || 0));
  if (immutable) memberLotIndexes.set(users, lots);
  return lots;
}

// Only the public product fields depend solely on the immutable listing and
// catalog. Ownership and the seller's current display name are request-specific.
const publicLotsByCatalog = new WeakMap();
function publicLot(store, seller, item) {
  const { member_name, member_id, ...product } = consignmentProduct(store, seller, item);
  return { ...product, image:product.goods_image, goods_min_price:item.sale_price, goods_price:item.sale_price,
    goods_no:'W' + item.order_id, pay_status:'寄卖中', is_order:0, order_id:item.order_id };
}

function lotCard(store, lot, viewer) {
  const snapshot = store.readSnapshot;
  const source = Array.isArray(snapshot?.catalog) ? snapshot : store.state;
  const seller = source.users[lot.sellerIndex];
  const item = seller.warehouse[lot.itemIndex];
  let card;
  if (source === snapshot) {
    let cards = publicLotsByCatalog.get(source.catalog);
    if (!cards) publicLotsByCatalog.set(source.catalog, cards = new WeakMap());
    if (!cards.has(item)) cards.set(item, publicLot({state:source},seller,item));
    // Old and new callers can edit their response without changing a later read.
    card = clone(cards.get(item));
  } else {
    card = publicLot(store,seller,item);
  }
  card.consignment_member_name = maskName(seller.nickName);
  card.is_own = seller.member_id === viewer?.member_id;
  return card;
}

function grabEntries(store) {
  const platform = platformEntries(store);
  const lots = listedLots(store);
  // Legacy lots without an order number follow platform goods in the stable ordering.
  const firstUnnumbered = lots.findIndex(lot => !lot.orderId);
  if (firstUnnumbered < 0) return lots.concat(platform);
  return [...lots.slice(0,firstUnnumbered), ...platform, ...lots.slice(firstUnnumbered)];
}

function grabCard(store, entry, viewer) {
  if (!entry.product) return lotCard(store, entry, viewer);
  const product = entry.product;
  return { ...clone(product), goods_price:product.goods_min_price, image:product.goods_image, goods_no:'TEA-' + product.goods_id,
    consignment_member_name:'平台', pay_status:'待抢购', is_order:0, order_id:0, is_own:false };
}

export function grabPool(store, viewer) {
  return grabEntries(store).map(entry => grabCard(store, entry, viewer));
}

export function marketplacePage(store, products, p) {
  const lots = listedLots(store).filter(lot => Number(lot.orderId) > 0);
  const consignedIds = new Set(lots.map(lot => String(lot.goodsId)));
  const category = Number(p.category_id);
  const categories = new Map();
  if (category) {
    for (const product of catalog(store)) {
      const id = String(product.goods_id);
      if (!categories.has(id)) categories.set(id,product.category_id);
    }
  }
  const entries = category ? lots.filter(lot => Number(lot.category ?? categories.get(String(lot.goodsId)) ?? 0) === category) : lots;
  for (const product of products) {
    if (!consignedIds.has(String(product.goods_id)) && (!category || Number(product.category_id) === category)) entries.push({product});
  }
  const page = String(p.homepage) === '1' ? paginate(entries.slice(0,12),{page:1,limit:12}) : paginate(entries,p);
  page.data = page.data.map(entry => entry.product || lotCard(store,entry));
  return page;
}

function grabTime(store, user, rules) {
  const hasGoods = platformEntries(store).length > 0 ||
    (store.readSnapshot ? listedLots(store).length > 0 : store.state.users.some(seller => seller.warehouse?.some(listedForSale)));
  return lootTime(rules, !hasGoods, clock.now(), user);
}

export function grabSession(store, user, rules) {
  const time = grabTime(store,user,rules);
  return {
    status: time.status, name: grabAreaId(rules.grabSessionId || 'default'), srot: 0, auction_id: grabAreaId(rules.grabSessionId || 'default'),
    time_list: {
      specialarea_id: grabAreaId(rules.grabSessionId || 'default'), session_id:rules.grabSessionId || 'default', is_subscribe: 0, is_introduction_order: 0, is_ordinary_order: 0,
      title: { ordinary_title_main: rules.grabSessionName || '抢购', ordinary_title: rules.grabSessionName || '每日抢购', introduction_title: '' },
      images: { ordinary_images: '', introduction_images: '' },
      time,
    },
  };
}

export function grabGoodsList(store, user, rules, p) {
  if (String(p.time_only) === '1') return ok({time_info:grabTime(store,user,rules)});
  const entries = grabEntries(store);
  const list = paginate(entries,p);
  list.data = list.data.map(entry => grabCard(store,entry,user));
  return ok({ time_info: lootTime(rules, entries.length === 0, clock.now(), user), list });
}

function identityProblem(u) {
  const status = u.certification?.status;
  if (status === '已通过') return '';
  return status === '待审核' ? '身份资料待人工审核，通过后才能抢购' : '请提交身份资料供人工核验';
}

function grabGate(store, u, r) {
  if (!profitRulesValid(r)) return '燃料费比例不能超过寄售上浮比例，请联系管理员检查业务规则';
  if (!purchaseSessionAllowed(r)) return '历史场次仅可查询和结算，请返回当前抢购会场';
  if (r.invalidGrabSession) return '抢购场次不存在，请刷新场次列表';
  if (u.status === '1') return '账号已被暂停使用，请联系管理员';
  const identity = identityProblem(u);
  if (identity) return identity;
  const ts = clock.now(), ph = memberGrabPhase(r, u, ts), opens = lootTime(r, false, ts, u).start_end_time;
  if (ph === 'closed') return grabClosedReason(r, ts);
  if (ph === 'before') return `未到抢购时间，今日 ${opens} 开始`;
  if (ph === 'after') return r.emergencyReopen ? '今日补开抢购已结束，请返回抢购列表' : `今日抢购已结束（已闭馆），请明日 ${r.grabStart} 再来`;
  const today = dayKey(ts);
  const got = u.warehouse.filter(w => w.grab_day === today && w.pay_status !== '已取消' && !w.autoSplitParentOrderId && (!(r.emergencyReopen && r.quotaMode === 'independent') || sessionIdOf(w) === r.grabSessionId)).length;
  const limit = grabLimitOf(u, r);
  if (limit === 0) return '该会员暂未开放抢购，请联系管理员';
  if (got >= limit) return `每人每次只能抢${zh(limit)}单`;
  return '';
}

const fuelProblem = (u, price, r) => cents(u.e_card_number) < cents(fuelFee(price, r))
  ? `燃料费余额不足，本单需 ${money(fuelFee(price, r))} 元，请联系上家充值后再抢购` : '';
function chargeFuel(store, u, price, r, orderId) {
  const fee = fuelFee(price, r);
  if (fee > 0) entry(store, u, 'e_card_number', -fee, '抢购燃料费', orderId);
  return fee;
}

function grabConsigned(ctx, store, u, p, seller, item, r) {
  // Reserve the real sale now. Offline evidence and administrator confirmation
  // complete its settlement later; fuel is an independent ledger entry.
  const price = item.sale_price;
  if (item.pay_price == null || item.pay_price === '' || !Number.isSafeInteger(cents(item.pay_price)) || cents(item.pay_price) < 0) return fail('寄售商品原购入金额异常，请联系管理员核对');
  if (p.total_price !== undefined && cents(p.total_price) !== cents(price)) return fail('寄售价已更新，请刷新商品详情后重新抢购');
  const short = fuelProblem(u, price, r);
  if (short) return fail(short);
  const purchaseId = store.id();
  const fuel = chargeFuel(store, u, price, r, purchaseId);
  const sale = consignmentProduct(store, seller, item);
  const purchased = { ...clone(item), goods_name: sale.goods_name, image: sale.goods_image, order_id: purchaseId, member_id: u.member_id, pay_status: '待支付', pay_price: price,
    goods_price: money(Number(price) / Number(item.goods_num || 1)), is_consignment: 0, side: 0, purchase_request: p.request_id || undefined,
    source_order_id: item.order_id, grab_day: dayKey(clock.now()), grab_session_id:r.grabSessionId, fuel_paid: money(fuel), create_time: now() };
  purchased.order_no = 'W' + purchased.order_id; delete purchased.sale_price; delete purchased.listed_day;
  for (const key of ['autoSplitParentOrderId','autoSplitRootOrderId','autoSplitPrice','splitOwnerId','splitPart','splitChildIds','splitAt','is_split']) delete purchased[key];
  for (const key of ['listing','listing_revision','listed_by','listing_method','buyer_id','soldAt','sold_day','sold_price','pay_time','pendingOfflineTradeId','fuel_refunded','stock_reserved','stock_released','delivery_order_id']) delete purchased[key];
  u.warehouse.unshift(purchased);
  recordOfflineTrade(store, u, purchased, seller, item, r);
  ctx.notify(store, seller, '寄卖订单待结算', item.goods_name + ' 已被抢购，待场次结束后线下结算，后台确认收款后记入利润。');
  return ok({ order_id: purchased.order_id, stockRemaining: 0, session_id:r.grabSessionId }, '抢购成功，待场次结束后完成线下结算');
}

function grabPlatform(store, u, p, r) {
  const bidding = biddingGoods(store);
  let product;
  if (p.goods_id !== undefined && p.goods_id !== '' && p.goods_id !== null) {
    product = store.state.catalog.find(x => String(x.goods_id) === String(p.goods_id));
    if (!product || !isPublished(product)) return fail('商品不存在或已下架');
    if (bidding.has(String(product.goods_id))) return fail('竞价商品请通过出价参与');
  } else {
    const candidates = publicCatalog(store).filter(x => stockOf(x) >= 1 && !bidding.has(String(x.goods_id)));
    if (!candidates.length) return fail('当前没有可抢购的商品');
    product = candidates[crypto.randomInt(candidates.length)];
  }
  if (stockOf(product) < 1) return fail('库存不足，已被抢完');
  const short = fuelProblem(u, product.goods_min_price, r);
  if (short) return fail(short);
  const goods = makeWarehouse(store.id(), product);
  const fuel = chargeFuel(store, u, goods.pay_price, r, goods.order_id);
  Object.assign(goods, { member_id: u.member_id, stock_reserved: 1, grab_day: dayKey(clock.now()), grab_session_id:r.grabSessionId, fuel_paid: money(fuel), purchase_request: p.request_id || undefined });
  product.spec[0].stock_num -= 1;
  u.warehouse.unshift(goods);
  recordOfflineTrade(store, u, goods, null, null, r);
  return ok({ order_id: goods.order_id, stockRemaining: product.spec[0].stock_num, session_id:r.grabSessionId }, '抢购成功，待场次结束后完成线下结算');
}

// Single entry for both ways of grabbing: platform stock and consigned items.
export function grab(ctx, store, u, p) {
  if (p.request_id) {
    if (!requestValid(p)) return fail('请求编号不合法');
    const previous = u.warehouse.find(item => item.purchase_request === p.request_id);
    if(previous && p.session_id && sessionIdOf(previous)!==grabSelectionId(p.session_id))return fail('同一请求编号不能用于不同抢购场次');
    if (previous?.pay_status === '已取消') return fail('该请求对应的订单已取消，请重新发起抢购');
    if (previous) return (p.order_id ? String(previous.source_order_id) === String(p.order_id) : !previous.source_order_id && (p.goods_id == null || String(previous.goods_id) === String(p.goods_id))) ? ok({ order_id: previous.order_id, session_id:sessionIdOf(previous) }, '订单已存在，未重复抢购') : fail('同一请求编号不能用于不同商品');
  }
  const r = ctx.rules(store.state,p.session_id || p.specialarea_id,clock.now(),u), problem = grabGate(store, u, r);
  if (problem) return fail(problem);
  const seller = p.order_id ? store.state.users.find(s => s.warehouse.some(w => String(w.order_id) === String(p.order_id) && listedForSale(w))) : null;
  const item = seller?.warehouse.find(w => String(w.order_id) === String(p.order_id));
  const settlementProblem = offlineTradeProblem(store, u, seller, r);
  if (settlementProblem) return fail(settlementProblem);
  if (p.order_id && !item) return fail('寄售商品已被抢购或不再出售');
  if (item) {
    if (seller.member_id === u.member_id) return fail('不能抢购自己寄售的商品');
    return grabConsigned(ctx, store, u, p, seller, item, r);
  }
  return grabPlatform(store, u, p, r);
}

export function cancelGrab(store, u, goods) {
  if (goods.fuel_paid && !goods.fuel_refunded && Number(goods.fuel_paid) > 0) {
    entry(store, u, 'e_card_number', Number(goods.fuel_paid), '取消抢购退回燃料费', goods.order_id);
    goods.fuel_refunded = true;
  }
}

// ---- consignment -------------------------------------------------------

export function consignWindowProblem(r) {
  const ph = phase(r, 'consign');
  if (ph === 'open') return '';
  return ph === 'before' ? `未到寄售时间，今日 ${r.consignStart}—${r.consignEnd} 开放寄售` : `今日寄售已结束，请明日 ${r.consignStart}—${r.consignEnd} 再来`;
}

export const defaultSalePrice = (warehouse, r) => money(upliftPrice(warehouse.pay_price, r));
export const consignable = w => w.pay_status === '结算完毕' && !w.is_delivery && !w.is_consignment && (!w.offlineTradeId || w.settlement_state === 'settled');

export function listItem(store, u, warehouse, salePrice, r, adminActor) {
  salePrice = Math.round(Number(salePrice));
  if (!Number.isFinite(salePrice) || salePrice < 1) return '寄售总价四舍五入后不能小于1元';
  const fee = adminActor ? 0 : Number(money(Number(warehouse.pay_price) * r.consignmentFeeRate / 100));
  if (cents(u.amount) < cents(fee)) return '余额不足以支付寄卖服务费';
  if (fee) entry(store, u, 'amount', -fee, '寄卖服务费', warehouse.order_id);
  Object.assign(warehouse, { sale_price: money(salePrice), is_consignment: 1, side: 1, pay_status: '寄卖中', listed_day: dayKey(clock.now()) });
  if (adminActor) Object.assign(warehouse, { listing_method: 'admin', listed_by: adminActor.userName });
  u.listingFees.unshift({ voucher_id: store.id(), order_id: warehouse.order_id, goods_name: warehouse.goods_name, total_fee: money(fee), amount_deduct: money(fee),
    cash_amount: '0.00', status: 2, status_text: '已通过', create_time: now(), ...(adminActor ? { waived: true, waived_by: adminActor.userName, remark: '管理员强制转寄售，免会员服务费' } : {}) });
  splitConsignment(store,u,warehouse,adminActor?.userName || u.nickName);
  return '';
}

// One click: list every settled item of the member at the default +3% price.
export function consignAll(store, u, r, date, sessionId) {
  let count = 0;
  for (const w of u.warehouse.filter(item => consignable(item) && (!date || item.grab_day === date && (!sessionId || sessionIdOf(item) === sessionId)))) {
    const problem = listItem(store, u, w, defaultSalePrice(w, r), r);
    if (problem) return { count, problem };
    count += 1;
  }
  return { count, problem: '' };
}

// Admin: put every member's settled inventory on consignment at once.
export function consignEveryone(store, r, actor) {
  let items = 0; const members = new Set(); const skipped = [];
  for (const u of store.state.users) {
    for (const w of u.warehouse.filter(consignable)) {
      const problem = listItem(store, u, w, defaultSalePrice(w, r), r, actor);
      if (problem) { skipped.push({ memberId: u.member_id, nickName: u.nickName, reason: problem }); break; }
      items += 1; members.add(u.member_id);
    }
  }
  return { items, members: members.size, skipped };
}
