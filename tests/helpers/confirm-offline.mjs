import assert from 'node:assert/strict';
import { dayKey, clock } from '../../server/schedule.mjs';
import { cancellationDeadline } from '../../server/offline-settlement.mjs';

// Drive the public voucher and administrator confirmation APIs in isolated
// fixtures; never mark new warehouse goods as paid through legacy balance paths.
export function confirmOffline({ state, users, admin, h5, tokens }) {
  const day = dayKey(clock.now());
  const readyAt = Math.max(state.offlineSessions[day].endAt, ...state.offlineTrades.filter(x=>x.day===day && x.status==='pending').map(cancellationDeadline))+1;
  clock.now = () => readyAt;
  const bank = { bank: '测试银行', bank_name: '测试收款人', bank_card: '6222000000000000' };
  state.content.store.pay = bank;
  for (const user of users) user.payment = bank;
  assert.equal(admin('/settlements/generate', { date: day }, 'PUT').code, 200);
  for (const transfer of state.offlineTransfers.filter(item => item.day === day && item.status !== 'paid').sort((a,b)=>Number(a.payerId===0)-Number(b.payerId===0))) {
    const token = tokens[users.findIndex(user => user.member_id === transfer.payerId)];
    const image = 'data:image/png;base64,' + Buffer.from('fixture-receipt-' + transfer.id).toString('base64');
    if (transfer.payerId === 0) {
      const view = admin('/settlements/' + transfer.id).data;
      assert.equal(admin('/settlements/' + transfer.id, { action:'platform-payout',voucher:image,request_id:'fixture-' + transfer.id,bankReference:'fixture-bank-' + transfer.id,remark:'隔离测试打款凭证',paymentKey:JSON.stringify(Object.fromEntries(Object.entries(view.payment).sort(([a],[b])=>a.localeCompare(b)))) }, 'PUT').code,200);
    } else {
      assert.equal(h5('/_upload', { image }, token).code, 1);
      assert.equal(h5('/settlement/voucher', { transferId: transfer.id, payment_voucher: image, request_id: 'fixture-' + transfer.id }, token).code, 1);
    }
    assert.equal(admin('/settlements/' + transfer.id, { action: 'approve', remark: '测试已核实收款' }, 'PUT').code, 200);
  }
}
