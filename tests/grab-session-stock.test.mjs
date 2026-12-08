import test from 'node:test';
import assert from 'node:assert/strict';
import { grabGoodsList, grabSession } from '../server/grab.mjs';
import { clock, scheduleDefaults } from '../server/schedule.mjs';

const product = (goods_id, stock, approvalStatus = 10) => ({ goods_id, approvalStatus, spec: [{stock_num: stock}] });

test('hall and goods list agree on platform stock, auctions, unpublished and own consignments, and legacy members', t => {
  t.mock.method(clock, 'now', () => Date.parse('2026-12-01T09:31:00+08:00'));
  const owner = { member_id: 2, nickName: '测试', warehouse: [] };
  const store = {mode: 'shared', save() {}, state: {
    catalog: [product(1, 0), product(2, 3, 20), product(3, 1), product(4, 1)],
    users: [{member_id: 1}, owner], auctionSeedVersion: 1,
    auctions: [{auctionId: 10, goodsId: '3', status: 'running'}, {auctionId: 11, goodsId: 4, status: 'scheduled'}], auctionBids: [],
  }};
  const lot = { goods_id: 2, order_id: 20, sale_price: 100, pay_status: '已售出' };
  owner.warehouse.push(lot);

  function check(expectedCount) {
    const hall = grabSession(store, owner, scheduleDefaults);
    const listing = grabGoodsList(store, owner, scheduleDefaults, {}).data;
    assert.equal(listing.list.total, expectedCount);
    assert.equal(hall.status, expectedCount ? 10 : 20);
    assert.deepEqual(hall.time_list.time, listing.time_info);
    return listing.list.data;
  }

  check(0);
  lot.pay_status = '寄卖中';
  lot.listing = {approvalStatus: 20};
  check(0);
  lot.listing.approvalStatus = 10;
  assert.equal(check(1)[0].is_own, true);
  store.state.catalog[0].spec[0].stock_num = 1;
  check(2);
  lot.pay_status = '已售出';
  check(1);
});

test('the hall stops at the first available product without copying its details or walking member warehouses', t => {
  t.mock.method(clock, 'now', () => Date.parse('2026-12-01T09:31:00+08:00'));
  const stock = product(1, 1);
  Object.defineProperty(stock, 'description', {enumerable: true, get() { throw Error('copied product details'); }});
  const store = {mode: 'shared', state: {catalog: [stock], auctions: [], auctionBids: [], auctionSeedVersion: 1,
    users: [{get warehouse() { throw Error('read member warehouse'); }}],
  }};
  assert.equal(grabSession(store, null, scheduleDefaults).status, 10);
});
