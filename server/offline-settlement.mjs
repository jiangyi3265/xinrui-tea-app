import crypto from 'node:crypto';
import { ok, fail, money, entry, clone } from './demo/data.mjs';
import { clock, dayKey, windowOf, cents, profitFee, derivedProfitRate, scheduleDefaults, validGrabCancelMinutes, grabSessionKey, sessionIdOf, grabSessionsFor, selectGrabRules, grabSelectionId } from './schedule.mjs';

export const settlementModes = ['perOrder', 'teamNet'];
const now = () => new Date(clock.now()).toISOString();
const adminOK = (data = {}, msg = '操作成功') => ({ code: 200, msg, data });
const adminFail = msg => ({ code: 400, msg, data: {} });
const decimal = value => (value / 100).toFixed(2);
const usersOf = store => store.state.users;
const tradesOf = store => store.state.offlineTrades || [];
const transfersOf = store => store.state.offlineTransfers || [];
const batchesOf = store => store.state.offlineBatches || [];
const findUser = (store, id) => usersOf(store).find(user => user.member_id === id);
const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number.isFinite(Date.parse(date + 'T00:00:00+08:00')) && dayKey(Date.parse(date + 'T00:00:00+08:00')) === date;
const selectedDate = value => value === undefined || value === '' ? dayKey(clock.now()) : validDate(value) ? value : null;
const configuredMode = store => settlementModes.includes(store.state.content?.business?.settlementMode) ? store.state.content.business.settlementMode : 'perOrder';
const activeTrades = (store, date, sessionId = 'default') => tradesOf(store).filter(trade => trade.day === date && sessionIdOf(trade) === sessionId && trade.status !== 'cancelled');
const recordedSession = (store, record) => store.state.offlineSessions?.[grabSessionKey(record.day,sessionIdOf(record))];
function resolveSession(store, day, selection, rules, member) {
  const configured = rules || {...scheduleDefaults,...store.state.content?.business};
  const sessions = grabSessionsFor(store.state,configured,day);
  let id = selection === undefined || selection === '' ? undefined : grabSelectionId(selection);
  const ts = day === dayKey(clock.now()) ? clock.now() : Date.parse(day+'T23:59:59+08:00');
  if (!id && day !== dayKey(clock.now())) id = sessions.filter(s=>s.snapshot && (!member || activeTrades(store,day,s.id).some(t=>participant(t,member.member_id)))).at(-1)?.id || sessions[0]?.id;
  const selected = selectGrabRules(store.state,configured,id,ts,member);
  return selected.invalidGrabSession ? null : {rules:selected,sessions,id:selected.grabSessionId,session:store.state.offlineSessions?.[grabSessionKey(day,selected.grabSessionId)]};
}
export const cancellationWindowMs = 5 * 60 * 1000;
// Snapshot the limit per purchase. Existing orders without a snapshot retain
// their original five-minute window even after an administrator changes it.
const cancelMinutes = trade => validGrabCancelMinutes(trade.cancelWindowMinutes) ? trade.cancelWindowMinutes : 5;
export const cancellationDeadline = trade => Date.parse(trade.createdAt) + cancelMinutes(trade) * 60000;
const cancelUntil = cancellationDeadline;
const readyAt = (store, session) => Math.max(session.endAt, ...activeTrades(store, session.day,sessionIdOf(session)).filter(trade => trade.status === 'pending').map(cancelUntil));
export const settlementReadyAt = readyAt;

export function cancellationView(store, buyer, goods) {
  const trade = tradesOf(store).find(item => item.id === goods.offlineTradeId && item.buyerId === buyer.member_id);
  if (!trade) return {};
  const deadline = cancelUntil(trade);
  return { serverNow: clock.now(), cancelUntil: deadline, canCancel: trade.status === 'pending' && !trade.batchId && recordedSession(store,trade)?.status !== 'frozen' && clock.now() <= deadline };
}

export function teamRoot(store, memberId) {
  const seen = new Set();
  let user = findUser(store, memberId);
  if (!user) throw new Error('会员不存在');
  while (user.parentId) {
    if (seen.has(user.member_id)) throw new Error('团队邀请关系存在循环，请联系管理员修正');
    seen.add(user.member_id);
    const parent = findUser(store, user.parentId);
    if (!parent) throw new Error('团队邀请关系不完整，请联系管理员修正');
    user = parent;
  }
  return user.member_id;
}

export function offlineTradeProblem(store, buyer, seller, rules = {}) {
  if (store.state.offlineSessions?.[grabSessionKey(dayKey(clock.now()),rules.grabSessionId || 'default')]?.status === 'frozen') return '本场结算已冻结，不能新增抢购';
  try { teamRoot(store, buyer.member_id); if (seller) teamRoot(store, seller.member_id); }
  catch (error) { return error.message; }
  return '';
}

// Called exactly once after a successful reservation. Monetary, team and timing
// snapshots are immutable; nothing here moves goods payment or seller profit.
export function recordOfflineTrade(store, buyer, goods, seller, source, rules) {
  const day = dayKey(clock.now());
  store.state.offlineSessions ||= {};
  const sessionId = rules.grabSessionId || 'default';
  const session = store.state.offlineSessions[grabSessionKey(day,sessionId)] ||= {
    day, sessionId, name:rules.grabSessionName || '每日抢购', mode: configuredMode(store), routingVersion: configuredMode(store) === 'perOrder' ? 3 : 2, grabStart: rules.grabStart, grabEnd: rules.grabEnd,
    endAt: windowOf(rules, 'grab').end, grabSaturday: rules.grabSaturday, grabSunday: rules.grabSunday, status: 'collecting', createdAt: now(),
  };
  if(session.planned && !session.rulesLocked) Object.assign(session,{mode:configuredMode(store),routingVersion:configuredMode(store)==='perOrder'?3:2,fuelRate:rules.fuelRate,consignUpliftRate:rules.consignUpliftRate,rulesLocked:true});
  const trade = { id: store.id(), day, sessionId, sessionName:session.name || rules.grabSessionName, mode: session.mode, routingVersion: session.routingVersion || 1, status: 'pending', buyerId: buyer.member_id,
    sellerId: seller?.member_id || 0, buyerRoot: teamRoot(store, buyer.member_id), sellerRoot: seller ? teamRoot(store, seller.member_id) : 0,
    orderId: goods.order_id, orderNo: goods.order_no, sourceOrderId: source?.order_id || null,
    amount: money(goods.pay_price), profit: money(seller ? profitFee(source.pay_price, rules) : 0), profitRate: derivedProfitRate(rules),
    fuelRate: rules.fuelRate, consignUpliftRate: rules.consignUpliftRate,
    profitBasis: 'purchaseCost', profitBase: seller ? money(source.pay_price) : '0.00',
    goodsName: goods.goods_name, goodsImage: goods.image, createdAt: now(), batchId: null,
    cancelWindowMinutes: validGrabCancelMinutes(rules.grabCancelMinutes) ? rules.grabCancelMinutes : scheduleDefaults.grabCancelMinutes };
  (store.state.offlineTrades ||= []).push(trade);
  Object.assign(goods, { offlineTradeId: trade.id, grab_session_id:sessionId, grab_session_name:trade.sessionName, settlement_state: 'pending', payment_method: 'offline', pay_status: '待支付', settlementMode: session.mode, create_time: trade.createdAt });
  if (source) Object.assign(source, { pendingOfflineTradeId: trade.id, pay_status: '待收款' });
  const common = { offlineTradeId: trade.id, sessionId, sessionName:trade.sessionName, specialarea_id: 'grab', businessDate: day, pay_status: 0, pay_price: trade.amount, create_time: trade.createdAt, goods_name: goods.goods_name, goods_image: goods.image, pay_type: 3 };
  const clearing = session.mode === 'perOrder' && session.routingVersion >= 2;
  buyer.settlements.unshift({ ...common, id: store.id(), direction: 'out', order_id: goods.order_id, order_no: goods.order_no, user: { nickName: clearing ? '平台收款' : seller?.nickName || '平台收款' } });
  if (seller) seller.settlements.unshift({ ...common, id: store.id(), direction: 'in', order_id: source.order_id, order_no: source.order_no, user: { nickName: clearing ? '平台' : buyer.nickName } });
  return trade;
}

export function cancelOfflineTrade(store, buyer, goods) {
  const trade = tradesOf(store).find(item => item.id === goods.offlineTradeId && item.buyerId === buyer.member_id);
  if (!trade) return fail('结算交易不存在');
  if (trade.status === 'cancelled') return ok({}, '订单已取消');
  if (trade.status !== 'pending' || trade.batchId || recordedSession(store,trade)?.status === 'frozen') return fail('已冻结结算或已确认收款的订单不能取消');
  if (!Number.isFinite(cancelUntil(trade)) || clock.now() > cancelUntil(trade)) return fail('抢单已超过 ' + cancelMinutes(trade) + ' 分钟，不能取消');
  const seller = findUser(store, trade.sellerId), source = seller?.warehouse.find(item => item.order_id === trade.sourceOrderId);
  if (trade.sellerId && (!source || source.pendingOfflineTradeId !== trade.id)) return fail('卖方库存状态不一致，请联系管理员');
  if (source) { source.pay_status = '寄卖中'; delete source.pendingOfflineTradeId; }
  else if (goods.stock_reserved && !goods.stock_released) {
    const product = store.state.catalog.find(item => item.goods_id === goods.goods_id);
    if (product) product.spec[0].stock_num += goods.stock_reserved;
    goods.stock_released = true;
  }
  if (Number(goods.fuel_paid) > 0 && !goods.fuel_refunded) { entry(store, buyer, 'e_card_number', Number(goods.fuel_paid), '取消抢购退回燃料费', goods.order_id); goods.fuel_refunded = true; }
  trade.status = 'cancelled'; trade.cancelledAt = now(); goods.pay_status = '已取消'; goods.settlement_state = 'cancelled';
  for (const user of [buyer, seller].filter(Boolean)) for (const record of user.settlements) if (record.offlineTradeId === trade.id) { record.pay_status = -1; record.status_text = '已取消'; }
  return ok({}, '订单已取消，库存已恢复，燃料费已退回');
}

function paymentOf(store, memberId) {
  const payment = memberId === 0 ? store.state.content?.store?.pay || {} : findUser(store, memberId)?.payment || {};
  // Explicit whitelist: never leak login/transaction credentials or uploads.
  return Object.fromEntries(['bank','bank_name','bank_card','bank_branch','wx_name','wx_account','wx_image','zfb_name','zfb_account','zfb_image'].filter(key => typeof payment[key] === 'string').map(key => [key, payment[key]]));
}
function hasPayment(payment) { return Boolean(payment.bank && payment.bank_name && /^\d{12,30}$/.test(payment.bank_card || '') || payment.wx_name && payment.wx_image || payment.zfb_name && payment.zfb_image); }
const nameOf = (store, id) => id === 0 ? '平台收款' : findUser(store, id)?.nickName || '会员资料已失效';
const participant = (trade, memberId) => trade.buyerId === memberId || trade.sellerId === memberId;

// Plan in cents, then commit only after every group balances. The stable order
// makes retries deterministic; frozen transfers are never re-planned.
function planBatches(store, day, mode, session) {
  const trades = activeTrades(store, day,sessionIdOf(session)).filter(trade => trade.status === 'pending');
  if (mode === 'perOrder' && session.routingVersion >= 3) {
    if (!trades.length) return [];
    const balances = new Map();
    for (const trade of trades) {
      const value = cents(trade.amount);
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error('交易金额不合法，未生成结算');
      balances.set(trade.buyerId,(balances.get(trade.buyerId)||0)-value);
      balances.set(trade.sellerId,(balances.get(trade.sellerId)||0)+value);
    }
    if ([...balances.values()].some(x=>!Number.isSafeInteger(x)) || [...balances.values()].reduce((a,b)=>a+b,0)!==0) throw new Error('结算金额不守恒');
    const transfers=[...balances].filter(([id,value])=>id!==0 && value!==0).sort(([a],[b])=>a-b).map(([id,value])=>({payerId:value<0?id:0,payeeId:value>0?id:0,amount:decimal(Math.abs(value)),boundary:'platform',leg:value<0?'collection':'payout',personalNet:true}));
    return [{key:'personal-net',rootId:0,boundary:'platform',trades,transfers}];
  }
  const groups = new Map();
  for (const trade of trades) {
    const boundary = trade.sellerId && trade.buyerRoot !== trade.sellerRoot ? 'cross_team' : trade.sellerId ? 'internal' : 'platform';
    const key = mode === 'perOrder' || boundary === 'cross_team' ? 'trade-' + trade.id : 'team-' + trade.buyerRoot;
    if (!groups.has(key)) groups.set(key, { key, rootId: trade.buyerRoot, boundary, trades: [] });
    groups.get(key).trades.push(trade);
  }
  return [...groups.values()].map(group => {
    if (mode === 'perOrder' && session.routingVersion >= 2) {
      const trade = group.trades[0], value = cents(trade.amount);
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error('交易金额不合法，未生成结算');
      return { ...group, transfers: [
        { payerId: trade.buyerId, payeeId: 0, amount: decimal(value), boundary: 'platform', leg: 'collection' },
        ...(trade.sellerId ? [{ payerId: 0, payeeId: trade.sellerId, amount: decimal(value), boundary: 'platform', leg: 'payout' }] : []),
      ] };
    }
    const balances = new Map();
    for (const trade of group.trades) {
      const value = cents(trade.amount);
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error('交易金额不合法，未生成结算');
      balances.set(trade.buyerId, (balances.get(trade.buyerId) || 0) - value);
      balances.set(trade.sellerId, (balances.get(trade.sellerId) || 0) + value);
    }
    if ([...balances.values()].some(value => !Number.isSafeInteger(value)) || [...balances.values()].reduce((a, b) => a + b, 0) !== 0) throw new Error('结算金额不守恒，未生成付款单');
    const debtors = [...balances].filter(([, value]) => value < 0).sort(([a], [b]) => a - b).map(([id, value]) => ({ id, left: -value }));
    const creditors = [...balances].filter(([, value]) => value > 0).sort(([a], [b]) => a - b).map(([id, value]) => ({ id, left: value }));
    const transfers = []; let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      const value = Math.min(debtors[i].left, creditors[j].left);
      transfers.push({ payerId: debtors[i].id, payeeId: creditors[j].id, amount: decimal(value), boundary: group.boundary === 'cross_team' ? 'cross_team' : creditors[j].id === 0 ? 'platform' : 'internal' });
      debtors[i].left -= value; creditors[j].left -= value;
      if (!debtors[i].left) i++; if (!creditors[j].left) j++;
    }
    if (i !== debtors.length || j !== creditors.length) throw new Error('结算分配不完整');
    return { ...group, transfers };
  });
}

export function generateOffline(store, value, member, selection) {
  const day = selectedDate(value); if (!day) return fail('请输入有效的北京时间日期');
  const resolved = resolveSession(store,day,selection,null,member), session = resolved?.session;
  if (!session) return fail('此日期没有新版抢购成交记录');
  if (member && !activeTrades(store, day,resolved.id).some(trade => participant(trade, member.member_id))) return fail('仅能生成本人参与场次的结算');
  if (clock.now() <= session.endAt) return fail('抢购场次尚未结束，不能生成或支付结算');
  const existing = batchesOf(store).filter(batch => batch.day === day && sessionIdOf(batch) === resolved.id);
  if (session.status === 'frozen') return ok({ batches: existing.length, transfers: transfersOf(store).filter(transfer => transfer.day === day && sessionIdOf(transfer) === resolved.id).length, existing: true }, '本场结算已冻结，未重新分配');
  if (clock.now() <= readyAt(store, session)) return fail('本场订单的取消期限尚未全部结束，请稍后生成结算');
  let plans; try { plans = planBatches(store, day, session.mode,session); } catch (error) { return fail(error.message); }
  const batches = [], transfers = [];
  for (const plan of plans) {
    const batch = { id: store.id(), day, sessionId:resolved.id, sessionName:session.name || resolved.rules.grabSessionName, mode: session.mode, rootId: plan.rootId, boundary: plan.boundary, status: 'pending', tradeIds: plan.trades.map(trade => trade.id), memberIds: [...new Set(plan.trades.flatMap(trade => [trade.buyerId, trade.sellerId]).filter(Boolean))], zeroNet: plan.transfers.length === 0, createdAt: now(), endAt: session.endAt };
    batches.push(batch);
    for (const planned of plan.transfers) { const payment = paymentOf(store, planned.payeeId); transfers.push({ ...planned, ...(hasPayment(payment) ? {payment:clone(payment)} : {}), id: store.id(), batchId: batch.id, day, sessionId:resolved.id, sessionName:batch.sessionName, mode: session.mode, status: 'pending', voucher: '', rejectReason: '', submissions: [], createdAt: now() }); }
    for (const trade of plan.trades) trade.batchId = batch.id;
  }
  (store.state.offlineBatches ||= []).push(...batches); (store.state.offlineTransfers ||= []).push(...transfers);
  session.status = 'frozen'; session.frozenAt = now();
  return ok({ batches: batches.length, transfers: transfers.length, existing: false }, '结算已生成并冻结，按显示的收款人线下转账');
}

function batchView(store, batch, admin = false) {
  const transfers = transfersOf(store).filter(transfer => transfer.batchId === batch.id);
  const trades = tradesOf(store).filter(trade => batch.tradeIds.includes(trade.id));
  const memberBalances = [...new Set(trades.flatMap(trade => [trade.buyerId,trade.sellerId]))].map(memberId => {
    const buy = trades.filter(trade => trade.buyerId === memberId).reduce((sum,trade) => sum + cents(trade.amount),0), sell = trades.filter(trade => trade.sellerId === memberId).reduce((sum,trade) => sum + cents(trade.amount),0);
    return {memberId,memberName:nameOf(store,memberId),buy:decimal(buy),sell:decimal(sell),net:decimal(sell-buy)};
  });
  return { batchId: batch.id, businessDate: batch.day, sessionId:sessionIdOf(batch), sessionName:batch.sessionName || recordedSession(store,batch)?.name || '历史抢购场次', mode: batch.mode, status: batch.status, zeroNet: batch.zeroNet,
    ...(admin ? {orderNos:trades.map(trade=>trade.orderNo),memberBalances} : {}),
    rootId: batch.rootId, rootName: nameOf(store, batch.rootId), memberCount: batch.memberIds.length, tradeCount: batch.tradeIds.length,
    transferCount: transfers.length, totalAmount: decimal(transfers.reduce((sum, transfer) => sum + cents(transfer.amount), 0)), canConfirmZero: batch.zeroNet && batch.status === 'pending' };
}
function taskView(store, transfer, memberId, summary = false) {
  const payment = transfer.payment || paymentOf(store, transfer.payeeId);
  const platformPayout = transfer.payerId === 0 && transfer.leg === 'payout';
  const collectionConfirmed = !platformPayout || transfersOf(store).filter(x => x.batchId === transfer.batchId && x.leg === 'collection').every(x => x.status === 'paid');
  return { transferId: transfer.id, batchId: transfer.batchId, businessDate: transfer.day, sessionId:sessionIdOf(transfer), sessionName:transfer.sessionName || recordedSession(store,transfer)?.name || '历史抢购场次', direction: transfer.payerId === memberId ? 'pay' : 'receive',
    payerId: transfer.payerId, payerName: transfer.payerId === 0 ? '平台' : nameOf(store, transfer.payerId), payeeId: transfer.payeeId, payeeName: nameOf(store, transfer.payeeId),
    manualOffline: true, platformPayout, collectionConfirmed, bulkPayout: Boolean(transfer.bulkPayoutId), canRegisterPayout: platformPayout && collectionConfirmed && ['pending','rejected'].includes(transfer.status),
    routingVersion: recordedSession(store,transfer)?.routingVersion || 1,
    amount: transfer.amount, status: transfer.status, personalNet:Boolean(transfer.personalNet), ...(summary ? {hasVoucher:Boolean(transfer.voucher || store.state.offlinePayoutProofs?.[transfer.bulkPayoutId]?.voucher)} : {voucher:transfer.voucher,payment:clone(payment),voucherGroup:voucherGroup(store,transfer)}), rejectReason: transfer.rejectReason, missingPayment: !hasPayment(payment), boundary: transfer.boundary };
}
export function sessionView(store, value, member, rules, selection) {
  const date = selectedDate(value); if (!date) return null;
  const resolved = resolveSession(store,date,selection,rules,member);if(!resolved)return null;
  const {session,id:sessionId} = resolved;rules=resolved.rules;
  const all = activeTrades(store, date,sessionId), mine = member ? all.filter(trade => participant(trade, member.member_id)) : all;
  const batches = batchesOf(store).filter(batch => batch.day === date && sessionIdOf(batch) === sessionId && (!member || batch.memberIds.includes(member.member_id)));
  const transfers = transfersOf(store).filter(transfer => transfer.day === date && sessionIdOf(transfer) === sessionId && (!member || transfer.payerId === member.member_id || transfer.payeeId === member.member_id));
  const sum = direction => transfers.filter(transfer => member && transfer[direction === 'pay' ? 'payerId' : 'payeeId'] === member.member_id).reduce((total, transfer) => total + cents(transfer.amount), 0);
  const payable = sum('pay'), receivable = sum('receive');
  const grossBuy = mine.filter(trade => trade.buyerId === member?.member_id).reduce((total, trade) => total + cents(trade.amount), 0);
  const grossSell = mine.filter(trade => trade.sellerId === member?.member_id).reduce((total, trade) => total + cents(trade.amount), 0);
  const net = grossSell - grossBuy;
  const endAt = session?.endAt || windowOf(rules, 'grab', Date.parse(date + 'T12:00:00+08:00')).end;
  const settlementReadyAt = session ? readyAt(store, session) : endAt;
  const phase = session?.status === 'frozen' ? batches.every(batch => batch.status === 'settled') ? 'settled' : 'frozen' : clock.now() <= endAt ? 'collecting' : mine.length ? clock.now() <= settlementReadyAt ? 'cancelling' : 'ready' : 'settled';
  const card = trade => ({ tradeId: trade.id, orderId: trade.orderId, orderNo: trade.orderNo, goodsName: trade.goodsName, goodsImage: trade.goodsImage, amount: trade.amount, status: trade.status });
  return { date, sessionId, sessionName:rules.grabSessionName, sessions:resolved.sessions.map(s=>({sessionId:s.id,name:s.name,start:s.start,end:s.end,modeLocked:Boolean(s.snapshot)})), configuredMode: configuredMode(store), mode: session?.mode || configuredMode(store), modeLocked: Boolean(session), phase, serverNow: clock.now(), endAt: new Date(endAt).toISOString(), readyAt: new Date(settlementReadyAt).toISOString(),
    summary: { grossBuy: decimal(grossBuy), grossSell: decimal(grossSell), receivable: decimal(receivable), payable: decimal(payable), net: decimal(net), netDirection: net > 0 ? 'receive' : net < 0 ? 'pay' : 'zero', netAmount: decimal(Math.abs(net)),
      paid: decimal(transfers.filter(transfer => transfer.status === 'paid' && transfer.payerId === member?.member_id).reduce((total, transfer) => total + cents(transfer.amount), 0)),
      received: decimal(transfers.filter(transfer => transfer.status === 'paid' && transfer.payeeId === member?.member_id).reduce((total, transfer) => total + cents(transfer.amount), 0)) },
    orders: { buyer: mine.filter(trade => trade.buyerId === member?.member_id).map(card), seller: mine.filter(trade => trade.sellerId === member?.member_id).map(card) },
    manualOffline: true, personalNet:session?.routingVersion>=3 && session.mode==='perOrder', legacyPlatformSettlement:session?.mode==='perOrder' && session.routingVersion<3, tasks: transfers.map(transfer => taskView(store, transfer, member?.member_id, !member)), batches: batches.map(batch => batchView(store, batch)),
    canConsign: Boolean(batches.length && batches.every(batch => batch.status === 'settled') && member?.warehouse?.some(item => item.grab_day === date && sessionIdOf(item) === sessionId && item.settlement_state === 'settled' && item.pay_status === '结算完毕' && !item.is_delivery && !item.is_consignment)),
    scopeText: session?.routingVersion>=3 && session.mode==='perOrder' ? '按本人本场卖出总额减买入总额计算。净应收等待平台付款，无需上传付款凭证；净应付只向平台支付差额。根据对账报表线下交易，无需会员上传付款凭证。后台确认后按寄售时间自动转寄售；燃料费与利润单独记账。' : (session?.mode || configuredMode(store)) === 'perOrder' ? session?.routingVersion >= 2 || !session ? '逐单付款：买家向平台付款，平台向卖家打款；线下交易后由后台确认收付，无需会员上传凭证，确认后解锁寄售，燃料费与利润单独记账。' : '历史逐单场次沿用原收付款人及账户，请按原付款单转账。' : '同一顶级团长全部层级，按本场实际成交计算；其他场次和仅持有的库存不抵扣，燃料费与利润单独记账；跨团队交易逐笔支付，不参与团队抵扣。' };
}

function verifiedVoucher(user, image) {
  if (typeof image !== 'string' || !/^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 1500000) return null;
  const hash = crypto.createHash('sha256').update(Buffer.from(image.split(',')[1], 'base64')).digest('hex');
  return user.uploads?.[hash] > Date.now() ? hash : null;
}
const paymentKey = payment => JSON.stringify(Object.fromEntries(Object.entries(payment).sort(([a],[b]) => a.localeCompare(b))));
function transferSelection(store, member, params) {
  const ids = params.transferIds === undefined ? [params.transferId] : params.transferIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => !/^\d+$/.test(String(id))) || new Set(ids.map(String)).size !== ids.length) return { error: '请选择有效且不重复的付款单' };
  const transfers = ids.map(id => transfersOf(store).find(x => String(x.id) === String(id) && x.payerId === member.member_id));
  if (transfers.some(x => !x)) return { error: '付款单不存在或不属于本人' };
  const first = transfers[0], payments = transfers.map(x => x.payment || paymentOf(store,x.payeeId));
  if (transfers.some(x => x.payerId !== first.payerId || x.payeeId !== first.payeeId || x.day !== first.day) || payments.some(x => paymentKey(x) !== paymentKey(payments[0]))) return { error: '只能合并同一日期、同一付款人向同一收款账户的付款单' };
  return { transfers, payments, ids: transfers.map(x => x.id).sort((a,b)=>a-b) };
}
function voucherGroup(store, transfer) {
  const hash = transfer.submissions?.at(-1)?.hash;
  if (!hash) return null;
  const rows = transfersOf(store).filter(x => x.payerId === transfer.payerId && x.payeeId === transfer.payeeId && x.day === transfer.day && x.submissions?.at(-1)?.hash === hash);
  return { transferIds: rows.map(x=>x.id), count: rows.length, totalAmount: decimal(rows.reduce((sum,x)=>sum+cents(x.amount),0)) };
}
export function submitOfflineVoucher(store, member, params) {
  const selection = transferSelection(store,member,params); if (selection.error) return fail(selection.error);
  const { transfers, payments, ids } = selection;
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(params.request_id || ''))) return fail('缺少有效请求编号');
  const previous = transfers.map(x=>x.submissions.find(item=>item.requestId===params.request_id));
  if (previous.some(Boolean)) return previous.every((item,index) => item && item.voucher === params.payment_voucher && JSON.stringify(item.transferIds || [transfers[index].id]) === JSON.stringify(ids)) ? ok({transferIds:ids},'该凭证已提交，未重复处理') : fail('同一请求编号不能更改凭证或合并付款单');
  if (transfers.some(x=>!['pending','rejected'].includes(x.status))) return fail('仅待转账或已驳回付款单可提交，请刷新查看');
  const hash = verifiedVoucher(member,params.payment_voucher); if (!hash) return fail('请先通过上传接口上传本账号的付款截图');
  if (payments.some(x=>!hasPayment(x))) return fail('收款方尚未设置有效收款资料，请联系收款方或管理员');
  const first=transfers[0], claim='offline-payee:'+first.payerId+':'+first.payeeId+':'+first.day;
  const existing=store.state.voucherClaims?.[hash];
  const oldTransfer=existing?.startsWith('offline-transfer:') ? transfersOf(store).find(x=>String(x.id)===existing.slice(17)) : null;
  if (existing && existing!==claim && !(oldTransfer && oldTransfer.payerId===first.payerId && oldTransfer.payeeId===first.payeeId && oldTransfer.day===first.day)) return fail('此凭证已用于其他收付款方、日期或业务，不能重复使用');
  const shared=transfersOf(store).filter(x=>x.submissions?.some(item=>item.hash===hash));
  if (shared.some(x=>x.payerId!==first.payerId || x.payeeId!==first.payeeId || x.day!==first.day || paymentKey(x.payment || paymentOf(store,x.payeeId))!==paymentKey(payments[0]))) return fail('同一凭证只能用于向同一收款账户的合并付款');
  if (shared.some(x=>x.submissions.some(item=>item.hash===hash && item.rejectedAt))) return fail('该截图已被驳回，请上传新的转账凭证');
  (store.state.voucherClaims ||= {})[hash]=claim;
  transfers.forEach((transfer,index)=>{
    transfer.submissions.push({requestId:params.request_id,transferIds:ids,voucher:params.payment_voucher,hash,submittedAt:now(),payment:clone(payments[index])});
    Object.assign(transfer,{status:'review',voucher:params.payment_voucher,payment:clone(payments[index]),rejectReason:'',submittedAt:now()});
  });
  return ok({transferId:first.id,transferIds:ids,status:'review'},'付款截图已提交，等待后台确认收款');
}

function validateBatchInventory(store,batch) {
  for (const trade of tradesOf(store).filter(item => batch.tradeIds.includes(item.id))) {
    if (trade.status === 'settled') continue;
    const buyer = findUser(store, trade.buyerId), goods = buyer?.warehouse.find(item => item.order_id === trade.orderId);
    const seller = findUser(store, trade.sellerId), source = seller?.warehouse.find(item => item.order_id === trade.sourceOrderId);
    if (!goods || goods.offlineTradeId !== trade.id || trade.sellerId && (!source || source.pendingOfflineTradeId !== trade.id)) throw new Error('订单与结算库存不一致');
  }
}

function settleBatch(store, batch, actor, remark) {
  if (batch.status === 'settled') return;
  validateBatchInventory(store,batch);
  for (const trade of tradesOf(store).filter(item => batch.tradeIds.includes(item.id))) {
    if (trade.status === 'settled') continue;
    const buyer = findUser(store, trade.buyerId), goods = buyer.warehouse.find(item => item.order_id === trade.orderId);
    const seller = findUser(store, trade.sellerId), source = seller?.warehouse.find(item => item.order_id === trade.sourceOrderId);
    Object.assign(goods, { pay_status: '结算完毕', settlement_state: 'settled', pay_time: now() });
    if (source) {
      Object.assign(source, { pay_status: '已售出', buyer_id: trade.buyerId, soldAt: now(), sold_day: trade.day, sold_price: trade.amount });
      delete source.pendingOfflineTradeId;
      if (cents(trade.profit) > 0 && !trade.profitPosted) {
        entry(store, seller, 'score', Number(trade.profit), '寄售利润', source.order_id);
        (seller.profits ||= []).unshift({ id: store.id(), offlineTradeId: trade.id, order_id: source.order_id, order_no: source.order_no, goods_name: trade.goodsName, goods_image: trade.goodsImage,
          buyer_name: buyer.nickName, owner_name: seller.nickName, profit: trade.profit, amount: trade.profit, type: 3, rate: trade.profitRate,
          ...(trade.profitBasis ? {profitBasis:trade.profitBasis,profitBase:trade.profitBase,pay_price:trade.profitBase} : {}), create_time: now(), status_text: '寄售利润' });
      }
      trade.profitPosted = true;
    }
    for (const user of [buyer, seller].filter(Boolean)) for (const record of user.settlements) if (record.offlineTradeId === trade.id) { record.pay_status = 2; record.status_text = '后台已确认收款'; }
    trade.status = 'settled'; trade.settledAt = now();
  }
  Object.assign(batch, { status: 'settled', confirmedBy: actor.userName, confirmedAt: now(), remark });
}

export function offlineH5(store, route, params, token, method, rules) {
  if (!route.startsWith('/settlement/')) return;
  const member = store.user(token); if (!member) return { code: -500, msg: '请先登录', data: {} };
  if (!['GET','POST'].includes(method)) return fail('不支持此请求方法');
  if (route === '/settlement/session') { const day=selectedDate(params.date); if(!day)return fail('日期无效，请刷新选择'); const resolved=resolveSession(store,day,params.session_id,rules,member); if(resolved?.session && resolved.session.status!=='frozen' && clock.now()>readyAt(store,resolved.session)) generateOffline(store,params.date,member,params.session_id); const view = sessionView(store, params.date, member, rules,params.session_id); return view ? ok(view) : fail('日期或抢购场次无效，请刷新选择'); }
  if (route === '/settlement/transfer') {
    if (params.transferIds !== undefined) {
      const selection=transferSelection(store,member,params);if(selection.error)return fail(selection.error);
      const {transfers,payments,ids}=selection;
      transfers.forEach((transfer,index)=>{if(!transfer.payment && hasPayment(payments[index])){transfer.payment=clone(payments[index]);transfer.paymentLockedAt=now();}});
      const statuses=new Set(transfers.map(x=>x.status)), status=statuses.size===1?transfers[0].status:transfers.every(x=>['pending','rejected'].includes(x.status))?'pending':'mixed';
      return ok({...taskView(store,transfers[0],member.member_id),merged:true,transferIds:ids,amount:decimal(transfers.reduce((sum,x)=>sum+cents(x.amount),0)),status,rejectReason:transfers.map(x=>x.rejectReason).filter(Boolean).join('；')});
    }
    const transfer = transfersOf(store).find(item => String(item.id) === String(params.transferId) && [item.payerId, item.payeeId].includes(member.member_id));
    if (!transfer) return fail('付款单不存在或无权查看');
    // Incomplete instructions become immutable when the payer first opens the
    // completed receiving details, before a real-world transfer can be made.
    const payment = transfer.payment || paymentOf(store, transfer.payeeId);
    if (!transfer.payment && transfer.payerId === member.member_id && hasPayment(payment)) {
      transfer.payment = clone(payment); transfer.paymentLockedAt = now();
    }
    return ok(taskView(store, transfer, member.member_id));
  }
  if (method !== 'POST') return fail('请使用 POST 提交操作');
  if (route === '/settlement/generate') return generateOffline(store, params.date, member,params.session_id);
  if (route === '/settlement/voucher') return submitOfflineVoucher(store, member, params);
  return fail('结算接口不存在');
}

function confirmationPreview(store, value, selection) {
  const date=selectedDate(value);if(!date)return {error:'日期无效'};
  const resolved=selection ? resolveSession(store,date,selection) : null;if(selection && !resolved)return {error:'抢购场次无效'};
  const selected=x=>x.day===date && (!resolved || sessionIdOf(x)===resolved.id);
  const rows=transfersOf(store).filter(selected), transfers=rows.filter(x=>x.payerId!==0 && ['pending','review','rejected'].includes(x.status));
  const zero=batchesOf(store).filter(x=>selected(x) && x.zeroNet && x.status==='pending');
  const payload={date,...(resolved?{sessionId:resolved.id}:{}),transferIds:transfers.map(x=>x.id).sort((a,b)=>a-b),zeroBatchIds:zero.map(x=>x.id).sort((a,b)=>a-b),transferCount:transfers.length,zeroCount:zero.length,totalAmount:decimal(transfers.reduce((sum,x)=>sum+cents(x.amount),0)),payerCount:new Set(transfers.map(x=>x.payerId)).size,skippedCount:rows.filter(x=>x.payerId===0 && x.status!=='paid').length};
  const revision=crypto.createHash('sha256').update(JSON.stringify({payload,transfers:transfers.map(x=>({id:x.id,amount:x.amount,status:x.status,submittedAt:x.submittedAt,reviewedAt:x.reviewedAt,lastRequest:x.submissions?.at(-1)?.requestId})),batches:batchesOf(store).filter(x=>zero.includes(x)||transfers.some(t=>t.batchId===x.id))})).digest('hex');
  return {...payload,revision};
}

function payoutPreview(store, value, selection) {
  const date=selectedDate(value);if(!date)return {error:'日期无效'};
  const resolved=selection?resolveSession(store,date,selection):null;if(selection&&!resolved)return {error:'抢购场次无效'};
  const selected=t=>t.day===date && (!resolved || sessionIdOf(t)===resolved.id);
  const all=transfersOf(store).filter(t=>selected(t)&&t.payerId===0&&t.leg==='payout'&&t.status!=='paid');
  const eligible=[],blocked={collection:0,account:0,review:0};
  for(const t of all){const v=taskView(store,t,0,true);if(!v.collectionConfirmed)blocked.collection++;else if(['pending','rejected','review'].includes(t.status))eligible.push(t)}
  const grouped=new Map(),hash=crypto.createHash('sha256');
  for(const t of eligible){
    const key=t.payeeId;let row=grouped.get(key);
    if(!row){row={payeeId:key,payee:nameOf(store,key),memberRemark:findUser(store,key)?.memberRemark || '',transferIds:[],amountCents:0,personalNet:true};grouped.set(key,row)}
    row.transferIds.push(t.id);row.amountCents+=cents(t.amount);row.personalNet&&=Boolean(t.personalNet);
    // Hash only accounting instructions and evidence identifiers, never copy whole image-bearing records.
    hash.update(JSON.stringify([t.id,t.amount,t.status,t.payeeId,t.batchId,t.submittedAt,t.reviewedAt,paymentKey(t.payment||paymentOf(store,t.payeeId))]));
    hash.update(JSON.stringify(transfersOf(store).filter(x=>x.batchId===t.batchId&&x.leg==='collection').map(x=>[x.id,x.status])));
  }
  const rows=[...grouped.values()].map(row=>{
    const trades=tradesOf(store).filter(t=>selected(t)&&t.status!=='cancelled'&&participant(t,row.payeeId));
    const buy=trades.filter(t=>t.buyerId===row.payeeId).reduce((n,t)=>n+cents(t.amount),0),sell=trades.filter(t=>t.sellerId===row.payeeId).reduce((n,t)=>n+cents(t.amount),0);
    const {amountCents,...rest}=row;return {...rest,amount:decimal(amountCents),grossBuy:decimal(buy),grossSell:decimal(sell),netAmount:decimal(sell-buy),orderCount:trades.length};
  });
  return {date,rows,transferIds:eligible.map(t=>t.id),count:eligible.length,memberCount:rows.length,skipped:all.length-eligible.length,blocked,totalAmount:decimal(eligible.reduce((n,t)=>n+cents(t.amount),0)),revision:hash.digest('hex')};
}

export function offlineAdmin(store, route, params, actor, method, rules) {
  if (!route.startsWith('/tea/settlements')) return;
  const id = route.split('/')[3];
  if (id === 'platform-payout-all' && ['GET','PUT'].includes(method)) {
    const preview = payoutPreview(store,params.date,params.session_id); if (preview.error) return adminFail(preview.error);
    if (method === 'GET') return adminOK(preview);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(params.request_id || '')) return adminFail('缺少有效请求编号');
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([params.date,params.session_id,params.revision,params.voucher,params.bankReference,params.remark,params.confirmed])).digest('hex');
    const previous = store.state.offlineBulkPayouts?.find(x=>x.requestId===params.request_id);
    if (previous) return previous.fingerprint === fingerprint && previous.userId === actor.userId ? adminOK(previous.result,'本批平台打款已登记确认，未重复入账') : adminFail('同一请求编号不能修改打款资料');
    if (params.revision !== preview.revision) return adminFail('平台应付列表或收款资料已变化，请重新预览');
    if (!preview.count) return adminFail('所选日期没有可批量登记的平台打款');
    if (params.confirmed !== true) return adminFail('请确认已实际向本批全部收款人转账并核实到账');
    if (params.voucher && (typeof params.voucher !== 'string' || !/^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/.test(params.voucher) || params.voucher.length > 1500000)) return adminFail('可选凭证须为1MB以内图片');
    const bankReference = String(params.bankReference || '').trim(), remark = String(params.remark || '').trim();
    if (bankReference.length > 120 || !remark || remark.length > 500) return adminFail('请填写500字以内核对说明，流水号选填');
    const hash = params.voucher ? crypto.createHash('sha256').update(Buffer.from(params.voucher.split(',')[1],'base64')).digest('hex') : null;
    if (hash && store.state.voucherClaims?.[hash]) return adminFail('此凭证已用于其他付款或已被驳回，请使用本批实际打款凭证');
    const candidates = transfersOf(store).filter(t=>preview.transferIds.includes(t.id));
    const batchIds = [...new Set(candidates.map(t=>t.batchId))];
    try { for (const id of batchIds) { const batch=batchesOf(store).find(b=>b.id===id); if (!batch) throw new Error('结算批次不存在'); validateBatchInventory(store,batch); } }
    catch (error) { return adminFail(error.message); }
    const at = now();
    if (hash) (store.state.voucherClaims ||= {})[hash] = 'platform-bulk:' + params.request_id;
    // A batch receipt may name multiple recipients. Store it once and expose it only to administrators.
    (store.state.offlinePayoutProofs ||= {})[params.request_id] = { voucher:params.voucher || '', hash, bankReference, remark, at, by:actor.userName };
    for (const transfer of candidates) {
      const payment = clone(transfer.payment || paymentOf(store,transfer.payeeId));
      (transfer.submissions ||= []).push({ requestId:params.request_id, bulk:true, hash, bankReference, remark, payment, submittedBy:actor.userName, submittedAt:at, reviewedBy:actor.userName, reviewedAt:at, approvedAt:at });
      Object.assign(transfer,{ status:'paid', voucher:'', payment, paymentLockedAt:transfer.paymentLockedAt || at, bankReference, remark, rejectReason:'', submittedAt:at, reviewedBy:actor.userName, reviewedAt:at, bulkPayoutId:params.request_id });
    }
    for (const id of batchIds) if (transfersOf(store).filter(t=>t.batchId===id).every(t=>t.status==='paid')) settleBatch(store,batchesOf(store).find(b=>b.id===id),actor,remark);
    const result={ confirmed:candidates.length, totalAmount:preview.totalAmount, skipped:preview.skipped };
    (store.state.offlineBulkPayouts ||= []).push({ requestId:params.request_id,fingerprint,userId:actor.userId,by:actor.userName,at,date:preview.date,transferIds:preview.transferIds,result,bankReference,remark });
    return adminOK(result,'本批平台打款已登记并确认，未发起线上转账');
  }
  if (id==='confirm-all' && ['GET','PUT'].includes(method)) {
    const preview=confirmationPreview(store,params.date,params.session_id);if(preview.error)return adminFail(preview.error);
    if(method==='GET')return adminOK(preview);
    const previous=store.state.offlineBulkConfirmations?.find(x=>x.date===preview.date && x.revision===params.revision && x.userId===actor.userId);
    if(previous)return adminOK(previous.result,'本次批量确认已处理，未重复入账');
    if(params.revision!==preview.revision)return adminFail('待审核列表已变化，请刷新并重新确认');
    const remark=String(params.remark || '').trim().slice(0,500);if(!remark)return adminFail('请填写本次核实收款的说明');
    const candidates=transfersOf(store).filter(x=>preview.transferIds.includes(x.id));
    const batchIds=new Set([...candidates.map(x=>x.batchId),...preview.zeroBatchIds]);
    try {
      for(const batchId of batchIds) {
        const batch=batchesOf(store).find(x=>x.id===batchId);if(!batch)throw new Error('结算批次不存在');
        if(batch.zeroNet || transfersOf(store).filter(x=>x.batchId===batchId).every(x=>x.status==='paid' || preview.transferIds.includes(x.id)))validateBatchInventory(store,batch);
      }
    } catch(error) {return adminFail(error.message);}
    for(const transfer of candidates) { const result=offlineAdmin(store,'/tea/settlements/'+transfer.id,{action:'approve',remark},actor,'PUT',rules); if(result.code!==200)throw new Error('批量确认失败：'+result.msg); }
    for(const batchId of preview.zeroBatchIds)settleBatch(store,batchesOf(store).find(x=>x.id===batchId),actor,remark);
    const result={confirmed:preview.transferCount,zeroConfirmed:preview.zeroCount,skipped:preview.skippedCount,totalAmount:preview.totalAmount};
    if(!preview.transferCount && !preview.zeroCount)return adminOK(result,'暂无可确认的待审核收款');
    (store.state.offlineBulkConfirmations ||= []).push({date:preview.date,revision:params.revision,result,transferIds:preview.transferIds,zeroBatchIds:preview.zeroBatchIds,amount:preview.totalAmount,by:actor.userName,userId:actor.userId,at:now(),remark});
    return adminOK({confirmed:preview.transferCount,zeroConfirmed:preview.zeroCount,skipped:preview.skippedCount,totalAmount:preview.totalAmount},'全部待审核收款已确认');
  }
  if (id === 'generate' && method === 'PUT') { const result = generateOffline(store, params.date,null,params.session_id); return result.code === 1 ? adminOK(result.data, result.msg) : adminFail(result.msg); }
  if (!id && method === 'GET' && params.view === 'session') { const view = sessionView(store, params.date, null, rules,params.session_id); return view ? adminOK(view) : adminFail('日期或抢购场次无效'); }
  if (!id && method === 'GET' && params.view === 'batches') { const date = selectedDate(params.date); if (!date) return adminFail('日期无效'); const rows = batchesOf(store).filter(batch => batch.day === date && (!params.session_id || sessionIdOf(batch)===grabSelectionId(params.session_id))).map(batch => batchView(store, batch, true)); return adminOK({ rows, total: rows.length }); }
  if (id === 'confirm-zero' && method === 'PUT') {
    const batch = batchesOf(store).find(item => String(item.id) === String(params.batchId));
    if (!batch || !batch.zeroNet) return adminFail('仅零净额批次可确认抵扣');
    if (batch.status === 'settled') return adminOK({}, '已确认抵扣，未重复处理');
    if (!String(params.remark || '').trim()) return adminFail('请填写核实抵扣的说明');
    settleBatch(store, batch, actor, String(params.remark).slice(0, 500)); return adminOK({}, '零净额抵扣已确认，订单现可寄售');
  }
  const transfer = id ? transfersOf(store).find(item => String(item.id) === id) : null;
  if (transfer && method === 'GET') {
    if (params.view === 'details') return adminOK(offlineAdminRows(store).find(row => row.recordId === transfer.id));
    const payment = transfer.payment || paymentOf(store, transfer.payeeId);
    if (transfer.payerId === 0 && !transfer.payment && hasPayment(payment)) {
      transfer.payment = clone(payment); transfer.paymentLockedAt = now();
    }
    return adminOK(taskView(store,transfer,transfer.payerId));
  }
  if (transfer && method === 'PUT') {
    if (params.memberId && String(params.memberId) !== String(transfer.payerId)) return adminFail('付款会员与付款单不一致');
    if (params.action === 'platform-payout') {
      if (transfer.payerId !== 0 || transfer.leg !== 'payout') return adminFail('仅平台应付卖家的付款单可登记打款');
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(params.request_id || ''))) return adminFail('缺少有效请求编号');
      const prior = transfer.submissions.find(x => x.requestId === params.request_id);
      if (prior) return (prior.voucher || '') === (params.voucher || '') && prior.bankReference === String(params.bankReference || '').trim() && prior.remark === String(params.remark || '').trim().slice(0,500) ? adminOK({},'该打款已登记，未重复处理') : adminFail('同一请求编号不能更改打款资料');
      const view = taskView(store,transfer,0);
      if (!view.canRegisterPayout) return adminFail('请先确认买家向平台的付款，且仅待打款或已驳回付款单可登记');
      if (params.paymentKey !== undefined && paymentKey(view.payment) !== params.paymentKey) return adminFail('收款资料已变化，请重新打开付款单核对');
      if (params.voucher && (typeof params.voucher !== 'string' || !/^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/.test(params.voucher) || params.voucher.length > 1500000)) return adminFail('可选凭证须为1MB以内图片');
      const bankReference = String(params.bankReference || '').trim(), remark = String(params.remark || '').trim().slice(0,500);
      if (bankReference.length > 120 || !remark) return adminFail('请填写线下打款说明，流水号选填');
      const hash = params.voucher ? crypto.createHash('sha256').update(Buffer.from(params.voucher.split(',')[1],'base64')).digest('hex') : null;
      const claim = 'offline-payee:0:' + transfer.payeeId + ':' + transfer.day, existing = store.state.voucherClaims?.[hash];
      if (hash && existing && existing !== claim) return adminFail('该凭证已用于其他收付款方、日期或业务');
      const shared = hash ? transfersOf(store).filter(x => x.submissions?.some(s => s.hash === hash)) : [];
      if (shared.some(x => x.payerId !== 0 || x.payeeId !== transfer.payeeId || x.day !== transfer.day || paymentKey(x.payment || paymentOf(store,x.payeeId)) !== params.paymentKey || x.submissions.some(s => s.hash === hash && s.rejectedAt))) return adminFail('该凭证账户不一致或已驳回，请上传新的实际打款凭证');
      if (hash) (store.state.voucherClaims ||= {})[hash] = claim;
      transfer.submissions.push({ requestId:params.request_id, voucher:params.voucher, hash, bankReference, remark, submittedBy:actor.userName, submittedAt:now(), payment:clone(view.payment) });
      Object.assign(transfer,{status:'review',voucher:params.voucher,payment:clone(view.payment),bankReference,remark,rejectReason:'',submittedAt:now()});
      return adminOK({},'平台线下打款已登记，核实会员到账后确认收款');
    }
    if (!['approve','reject'].includes(params.action)) return adminFail('请选择确认收款或驳回');
    if (transfer.status === 'paid') return params.action === 'approve' ? adminOK({}, '已经确认收款，未重复处理') : adminFail('已确认收款不能驳回');
    if (!['pending','review','rejected'].includes(transfer.status) || transfer.payerId===0 && transfer.status!=='review') return adminFail('仅未确认的会员付款或已登记的平台付款可处理');
    const remark = String(params.remark || '').trim().slice(0, 500);
    if ((params.action === 'reject' || !transfer.voucher) && !remark) return adminFail('请填写线下核对说明或驳回原因');
    const batch = batchesOf(store).find(item => item.id === transfer.batchId);
    if (!batch) return adminFail('结算批次不存在');
    if (params.action === 'approve' && transfersOf(store).filter(item => item.batchId === batch.id).every(item => item === transfer || item.status === 'paid')) {
      try { validateBatchInventory(store,batch); } catch(error) { return adminFail(error.message); }
    }
    Object.assign(transfer, { status: params.action === 'approve' ? 'paid' : 'rejected', rejectReason: params.action === 'reject' ? remark : '', reviewedBy: actor.userName, reviewedAt: now(), remark });
    transfer.submissions ||= [];
    if (!transfer.submissions.length || transfer.submissions.at(-1).rejectedAt) transfer.submissions.push({manual:true,submittedBy:actor.userName,submittedAt:now()});
    const submission = transfer.submissions.at(-1); Object.assign(submission, { reviewedBy: actor.userName, reviewedAt: now(), ...(params.action === 'reject' ? { rejectedAt: now(), rejectReason: remark } : { approvedAt: now() }) });
    if (params.action === 'approve' && transfersOf(store).filter(item => item.batchId === batch.id).every(item => item.status === 'paid')) settleBatch(store, batch, actor, remark);
    return adminOK({}, params.action === 'approve' ? '已确认收款' : '已驳回，付款人可重新上传新凭证');
  }
}

export function offlineAdminRows(store, summary = false) {
  return transfersOf(store).map(transfer => {
    const batch = batchesOf(store).find(item => item.id === transfer.batchId), trades = tradesOf(store).filter(trade => batch?.tradeIds.includes(trade.id) && (!transfer.personalNet || participant(trade, transfer.payerId || transfer.payeeId)));
    return { ...taskView(store, transfer, transfer.payerId, summary), recordId: transfer.id, memberId: transfer.payerId, memberName: nameOf(store, transfer.payerId), phone: findUser(store, transfer.payerId)?.phone || '',
      pay_status: ({ pending: 0, review: 1, paid: 2, rejected: -1 })[transfer.status], pay_price: transfer.amount, ...(summary ? {} : {payment_voucher:transfer.voucher || store.state.offlinePayoutProofs?.[transfer.bulkPayoutId]?.voucher}),
      remark: transfer.rejectReason || transfer.remark || '', settlementMode: transfer.mode, orderNos: trades.map(trade => trade.orderNo), order_no: trades.map(trade => trade.orderNo).join(' / '),
      goods_name: trades.map(trade => trade.goodsName).join(' / '), create_time: transfer.createdAt, offline: true, direction: 'out' };
  });
}
