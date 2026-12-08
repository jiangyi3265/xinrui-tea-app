import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, passwordMatches } from '../server/store.mjs';
import { sharedAdmin, sharedH5 } from '../server/shared-api.mjs';

function setup() {
  const state = { users: [], sessions: {}, nextId: 100, catalog: [], auctions: [], auctionBids: [], content: {} };
  const store = createMemoryStore(state, () => {}, 'shared');
  const actor = { userId: 1, userName: 'qa-admin' };
  const admin = (r, p = {}, m = 'GET') => sharedAdmin(store, '/tea' + r, p, actor, m);
  for (let i = 0; i < 2; i++) assert.equal(admin('/members', { phone: '1999876500' + i, nickName: '会员' + i, password: '135790', payPassword: '246810', memberRemark: i ? '' : '王测试' }, 'POST').code, 200);
  const tokens = state.users.map(u => store.login(u));
  const h5 = (r, p = {}, i = 0) => sharedH5(store, r, p, tokens[i], 'POST');
  return { state, store, admin, tokens, h5, actor };
}

test('member remark is searchable, persists, and follows the member into ledger and statement without overwriting transaction remarks or totals', () => {
  const { state, admin, actor } = setup(), u = state.users[0];
  assert.equal(admin('/members', { keyword: '王测试' }).data.total, 1);
  admin('/members/' + u.member_id, { action: 'rechargeFuel', amount: '50', remark: '银行流水备注保留' }, 'PUT');
  u.ledger[0].remark = '银行流水备注保留';
  u.warehouse.push({ order_id: 901, order_no: 'W901', grab_day: '2026-10-13', pay_status: '在库', pay_price: '100.00' });
  const before = admin('/ledger', { view: 'statement', date: '2026-10-13' }).data;
  assert.equal(admin('/members/' + u.member_id, { action: 'setMemberRemark', memberRemark: '  李测试  ' }, 'PUT').code, 200);
  const restarted = createMemoryStore(JSON.parse(JSON.stringify(state)), () => {}, 'shared');
  const read = (r, p) => sharedAdmin(restarted, '/tea' + r, p, actor, 'GET').data;
  assert.equal(read('/members', { keyword: '李测试' }).rows[0].memberRemark, '李测试');
  assert.equal(read('/members', { keyword: '王测试' }).total, 0);
  const ledger = read('/ledger', { keyword: '李测试' });
  assert(ledger.total > 0); assert(ledger.rows.every(r => r.memberRemark === '李测试'));
  assert(ledger.rows.some(r => r.remark === '银行流水备注保留'));
  const statement = read('/ledger', { view: 'statement', date: '2026-10-13' });
  assert.equal(statement.rows[0].memberRemark, '李测试');
  assert.deepEqual(statement.totals, before.totals);
  assert.equal(statement.rows[0].remark, '');
  assert.equal(u.memberRemarkUpdatedBy, 'qa-admin');
  assert.equal(admin('/members/' + u.member_id, { action: 'setMemberRemark', memberRemark: '' }, 'PUT').code, 200);
  assert.equal(admin('/members', {}).data.rows.find(r => r.memberId === u.member_id).memberRemark, '');
});

test('remark validation rejects malformed or overlong data atomically, old members default empty, and H5 cannot read or overwrite private remarks', () => {
  const { state, admin, h5 } = setup(), u = state.users[0];
  for (const value of [null, {}, 123, 'x'.repeat(101), '<script>', 'line\nbreak', 'x\0y']) {
    assert.equal(admin('/members/' + u.member_id, { action: 'setMemberRemark', memberRemark: value }, 'PUT').code, 400);
    assert.equal(u.memberRemark, '王测试');
    assert.equal(admin('/members', { phone: '19999999999', nickName: 'bad', password: '135790', payPassword: '246810', memberRemark: value }, 'POST').code, 400);
    assert.equal(state.users.length, 2);
  }
  delete state.users[1].memberRemark;
  assert.equal(admin('/members').data.rows.find(r => r.memberId === state.users[1].member_id).memberRemark, '');
  state.users[1].parentId = u.member_id;
  state.users[1].memberRemark = '私密备注乙';
  h5('/member/editMember', { memberRemark: '越权修改', nickName: '会员0' });
  assert.equal(u.memberRemark, '王测试');
  for (const [r, p] of [['/member/getMemberDetails', {}], ['/team/memberList', {}], ['/member/getMyIndirection', {}], ['/team/memberInfo', { member_id: state.users[1].member_id }]]) {
    const response = h5(r, p);
    assert.equal(response.code, 1, r);
    assert(!/memberRemark|王测试|私密备注乙/.test(JSON.stringify(response)), r);
  }
});

test('admin resets only selected member PIN, accepts leading zero, hashes storage, invalidates all old payment grants and keeps login password', () => {
  const { state, store, admin, h5, tokens } = setup(), u = state.users[0], other = state.users[1];
  const secondToken = store.login(u), loginHash = u.passwordHash, otherHash = other.payPasswordHash;
  h5('/member/verificationPayPassword', { pwd: '246810' });
  h5('/member/verificationPayPassword', { pwd: '246810' }, 1);
  state.sessions[secondToken].payVerifiedUntil = Date.now() + 60000;
  const result = admin('/members/' + u.member_id, { action: 'resetPayPassword', payPassword: '012345', confirmPayPassword: '012345' }, 'PUT');
  assert.equal(result.code, 200);
  assert.equal(u.passwordHash, loginHash); assert.equal(other.payPasswordHash, otherHash);
  assert(passwordMatches('012345', u.payPasswordHash)); assert(!passwordMatches('246810', u.payPasswordHash));
  assert(!state.sessions[tokens[0]].payVerifiedUntil); assert(!state.sessions[secondToken].payVerifiedUntil);
  assert(state.sessions[tokens[1]].payVerifiedUntil > Date.now());
  assert.equal(h5('/member/verificationPayPassword', { pwd: '246810' }).code, 0);
  // A previously verified browser cannot bind an account without the new PIN.
  assert.equal(h5('/card/bindingCard', { bank: '测试', bank_name: '测试', bank_card: '6222000000000000' }).code, 0);
  assert.equal(h5('/member/verificationPayPassword', { pwd: '012345' }).code, 1);
  assert.equal(h5('/member/accountLogin', { phone: u.phone, password: '135790' }).code, 1);
  assert.equal(u.payPasswordResetBy, 'qa-admin');
  assert(!JSON.stringify(state).includes('012345')); assert(!JSON.stringify(result).includes('012345'));
  assert(!/PasswordHash|payPasswordReset/.test(JSON.stringify(admin('/members').data)));
});

test('invalid reset payloads, missing member, and wrong HTTP method cannot change the PIN or consume existing verification', () => {
  const { state, admin, h5, tokens } = setup(), u = state.users[0];
  h5('/member/verificationPayPassword', { pwd: '246810' });
  const hash = u.payPasswordHash, grant = state.sessions[tokens[0]].payVerifiedUntil;
  for (const p of [{}, { payPassword: 123456, confirmPayPassword: 123456 }, { payPassword: '12345', confirmPayPassword: '12345' }, { payPassword: 'abcdef', confirmPayPassword: 'abcdef' }, { payPassword: '123456' }, { payPassword: '123456', confirmPayPassword: '123457' }]) {
    assert.equal(admin('/members/' + u.member_id, { action: 'resetPayPassword', ...p }, 'PUT').code, 400);
    assert.equal(u.payPasswordHash, hash); assert.equal(state.sessions[tokens[0]].payVerifiedUntil, grant);
  }
  const p = { action: 'resetPayPassword', payPassword: '123456', confirmPayPassword: '123456' };
  assert.notEqual(admin('/members/999999', p, 'PUT').code, 200);
  admin('/members/' + u.member_id, p, 'GET'); assert.equal(u.payPasswordHash, hash);
});
