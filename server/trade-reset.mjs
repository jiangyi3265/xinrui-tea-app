import crypto from 'node:crypto';
const arrays = ['orders','ledger','warehouse','settlements','listingFees','recharges','cards','reviews','reports','subscriptions','coupons','withdrawals','profits','notifications'];
const maps = ['pendingCards','transferRequests','orderRequests','withdrawRequests','uploads'];
const stateArrays = ['auctions','auctionBids','offlineTrades','offlineBatches','offlineTransfers','offlineBulkConfirmations','offlineBulkPayouts','consignmentEdits','consignmentSplits'];
const stateMaps = ['offlineSessions','voucherClaims','offlinePayoutProofs'];
const ok = data => ({ code: 200, msg: '操作成功', data });
const fail = msg => ({ code: 400, msg, data: {} });
function preview(state) {
  const counts = { members: state.users.length, orders: 0, warehouse: 0, ledger: 0, transfers: (state.offlineTransfers || []).length, auctions: (state.auctions || []).length, recharges: 0, withdrawals: 0 };
  for (const user of state.users) for (const key of ['orders','warehouse','ledger','recharges','withdrawals']) counts[key] += (user[key] || []).length;
  // Ignore login/temporary upload changes; every financial record, asset and stock is covered.
  const snapshot = { users: state.users.map(u => ({ memberId:u.member_id, amount:u.amount,score:u.score,e_card_number:u.e_card_number, records:Object.fromEntries(arrays.map(k=>[k,u[k] || []])), requests:Object.fromEntries(maps.filter(k=>k!=='uploads').map(k=>[k,u[k] || {}])) })), catalog:state.catalog, records:Object.fromEntries([...stateArrays,...stateMaps].map(k=>[k,state[k]])), lastReset:state.transactionResets?.at(-1)?.id };
  return { counts, revision:crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') };
}
export function tradeResetAdmin(store, route, p, actor, method) {
  if (route !== '/tea/content/reset-trades') return;
  if (Number(actor.userId) !== 1) return { code: 403, msg: '仅超级管理员可清空测试交易', data: {} };
  if (method === 'GET') return ok(preview(store.state));
  if (method !== 'PUT') return fail('请通过后台确认后操作');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(p.request_id || '')) return fail('缺少有效请求编号');
  const previous = store.state.transactionResets?.find(x=>x.id===p.request_id);
  if (previous) return ok({ ...previous, alreadyCompleted: true });
  if (p.confirmation !== '清空交易并将资产归零' || p.zeroAssets !== true || p.backupPrepared !== true) return fail('请确认清空范围并启用服务端事务备份');
  const summary = preview(store.state);
  if (p.revision !== summary.revision) return fail('交易或资产已变化，请重新预览再确认');
  // Keep platform catalogue, its configured stock, member accounts and all settings.
  // Revoke member sessions so in-flight/cached test orders cannot be submitted afterwards.
  for (const user of store.state.users) {
    for (const key of arrays) user[key] = [];
    for (const key of maps) user[key] = {};
    for (const key of ['amount','score','e_card_number']) user[key] = '0.00';
  }
  for (const key of stateArrays) store.state[key] = [];
  for (const key of stateMaps) store.state[key] = {};
  store.state.sessions = {};
  const result = { id:p.request_id, backupId:p.request_id, at:new Date().toISOString(), by:actor.userName, counts:summary.counts, stockPolicy:'保留平台商品当前库存，正式开售前请核对库存' };
  (store.state.transactionResets ||= []).push(result);
  return ok(result);
}
