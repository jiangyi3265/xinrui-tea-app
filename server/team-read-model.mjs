// Read-only projections. Do not seed accounts, infer payments, or move money
// while preparing team and distribution pages.
import { clock, cents } from './schedule.mjs';

const amount = value => (Number.isFinite(value) ? value / 100 : 0).toFixed(2);
const sum = (items, value) => items.reduce((total, item) => total + cents(value(item) || 0), 0);
const maskMobile = value => /^\d{11}$/.test(String(value || '')) ? String(value).slice(0, 3) + '****' + String(value).slice(-4) : '';
const scope = () => ({ levels: 1, performance: '直接邀请会员已收货且余额支付的普通商城订单（不含仓库抢购）' });

function family(users, member) {
  const direct = users.filter(user => user.parentId === member.member_id && user.member_id !== member.member_id);
  const directIds = new Set(direct.map(user => user.member_id));
  const indirect = users.filter(user => directIds.has(user.parentId) && user.member_id !== member.member_id && !directIds.has(user.member_id));
  return { direct, indirect };
}
function performance(member) {
  return sum((member.orders || []).filter(order => order.receipt_status?.value === 20 && !order.warehouse_order_id && order.pay_type?.value === 2), order => order.pay_price);
}

export function teamDashboard(state, member, ts = clock.now()) {
  const users = state.users || [], byId = new Map(users.map(user => [user.member_id, user]));
  const { direct } = family(users, member);
  const members = direct.map(user => ({
    memberId: user.member_id, nickName: user.nickName || '', avatar: user.headimg || '', mobile: maskMobile(user.phone),
    performance: amount(performance(user)), inviterName: byId.get(user.parentId)?.nickName || '',
    joinedAt: user.create_time || '', relation: 'direct',
  }));
  return { asOf: new Date(ts).toISOString(), scope: scope(), summary: {
    memberCount: members.length, directCount: direct.length, indirectCount: 0,
    totalPerformance: amount(sum(members, user => user.performance)),
  }, members };
}

export function teamDistribution(state, member, ts = clock.now()) {
  const users = state.users || [], byId = new Map(users.map(user => [user.member_id, user]));
  const { direct, indirect } = family(users, member);
  const profits = member.profits || [], warehouse = member.warehouse || [];
  // Global order IDs identify the previous seller. Return only their display
  // name for an actual purchase relationship, never their account or payments.
  const inventoryOwner = new Map();
  for (const user of users) for (const item of user.warehouse || []) inventoryOwner.set(String(item.order_id), user);
  const card = (item, side) => {
    const owner = side === 'seller' ? member : item.source_order_id ? inventoryOwner.get(String(item.source_order_id)) : null;
    const buyer = side === 'buyer' ? member : item.pay_status === '已售出' ? byId.get(item.buyer_id) : null;
    const matchedProfit = profits.filter(profit => profit.type === 3 && String(profit.order_id) === String(item.order_id));
    return {
      orderId: item.order_id, orderNo: item.order_no || '', goodsId: item.goods_id, goodsName: item.goods_name || '',
      goodsImage: item.image || item.goods_image || '', quantity: Number(item.goods_num || 1),
      price: amount(cents(side === 'buyer' ? item.pay_price : item.pay_status === '已售出' ? (item.sold_price || item.sale_price || item.pay_price) : (item.sale_price || item.pay_price))),
      profit: amount(sum(matchedProfit, profit => profit.amount)),
      ownerName: owner?.nickName || (side === 'buyer' && !item.source_order_id ? '平台' : ''), buyerName: buyer?.nickName || '',
      createdAt: item.create_time || '', status: item.pay_status || '', grabDay: item.grab_day || '',
    };
  };
  return { asOf: new Date(ts).toISOString(), scope: scope(),
    summary: { totalCommission: amount(sum(profits, profit => profit.amount)), memberCount: direct.length },
    orders: {
      buyer: warehouse.filter(item => !['已取消','已拆分'].includes(item.pay_status)).map(item => card(item, 'buyer')),
      seller: warehouse.filter(item => ['寄卖中','已售出'].includes(item.pay_status)).map(item => card(item, 'seller')),
    },
  };
}
