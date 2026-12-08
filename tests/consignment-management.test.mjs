import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../server/store.mjs';
import { sharedAdmin, sharedH5 } from '../server/shared-api.mjs';
import { clock } from '../server/schedule.mjs';
import { confirmOffline } from './helpers/confirm-offline.mjs';

const at = (hm, day = '2026-10-09') => { clock.now = () => Date.parse(day + 'T' + hm + ':00+08:00'); };
function setup() {
  const state = { users: [], sessions: {}, nextId: 100, catalog: [], auctions: [], adminNotices: [], content: {} };
  const store = createMemoryStore(state, () => {}, 'shared');
  const admin = (path, p = {}, method = 'GET') => sharedAdmin(store, '/tea' + path, p, { userName: 'qa' }, method);
  const h5 = (path, p = {}, token = '', method = 'POST') => sharedH5(store, path, p, token, method);
  for (let i = 0; i < 2; i++) assert.equal(admin('/members', { phone: '1990000000' + i, nickName: '寄售会员' + i, password: '135790', payPassword: '246810' }, 'POST').code, 200);
  const users = state.users, tokens = users.map(u => h5('/member/accountLogin', { phone: u.phone, password: '135790' }).data.token);
  for (const u of users) { u.amount = '0.00'; u.e_card_number = '1000.00'; u.certification = { status: '已通过' }; }
  const product = admin('/products', { goods_name: '原始茶品', price: 100, stock: 10 }, 'POST').data;
  at('09:31');
  return { store, state, admin, h5, users, tokens, product };
}
function listed(f) {
  assert.equal(f.h5('/order/toAddOrder', { goods_id: f.product.goods_id }, f.tokens[0]).code, 1);
  confirmOffline(f); at('03:00', '2026-10-10');
  assert.equal(f.admin('/warehouse/consign-all', {}, 'PUT').data.items, 1);
  return f.users[0].warehouse[0];
}
const rowFor = (f, item) => f.admin('/products', { source: 'consignment' }).data.rows.find(x => x.order_id === item.order_id);
const edit = (f, item, changes) => f.admin('/products/consignment-' + item.order_id, { ...rowFor(f, item), ...changes }, 'PUT');
const home = f => f.h5('/category/getCategoryGoodsList', { marketplace: 1 }).data.list.data;

test('round existing resale prices once with audit while reserved and completed amounts stay immutable',()=>{
  const f=setup(),w=listed(f); w.sale_price='107.50';
  const reserved={...w,order_id:999,sale_price:'99.49',pendingOfflineTradeId:123},sold={...w,order_id:998,pay_status:'已售出',sale_price:'105.55'};
  f.users[0].warehouse.push(reserved,sold);
  assert.equal(f.admin('/products/round-prices',{},'PUT').data.count,1);
  assert.equal(w.sale_price,'108.00');assert.equal(w.pay_price,'100.00');assert.equal(w.listing_revision,1);
  assert.equal(reserved.sale_price,'99.49');assert.equal(sold.sale_price,'105.55');
  assert.equal(f.state.consignmentEdits.at(-1).reason,'寄售价格四舍五入取整');
  assert.equal(f.admin('/products/round-prices',{},'PUT').data.count,0);
});

test('admin forces settled inventory into resale without customer balance, password, window or duplicate fees', () => {
  const f = setup(); f.state.content.business.consignmentFeeRate = 10;
  f.h5('/order/toAddOrder', { goods_id: f.product.goods_id }, f.tokens[0]);
  assert.equal(f.admin('/warehouse/consign-all', {}, 'PUT').data.items, 0, 'unconfirmed receipts retain their established gate');
  confirmOffline(f); at('03:00');
  const result = f.admin('/warehouse/consign-all', {}, 'PUT');
  assert.equal(result.data.items, 1); assert.deepEqual(result.data.skipped, []);
  const u = f.users[0]; assert.equal(u.amount, '0.00'); assert.equal(u.warehouse[0].sale_price, '103.00');
  assert.equal(u.warehouse[0].listed_by, 'qa'); assert.equal(u.listingFees[0].total_fee, '0.00'); assert.equal(u.listingFees[0].waived, true);
  assert.equal(f.admin('/warehouse/consign-all', {}, 'PUT').data.items, 0); assert.equal(u.listingFees.length, 1);
});

test('product management lists real consignments with independent identities and immutable quantity', () => {
  const f = setup(), w = listed(f), original = structuredClone(f.state.catalog[0]);
  const row = rowFor(f, w); assert.equal(row.product_id, 'consignment-' + w.order_id); assert.equal(row.goods_min_price, '103.00');
  assert.equal(f.admin('/products').data.total, 2); assert.equal(f.admin('/products', { source: 'platform' }).data.total, 1);
  assert.equal(edit(f, w, { stock: 99 }).code, 400); assert.equal(edit(f, w, { goods_id: 9 }).code, 400);
  assert.equal(f.admin('/products/' + row.product_id, {}, 'DELETE').code, 400);
  assert.equal(edit(f, w, { goods_name: '今日寄售茶', goods_min_price: '107.00', description: '实际寄售说明' }).code, 200);
  assert.deepEqual(f.state.catalog[0], original, 'resale edits cannot rewrite platform stock or price');
  assert.equal(w.pay_price, '100.00', 'purchase cost stays historical'); assert.equal(f.state.consignmentEdits.length, 1);
  assert.equal(f.state.consignmentEdits[0].before.goods_min_price, '103.00'); assert.equal(f.state.consignmentEdits[0].after.goods_min_price, '107.00');
});

test('homepage, detail and actual purchase use the same current resale price and source lot', () => {
  const f = setup(), w = listed(f); edit(f, w, { goods_min_price: '107.25', goods_name: '今日寄售茶' });
  assert.equal(home(f)[0].goods_min_price, '107.00'); assert.equal(home(f)[0].order_id, w.order_id);
  assert.equal(home(f).filter(x => x.goods_id === w.goods_id).length, 1, 'do not advertise the original catalog price beside the resale');
  assert.equal(home(f)[0].member_name, undefined, 'public rows never expose the admin owner record');
  assert.equal(home(f)[0].spec[0].goods_price, '107.00', 'legacy spec-based cards must display the same resale price');
  assert.equal(home(f)[0].spec[0].stock_num, 1, 'one consignment lot cannot advertise platform stock');
  assert.equal(f.h5('/category/getCategoryGoodsList').data.list.data[0].goods_min_price, '100.00', 'ordinary catalog reads retain platform semantics');
  at('09:31', '2026-10-12');
  const detail = f.h5('/goods/getLootDetails', { goods_id: w.goods_id, order_id: w.order_id });
  assert.equal(detail.data.goods_price, '107.00'); assert.equal(detail.data.time_info.stock_num, 1);
  const quote = f.h5('/order/getServiceCharge', { type: 1, goods_id: w.goods_id, order_id: w.order_id }, f.tokens[1]);
  assert.equal(quote.data.e_price, '2.14'); assert.equal(quote.data.member_amount, '1000.00');
  assert.equal(f.h5('/order/toAddOrder', { order_id: w.order_id, total_price: '103.00' }, f.tokens[1]).code, 0, 'a stale displayed price cannot silently purchase at a higher price');
  const buy = f.h5('/order/toAddOrder', { order_id: w.order_id, goods_id: w.goods_id }, f.tokens[1]); assert.equal(buy.code, 1);
  assert.equal(f.users[1].warehouse[0].pay_price, '107.00'); assert.equal(f.users[1].warehouse[0].goods_name, '今日寄售茶');
  assert.equal(f.users[1].warehouse[0].listing, undefined, 'buyer does not inherit seller listing controls');
  assert.equal(edit(f, w, { goods_min_price: '999.00' }).code, 400, 'sold or reserved lots cannot be edited');
});

test('admin down/up controls every sale endpoint and stale clients cannot purchase hidden lots', () => {
  const f = setup(), w = listed(f); assert.equal(edit(f, w, { approvalStatus: 20 }).code, 200);
  assert(!home(f).some(x => x.order_id === w.order_id)); assert.equal(f.h5('/market/list').data.length, 0);
  for (const route of ['/goods/getLootDetails','/goods/getPurchaseNum','/goods/getIsAuction']) assert.equal(f.h5(route, { goods_id: w.goods_id, order_id: w.order_id }).code, 0);
  at('09:31', '2026-10-12'); const fuel = f.users[1].e_card_number;
  assert.equal(f.h5('/order/toAddOrder', { order_id: w.order_id }, f.tokens[1]).code, 0);
  assert.equal(f.h5('/market/buy', { order_id: w.order_id, request_id: 'hidden-lot-001' }, f.tokens[1]).code, 0);
  assert.equal(f.users[1].e_card_number, fuel); assert.equal(rowFor(f, w).status, '下架');
  assert.equal(f.admin('/warehouse/consign-all', {}, 'PUT').data.items, 0, 'bulk force does not reopen intentionally hidden lots');
  assert.equal(edit(f, w, { approvalStatus: 10 }).code, 200); assert(home(f).some(x => x.order_id === w.order_id));
  assert.equal(f.h5('/order/toAddOrder', { order_id: w.order_id }, f.tokens[1]).code, 1);
});

test('customer withdrawal API is disabled while inventory and fees remain unchanged', () => {
  const f = setup(), w = listed(f), before = JSON.stringify(f.state);
  assert.equal(f.h5('/warehouse/cancelListing', { order_id: w.order_id }, f.tokens[0]).code, 0);
  assert.equal(JSON.stringify(f.state), before);
});

test('a new completed sale and resale updates homepage price from the latest actual purchase cost', () => {
  const f = setup(), first = listed(f); at('09:31', '2026-10-12');
  assert.equal(f.h5('/order/toAddOrder', { order_id: first.order_id }, f.tokens[1]).code, 1);
  confirmOffline(f); at('03:00', '2026-10-13');
  assert.equal(f.admin('/warehouse/consign-all', {}, 'PUT').data.items, 1);
  assert.equal(home(f)[0].goods_min_price, '106.00'); assert.equal(home(f)[0].order_id, f.users[1].warehouse[0].order_id);
  assert.notEqual(home(f)[0].order_id, first.order_id); assert.equal(f.users[0].warehouse[0].sold_price, '103.00');
});

test('invalid consignment price/status/content never changes the real lot', () => {
  const f = setup(), w = listed(f), before = JSON.stringify(w);
  for (const changes of [{ goods_min_price: '-1' }, { goods_min_price: '1.234' }, { goods_min_price: 0 }, { approvalStatus: 99 }, { goods_image: 'javascript:alert(1)' }, { description: '<script>bad</script>' }]) assert.equal(edit(f, w, changes).code, 400);
  assert.equal(JSON.stringify(w), before);
});

test('a stale admin edit cannot restore an earlier resale price or overwrite a newer listing', () => {
  const f = setup(), w = listed(f), stale = rowFor(f, w);
  assert.equal(edit(f, w, { goods_min_price: '120.00', goods_name: '更新后的茶品' }).code, 200);
  const before = JSON.stringify(w), auditCount = f.state.consignmentEdits.length;
  const result = f.admin('/products/' + stale.product_id, { ...stale, approvalStatus: 20 }, 'PUT');
  assert.equal(result.code, 400, 'an older table or edit dialog must require refresh');
  assert.equal(JSON.stringify(w), before);
  assert.equal(f.state.consignmentEdits.length, auditCount);
  const current = rowFor(f, w);
  assert.equal(f.admin('/products/' + current.product_id, { listing_revision: current.listing_revision, approvalStatus: 20 }, 'PUT').code, 200);
  assert.equal(w.sale_price, '120.00'); assert.equal(w.listing.goods_name, '更新后的茶品');
  assert.equal(f.admin('/products/' + current.product_id, { ...current, goods_min_price: '130.00' }, 'PUT').code, 400, 'a status change also invalidates previously opened edit dialogs');
});

test('consignment fuel charge and cancellation refund both reference the buyer order and only happen once', () => {
  const f = setup(), source = listed(f); at('09:31', '2026-10-12');
  const params = { order_id: source.order_id, request_id: 'resale-ledger-retry-1' };
  const bought = f.h5('/order/toAddOrder', params, f.tokens[1]); assert.equal(bought.code, 1);
  const buyer = f.users[1], charge = buyer.ledger.find(x => x.remark === '抢购燃料费');
  assert.equal(charge.order_id, bought.data.order_id, 'fuel ledger must reference the buyer purchase, not the seller source lot');
  assert.notEqual(charge.order_id, source.order_id); assert.equal(charge.amount, '-2.06');
  at('09:37', '2026-10-12');
  assert.equal(f.h5('/order/toAddOrder', params, f.tokens[1]).data.order_id, bought.data.order_id, 'lost response can be recovered after closing');
  assert.equal(buyer.ledger.filter(x => x.remark === '抢购燃料费').length, 1);
  at('09:32', '2026-10-12');
  assert.equal(f.h5('/order/cancel_grab', { order_id: bought.data.order_id }, f.tokens[1]).code, 1);
  const refunds = buyer.ledger.filter(x => x.remark === '取消抢购退回燃料费');
  assert.equal(refunds.length, 1); assert.equal(refunds[0].order_id, charge.order_id); assert.equal(refunds[0].amount, '2.06');
  assert.equal(buyer.e_card_number, '1000.00');
  assert.equal(f.h5('/order/toAddOrder', params, f.tokens[1]).code, 0);
  f.h5('/order/cancel_grab', { order_id: bought.data.order_id }, f.tokens[1]);
  assert.equal(buyer.ledger.filter(x => x.remark === '取消抢购退回燃料费').length, 1);
});
