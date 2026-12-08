import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../server/store.mjs';
import { sharedAdmin, sharedH5 } from '../server/shared-api.mjs';
import { clock, memberGrabWindow, scheduleDefaults, lootTime } from '../server/schedule.mjs';

const originalClock = clock.now;
after(() => { clock.now = originalClock; });
const at = value => { clock.now = () => Date.parse(value + '+08:00'); };
function setup(count = 2) {
  const state = { users: [], sessions: {}, nextId: 100, catalog: [], auctions: [], auctionBids: [], adminNotices: [], content: { business: { grabSaturday: true, grabSunday: true } } };
  const store = createMemoryStore(state, () => {}, 'shared');
  const admin = (route, params = {}, method = 'GET') => sharedAdmin(store, '/tea' + route, params, { userName: 'qa', userId: 1 }, method);
  const h5 = (route, params = {}, token = '', method = 'POST') => sharedH5(store, route, params, token, method);
  for (let i = 0; i < count; i++) admin('/members', { phone: '1990000000' + i, nickName: '会员' + i, password: '135790', payPassword: '246810' }, 'POST');
  const tokens = state.users.map(user => store.login(user));
  for (const user of state.users) { user.e_card_number = '1000.00'; user.certification = { status: '已通过' }; }
  at('2026-10-04T09:20:00');
  return { state, store, admin, h5, tokens, users: state.users };
}

test('only the administrative advance action writes an integer 0–10; defaults and member reads are consistent', () => {
  const { users, tokens, admin, h5 } = setup();
  delete users[0].advanceMinutes;
  assert.equal(admin('/members').data.rows[0].advanceMinutes, 0);
  assert.equal(h5('/member/getMemberDetails', {}, tokens[0]).data.advanceMinutes, 0);
  for (const value of [-1, 11, 0.5, '5', null, true, undefined, NaN]) {
    assert.equal(admin('/members/' + users[0].member_id, { action: 'setAdvanceMinutes', advanceMinutes: value }, 'PUT').code, 400);
    assert.equal(users[0].advanceMinutes, undefined);
  }
  for (const value of [0, 1, 10]) {
    assert.equal(admin('/members/' + users[0].member_id, { action: 'setAdvanceMinutes', advanceMinutes: value }, 'PUT').data.advanceMinutes, value);
    assert.equal(h5('/member/getMemberDetails', {}, tokens[0]).data.advanceMinutes, value);
  }
  assert.equal(admin('/members').data.rows[0].advanceMinutes, 10);
  assert.equal(users[1].advanceMinutes, 0);
  assert.equal(h5('/member/editMember', { advanceMinutes: 10 }, tokens[1]).code, 0);
  assert.equal(users[1].advanceMinutes, 0, 'profile edits cannot grant early entry');
  assert.notEqual(h5('/tea/members/' + users[1].member_id, { action: 'setAdvanceMinutes', advanceMinutes: 10, actor: { userId: 1 } }, tokens[1], 'PUT').code, 1);
  assert.equal(users[1].advanceMinutes, 0);
  assert.equal(admin('/members/999999', { action: 'setAdvanceMinutes', advanceMinutes: 10 }, 'PUT').code, 400);
  assert.equal(h5('/member/registerAnAccount', { phone: '19900000009', password: '135790', advanceMinutes: 10 }).code, 1);
  assert.equal(users.at(-1).advanceMinutes, 0, 'registration cannot grant early entry');
});

test('per-member gate, scene, goods countdown and close_consignment agree; forged parameters have no effect', () => {
  const { users, tokens, admin, h5 } = setup();
  const goodsId = admin('/products', { goods_name: '时间验收茶', price: 100, stock: 10 }, 'POST').data.goods_id;
  admin('/members/' + users[0].member_id, { action: 'setAdvanceMinutes', advanceMinutes: 5 }, 'PUT');
  at('2026-10-04T09:24:59');
  const params = { specialarea_id: 'grab', advanceMinutes: 10, member_id: users[0].member_id };
  assert.equal(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).code, 0);
  assert.equal(h5('/goods/getLootList', {}, tokens[0]).data.list[0].time_list.time.time, 1);
  at('2026-10-04T09:25:00');
  const scene = h5('/goods/getLootList', {}, tokens[0]).data.list[0].time_list.time;
  assert.equal(scene.start_end_time, '09:25');
  assert.equal(scene.time, 600);
  assert.deepEqual(h5('/loodgoods/getCategoryGoodsList', params, tokens[0]).data.time_info, scene);
  assert.equal(h5('/index/close_consignment', {}, tokens[0]).data.value, 10);
  for (const token of [tokens[1], '']) {
    assert.equal(h5('/goods/getLootList', params, token).data.list[0].time_list.time.start_end_time, '09:30');
    assert.equal(h5('/index/close_consignment', params, token).data.value, 10);
    assert.notEqual(h5('/order/toAddOrder', { ...params, goods_id: goodsId }, token).code, 1);
  }
  for (let i = 0; i < 2; i++) assert.equal(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).code, 1);
  at('2026-10-04T09:30:00');
  assert.match(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).msg, /只能抢两单/);
  at('2026-10-04T09:35:01');
  assert.equal(h5('/index/close_consignment', {}, tokens[0]).data.value, 20);
  assert.equal(h5('/goods/getLootList', {}, tokens[0]).data.list[0].time_list.time.status, 20);
  assert.match(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).msg, /已闭馆/);
  at('2026-10-05T09:25:00');
  assert.equal(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).code, 1);
  assert.equal(users[0].warehouse[0].grab_day, '2026-10-05');
});

test('early opening never reaches the previous Beijing day and daily limits reset at midnight across a year boundary', () => {
  const { users, tokens, admin, h5, state } = setup(1);
  const rules = { ...scheduleDefaults, grabStart: '00:05', grabEnd: '00:10' };
  state.content.business = rules;
  admin('/members/' + users[0].member_id, { action: 'setAdvanceMinutes', advanceMinutes: 10 }, 'PUT');
  const goodsId = admin('/products', { goods_name: '跨日验收茶', price: 100, stock: 5 }, 'POST').data.goods_id;
  users[0].warehouse.push(...[1, 2].map(id => ({ order_id: id, grab_day: '2026-12-31', pay_status: '待支付' })));
  at('2026-12-31T23:59:59');
  assert.equal(h5('/index/close_consignment', {}, tokens[0]).data.value, 20);
  assert.equal(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).code, 0);
  at('2027-01-01T00:00:00');
  const window = memberGrabWindow(rules, users[0]);
  assert.equal(window.start, Date.parse('2027-01-01T00:00:00+08:00'));
  assert.equal(window.end, Date.parse('2027-01-01T00:10:00+08:00'));
  assert.equal(lootTime(rules, false, clock.now(), users[0]).start_end_time, '00:00');
  assert.equal(h5('/order/toAddOrder', { goods_id: goodsId }, tokens[0]).code, 1);
  assert.equal(users[0].warehouse[0].grab_day, '2027-01-01');
});

test('warehouse sides are scoped to the signed-in member and the current Beijing day; old callers retain all records', () => {
  const { users, tokens, h5 } = setup();
  const item = (id, day, status) => ({ order_id: id, grab_day: day, pay_status: status });
  users[0].warehouse = [item(1, '2026-10-04', '待支付'), item(2, '2026-10-04', '结算完毕'), item(3, '2026-10-03', '结算完毕'), item(4, '2026-10-04', '已取消'), item(5, '2026-10-04', '寄卖中'), item(6, '2026-10-03', '已售出'), item(7, '2026-10-04', '已拆分')];
  users[1].warehouse = [item(8, '2026-10-04', '结算完毕')];
  const list = params => h5('/warehouse/list', params, tokens[0]);
  assert.deepEqual(list({ side: 'buyer', date: '2026-10-03', member_id: users[1].member_id }).data.map(x => x.order_id), [1, 2]);
  const snapshot = JSON.stringify(users[0].warehouse);
  assert.deepEqual(list({ side: 'seller' }).data.map(x => x.order_id), [5]);
  assert.equal(list({}).data.length, 7);
  assert.equal(JSON.stringify(users[0].warehouse), snapshot, 'hiding sold goods must preserve sale and reconciliation history');
  assert.equal(list({ side: 'other' }).code, 0);
  assert.equal(h5('/warehouse/list', { side: 'buyer' }).code, -500);
  at('2026-10-05T00:00:00');
  assert.deepEqual(list({ side: 'buyer' }).data, []);
});

test('fans show only direct invitations and their performance, mask phones and never mutate relationships', () => {
  const { users, tokens, h5, state } = setup(5);
  const [root, direct, indirect, third, outsider] = users;
  direct.parentId = root.member_id; indirect.parentId = direct.member_id; third.parentId = indirect.member_id;
  direct.headimg = '/h5/direct.png'; direct.create_time = '2026-10-01 10:30:00';
  const order = (price, overrides = {}) => ({ pay_price: price, receipt_status: { value: 20 }, pay_type: { value: 2 }, ...overrides });
  direct.orders = [order('100.01'), order('500.00', { warehouse_order_id: 90 }), order('20.00', { pay_type: { value: 1 } }), order('30.00', { receipt_status: { value: 10 } })];
  indirect.orders = [order('200.02')]; third.orders = [order('900.00')]; outsider.orders = [order('800.00')];
  delete root.notifications; delete root.profits;
  const before = JSON.stringify(state);
  const result = h5('/team/dashboard', { memberId: outsider.member_id, member_id: outsider.member_id }, tokens[0], 'GET');
  assert.equal(result.code, 1);
  assert.deepEqual(result.data.summary, { memberCount: 1, directCount: 1, indirectCount: 0, totalPerformance: '100.01' });
  assert.equal(result.data.scope.levels, 1);
  assert.deepEqual(result.data.members.map(x => x.memberId), [direct.member_id]);
  assert.equal(h5('/team/distribution', {}, tokens[0]).data.summary.memberCount, 1);
  assert.equal(result.data.asOf, new Date(clock.now()).toISOString());
  assert.match(result.data.scope.performance, /不含仓库抢购/);
  assert.equal(result.data.members[0].mobile, '199****0001');
  assert.equal(result.data.members[0].avatar, '/h5/direct.png');
  assert.equal(result.data.members[0].inviterName, root.nickName);
  assert.equal(result.data.members[0].joinedAt, direct.create_time);
  assert.equal(JSON.stringify(state), before, 'a new read endpoint must not run account initializers');
  result.data.members[0].nickName = 'changed response';
  assert.equal(direct.nickName, '会员1');
  direct.parentId = outsider.member_id;
  assert.equal(h5('/team/dashboard', {}, tokens[0]).data.members.length, 0);
  assert.deepEqual(h5('/team/dashboard', {}, tokens[4]).data.members.map(x => x.memberId), [direct.member_id]);
  assert.equal(indirect.parentId, direct.member_id, 'moving a parent preserves its child relationship');
  direct.parentId = root.member_id;
  for (const route of ['/team/dashboard', '/team/distribution']) {
    assert.equal(h5(route).code, -500);
    assert.equal(h5(route, {}, tokens[0], 'PUT').code, 0);
    root.status = '1'; assert.equal(h5(route, {}, tokens[0]).code, -500); root.status = '0';
  }
  state.sessions[tokens[0]].expires = Date.now() - 1;
  assert.equal(h5('/team/dashboard', {}, tokens[0]).code, -500);
  assert.equal(h5('/team/distribution', {}, tokens[0]).code, -500);
});

test('distribution cards use owned orders and only their recorded warehouse profit, without disclosing payment details', () => {
  const { users, tokens, h5, state } = setup(3);
  const [me, counterparty, outsider] = users;
  counterparty.parentId = me.member_id;
  const item = (id, values = {}) => ({ order_id: id, order_no: 'W' + id, goods_id: 90, goods_name: '测试茶', image: '/tea.png', goods_num: 1, pay_price: '100.00', pay_status: '结算完毕', grab_day: '2026-10-04', create_time: '2026-10-04 09:30:00', ...values });
  counterparty.warehouse = [item(10, { pay_status: '已售出', buyer_id: me.member_id })];
  counterparty.payment = { bank_card: '6222000000000000' };
  me.warehouse = [item(20, { source_order_id: 10 }), item(21, { pay_status: '已售出', sold_price: '103.00', buyer_id: counterparty.member_id }), item(22, { pay_status: '寄卖中', sale_price: '106.09', sold_price: '103.00', buyer_id: outsider.member_id }), item(23, { pay_status: '已取消' })];
  outsider.warehouse = [item(99)];
  me.profits = [{ order_id: 21, type: 3, amount: '1.03' }, { order_id: 999, type: 3, amount: '9.99' }, { order_id: 20, type: 1, amount: '2.00' }];
  const before = JSON.stringify(state);
  const result = h5('/team/distribution', { member_id: outsider.member_id }, tokens[0]).data;
  assert.equal(result.summary.totalCommission, '13.02');
  assert.equal(result.summary.memberCount, 1);
  assert.deepEqual(result.orders.buyer.map(x => x.orderId), [20, 21, 22]);
  assert.deepEqual(result.orders.seller.map(x => x.orderId), [21, 22]);
  assert.equal(result.orders.buyer[0].ownerName, counterparty.nickName);
  assert.equal(result.orders.buyer[0].buyerName, me.nickName);
  assert.equal(result.orders.buyer[0].profit, '0.00', 'store commission must not be attached to a warehouse card');
  assert.equal(result.orders.seller[0].price, '103.00');
  assert.equal(result.orders.seller[0].profit, '1.03');
  assert.equal(result.orders.seller[0].ownerName, me.nickName);
  assert.equal(result.orders.seller[0].buyerName, counterparty.nickName);
  assert.equal(result.orders.seller[1].buyerName, '', 'unsold stock has no buyer even if a historical field remains');
  assert.equal(result.orders.seller[1].profit, '0.00');
  assert.equal(result.orders.seller[1].price, '106.09', 'listing price takes precedence over any inherited previous sale price');
  assert.ok(!JSON.stringify(result).includes('6222000000000000'));
  assert.ok(!JSON.stringify(result).includes(outsider.nickName));
  assert.equal(JSON.stringify(state), before);
});
