// Member self-registration, fuel top-up / pause by administrators, and the
// daily settlement statement (对账报表) that administrators export.
import { ok, fail, now, entry, seedUser } from './demo/data.mjs';
import { passwordHash, passwordMatches } from './store.mjs';
import { findByField } from './clone-state.mjs';
import { cents, dayKey, dayStart, fuelFee, clock } from './schedule.mjs';

const DEFAULT_AVATAR = '/h5/static/img/photo.e65d4f32.png';
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[<>\x00-\x1f]/.test(value);
// Private administrator notes are projected only into administrator responses.
export const memberRemarkValid = value => typeof value === 'string' && value.length <= 100 && !/[<>\x00-\x1f\x7f]/.test(value);
export const loginPasswordValid = value => typeof value === 'string' && /^\d{6}$/.test(value);

// Accounts are registered by the users themselves; no SMS provider is involved,
// and identity is verified manually before the first grab.
export function registerMember(store, p, rules) {
  const today = dayKey(Date.now());
  const registered = store.state.registrations?.[today] || 0;
  if (rules.registerDailyLimit <= 0) return fail('自助注册暂未开放，请联系管理员');
  if (registered >= rules.registerDailyLimit) return fail('今日注册人数已达上限，请明天再试或联系管理员');
  const phone = String(p.mobile || p.phone || '');
  if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请输入正确的手机号');
  const password = String(p.password || '');
  if (!loginPasswordValid(password)) return fail('请设置6位数字登录密码');
  const confirm = p.rest_password ?? p.real_pwd;
  if (confirm !== undefined && confirm !== password) return fail('两次输入的密码不一致');
  const nickName = String(p.nickname || p.nickName || '').trim() || '会员' + phone.slice(-4);
  if (!text(nickName, 40)) return fail('昵称不能为空且不超过 40 字');
  if (store.state.users.some(u => u.phone === phone)) return fail('该手机号已注册，请直接登录');
  const code = String(p.invi_code || p.invitationCode || '').trim();
  const parent = code ? store.state.users.find(u => u.invitation_code === code && u.status !== '1') : null;
  if (code && !parent) return fail('邀请码不正确或邀请人已被暂停');
  const member = { member_id: store.id(), phone, nickName, passwordHash: passwordHash(password), amount: '0.00', score: '0.00', e_card_number: '0.00',
    status: '0', advanceMinutes: 0, headimg: DEFAULT_AVATAR, create_time: now(), registered_by: 'self' };
  member.invitation_code = 'M' + member.member_id;
  member.parentId = parent?.member_id || 0;
  seedUser(store, member);
  store.state.users.push(member);
  store.state.registrations = { [today]: registered + 1 };
  return ok({ token: store.login(member) }, '注册成功');
}

export function loginMember(store, p) {
  if (String(p.password || '').length > 128) return fail('账号或密码不正确');
  const member = findByField(store.state.users, 'phone', p.phone);
  if (!member || !(store.checkLoginPassword ?? passwordMatches)(p.password, member.passwordHash)) return fail('账号或密码错误，或账号已停用');
  if (member.status === '1' || member.deletedAt) return fail('账号已被暂停使用，请联系管理员');
  // A legacy member receives its defaults on login. Other records are still
  // normalized by the business operations that consume them.
  seedUser(store, member);
  return ok({ token: store.login(member) }, '登录成功');
}

const adminOK = (data = {}, msg = '操作成功') => ({ code: 200, msg, data });
const adminFail = msg => ({ code: 400, msg, data: {} });

// Fuel is topped up offline through the member's upline and recorded here.
export function rechargeFuel(store, member, p, actor) {
  return adjustFuel(store, member, p, actor, false);
}

export function deductFuel(store, member, p, actor) {
  return adjustFuel(store, member, p, actor, true);
}

// Corrections append a signed ledger entry; the original recharge remains auditable.
function adjustFuel(store, member, p, actor, deduct) {
  const amount = String(p.amount ?? '');
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > 1000000) return adminFail('金额须大于 0、不超过 1000000 元，最多两位小数');
  const remark = typeof p.remark === 'string' ? p.remark.trim() : '';
  if (deduct && !remark) return adminFail('请填写核减原因');
  if (!text(p.remark || (deduct ? '' : '线下收款'), 200)) return adminFail('备注须为200字以内的纯文本');
  // Old recharge clients remain compatible. All new clients send a stable ID,
  // and deductions require one so a lost response never results in a second debit.
  if ((deduct || p.request_id !== undefined) && (typeof p.request_id !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(p.request_id))) return adminFail('缺少有效请求编号，请重新打开窗口');
  const delta = (deduct ? -1 : 1) * cents(amount);
  const previous = p.request_id && (member.ledger || []).find(row => row.fuelRequestId === p.request_id);
  if (previous) return cents(previous.amount) === delta && previous.fuelRemark === remark
    ? adminOK({ fuel: member.e_card_number, ledgerId: previous.id }, '该笔燃料费调整已完成，未重复处理')
    : adminFail('该请求已按原金额和原因完成，请关闭窗口核对余额后再操作');
  const before = cents(member.e_card_number);
  if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(before + delta)) return adminFail('燃料费余额异常，请先核对账户流水');
  if (before + delta < 0) return adminFail(`可用燃料费仅 ${member.e_card_number} 元，核减金额不能超过当前余额`);
  member.ledger ||= [];
  entry(store, member, 'e_card_number', delta / 100, (deduct ? '燃料费核减（后台）' : '燃料费充值（后台）') + (remark ? '：' + remark : ''), '');
  member.e_card_number = ((before + delta) / 100).toFixed(2);
  Object.assign(member.ledger[0], { balance: member.e_card_number, beforeBalance: (before / 100).toFixed(2), operator: actor.userName,
    fuelRemark: remark, ...(p.request_id ? { fuelRequestId: p.request_id } : {}) });
  return adminOK({ fuel: member.e_card_number, ledgerId: member.ledger[0].id }, deduct ? '燃料费已核减并记录流水' : '燃料费已充值');
}

export function revokeMemberSessions(store, memberId) {
  for (const [token, session] of Object.entries(store.state.sessions)) {
    if (String(session.memberId) === String(memberId)) delete store.state.sessions[token];
  }
}

export function pauseMember(store, member, pause, reason) {
  // Older releases kept sessions while paused. Discard those on reactivation too.
  if (pause || member.status === '1') revokeMemberSessions(store, member.member_id);
  member.status = pause ? '1' : '0';
  if (pause) Object.assign(member, { pausedAt: now(), pauseReason: String(reason || '').slice(0, 200) });
  else delete member.pauseReason;
  return adminOK({}, pause ? '账号已暂停使用，已登录的会话立即失效' : '账号已恢复使用');
}

export function setAdvanceMinutes(member, value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10) return adminFail('提前抢购时间须为 0 至 10 分钟的整数');
  member.advanceMinutes = value;
  return adminOK({ advanceMinutes: value }, '提前抢购时间已保存');
}

export function setGrabLimit(member, value) {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > 100)) return adminFail('会员限抢单量须为 0 至 100 的整数，或使用全局设置');
  if (value === null) delete member.grabLimit;
  else member.grabLimit = value;
  return adminOK({ grabLimit: value }, '会员限抢单量已保存');
}

export function deleteMember(store, member, actor, params) {
  if (member.deletedAt) return adminOK({}, '会员已删除，未重复处理');
  if (String(params.confirmMemberId) !== String(member.member_id)) return adminFail('请确认要删除的会员');
  const unresolved = (store.state.offlineTrades || []).some(t => [t.buyerId,t.sellerId].includes(member.member_id) && !['settled','cancelled'].includes(t.status))
    || (store.state.offlineTransfers || []).some(t => [t.payerId,t.payeeId].includes(member.member_id) && t.status !== 'paid')
    || member.warehouse.some(w => !['已取消','已拆分','已售出','已提货'].includes(w.pay_status))
    || member.withdrawals.some(w => [0,2].includes(w.status))
    || member.recharges.some(w => w.status === 0)
    || member.orders.some(o => !['cancelled','completed'].includes(o.status))
    || (store.state.auctionBids || []).some(b => String(b.userId) === String(member.member_id) && store.state.auctions?.some(a => a.auctionId === b.auctionId && ['scheduled','running'].includes(a.status)));
  if (unresolved) return adminFail('该会员存在未结清款项、在库商品或待处理订单，请结清后再删除');
  Object.assign(member,{status:'1',deletedAt:now(),deletedBy:actor.userName});
  revokeMemberSessions(store, member.member_id);
  return adminOK({},'会员已删除并禁止登录，历史账目和团队关系保留');
}

// Report nets include fuel. Cash tasks remain separate because fuel has already
// been charged from the fuel balance. Splits never create a second purchase.
export function dailyStatement(store, rules, date) {
  const target = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : dayKey(clock.now());
  const previous = dayKey(dayStart(Date.parse(target + 'T00:00:00+08:00')) - 1);
  const trades=(store.state.offlineTrades || []).filter(t=>t.status!=='cancelled');
  const sourceIds=new Set(trades.map(t=>t.sourceOrderId).filter(Boolean));
  const sessions=Object.values(store.state.offlineSessions || {}).filter(s=>s.day===target && s.status!=='cancelled');
  const rows=store.state.users.map(u=>{
    const mine=trades.filter(t=>t.buyerId===u.member_id || t.sellerId===u.member_id);
    const bought=day=>mine.filter(t=>t.day===day && t.buyerId===u.member_id).reduce((sum,t)=>sum+cents(t.amount),0)
      +u.warehouse.filter(w=>w.grab_day===day && !w.offlineTradeId && !w.autoSplitParentOrderId && w.pay_status!=='已取消' && (w.pay_status!=='已拆分' || w.splitChildIds)).reduce((sum,w)=>sum+cents(w.pay_price),0);
    const sold=day=>mine.filter(t=>t.day===day && t.sellerId===u.member_id).reduce((sum,t)=>sum+cents(t.amount),0)
      +u.warehouse.filter(w=>w.sold_day===day && w.pay_status==='已售出' && !sourceIds.has(w.order_id)).reduce((sum,w)=>sum+cents(w.sold_price || w.sale_price),0);
    const buy=bought(target),sell=sold(target),prevBuy=bought(previous),diff=sell-buy;
    const purchaseIds=new Set(u.warehouse.filter(w=>w.grab_day===target).map(w=>w.order_id));
    const purchases=u.warehouse.filter(w=>w.grab_day===target && !w.autoSplitParentOrderId && w.pay_status!=='已取消'
      && !purchaseIds.has(w.parent_order_id));
    const fuel=purchases.reduce((sum,w)=>sum+cents(w.fuel_paid ?? fuelFee(Number(w.pay_price),rules)),0);
    const actual=diff-fuel;
    const transfers=(store.state.offlineTransfers || []).filter(t=>t.day===target && [t.payerId,t.payeeId].includes(u.member_id));
    const todayTrades=mine.filter(t=>t.day===target), pendingBySession=new Map();
    for(const t of todayTrades.filter(t=>!t.batchId)) {
      const key=t.sessionId || 'default';
      pendingBySession.set(key,(pendingBySession.get(key)||0)+(t.sellerId===u.member_id?cents(t.amount):0)-(t.buyerId===u.member_id?cents(t.amount):0));
    }
    const outstanding=side=>transfers.filter(t=>t[side]===u.member_id && t.status!=='paid').reduce((sum,t)=>sum+cents(t.amount),0);
    // Reopening must not make already-paid original trades payable again, or
    // offset independent session payment sheets before the new batch is frozen.
    const projected=side=>[...pendingBySession.values()].reduce((sum,net)=>sum+Math.max(0,side==='payerId'?-net:net),0);
    return {memberId:u.member_id,nickName:u.nickName,memberRemark:u.memberRemark||'',phone:u.phone,deleted:Boolean(u.deletedAt),
      prevBuy:prevBuy/100,sell:sell/100,buy:buy/100,diff:diff/100,fuel:fuel/100,actual:actual/100,
      payable:Math.max(0,-actual)/100,receivable:Math.max(0,actual)/100,
      outstandingPayable:(outstanding('payerId')+projected('payerId'))/100,
      outstandingReceivable:(outstanding('payeeId')+projected('payeeId'))/100,remark:''};
  }).filter(row=>row.prevBuy || row.sell || row.buy);
  const keys=['prevBuy','sell','buy','diff','fuel','actual','payable','receivable','outstandingPayable','outstandingReceivable'];
  const frozen=sessions.length>0 && sessions.every(s=>s.status==='frozen');
  const phase=frozen?'frozen':sessions.some(s=>clock.now()<=s.endAt)?'collecting':sessions.length?'cancelling':'empty';
  return {date:target,previousDate:previous,count:rows.length,memberTotal:store.state.users.filter(u=>!u.deletedAt).length,
    phase,generatedAt:new Date(clock.now()).toISOString(),
    explanation:'差额＝当天卖出－当天买入；报表净额＝差额－燃料费，正数为当天净应收，负数取绝对值为当天净应付。新抢购燃料费逐单四舍五入保留两位小数，已收费用沿用原记录。燃料费已从燃料费余额扣除，实际转账仍按商品差额，未确认应付、应收显示实际付款单金额，避免重复扣费。',
    totals:Object.fromEntries(keys.map(key=>[key,rows.reduce((sum,row)=>sum+cents(row[key]),0)/100])),rows};
}
