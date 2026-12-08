import { clock, dayKey, cents } from './schedule.mjs';

const fields = ['consignmentProfit','distributionProfit','profit','fuelCharged','fuelRefunded','fuelNet','fuelRecharged','fuelDeducted','fuelOther'];
const empty = () => Object.fromEntries(fields.map(key => [key,0]));
// Legacy ledger timestamps without a zone are Beijing local time. ISO records
// with an explicit zone must be converted before selecting the calendar month.
function ledgerMonth(value) {
  const text = String(value || '');
  const local = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(text);
  if (!local && !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return '';
  const ts = Date.parse(local ? text.replace(' ','T') + '+08:00' : text);
  return Number.isFinite(ts) ? dayKey(ts).slice(0,7) : '';
}

export function monthlyMemberStats(store, params = {}) {
  const month = params.month === undefined ? dayKey(clock.now()).slice(0,7) : params.month;
  if (typeof month !== 'string' || !/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) return {code:400,msg:'请选择有效的统计月份（YYYY-MM）',data:{}};
  const keyword = String(params.keyword || '').trim().toLowerCase();
  const memberId = String(params.memberId || '');
  const totals = empty(), rows = [];
  let invalidRecords = 0;
  for (const member of store.state.users) {
    if (memberId && String(member.member_id) !== memberId) continue;
    if (keyword && ![member.member_id,member.nickName,member.phone,member.memberRemark].some(v=>String(v || '').toLowerCase().includes(keyword))) continue;
    const values = empty(); let records = 0;
    for (const record of member.ledger || []) {
      const remark = String(record.remark || record.remarks || '');
      const consign = record.field === 'score' && remark === '寄售利润';
      const distribution = record.field === 'amount' && remark === '订单收货分佣';
      if (!consign && !distribution && record.field !== 'e_card_number') continue;
      const recordMonth = ledgerMonth(record.create_time);
      if (!recordMonth) { invalidRecords++; continue; }
      if (recordMonth !== month) continue;
      const amount = record.amount;
      if (amount === null || amount === undefined || amount === '' || !Number.isSafeInteger(cents(amount))) { invalidRecords++; continue; }
      const value = cents(amount); records++;
      if (consign) values.consignmentProfit += value;
      else if (distribution) values.distributionProfit += value;
      else if (remark === '抢购燃料费' && value <= 0) values.fuelCharged -= value;
      else if (remark === '取消抢购退回燃料费' && value >= 0) values.fuelRefunded += value;
      else if (remark.startsWith('燃料费充值（后台）') && value >= 0) values.fuelRecharged += value;
      else if (remark.startsWith('燃料费核减（后台）') && value <= 0) values.fuelDeducted -= value;
      else values.fuelOther += value;
    }
    if (member.deletedAt && !records) continue;
    values.profit = values.consignmentProfit + values.distributionProfit;
    values.fuelNet = values.fuelCharged - values.fuelRefunded;
    for (const key of fields) totals[key] += values[key];
    rows.push({memberId:member.member_id,nickName:member.nickName,memberRemark:member.memberRemark || '',phone:member.phone,deleted:!!member.deletedAt,records,...Object.fromEntries(fields.map(key=>[key,values[key]/100]))});
  }
  rows.sort((a,b)=>b.profit-a.profit || b.fuelNet-a.fuelNet || a.memberId-b.memberId);
  return {code:200,msg:'操作成功',data:{month,rows,count:rows.length,invalidRecords,totals:Object.fromEntries(fields.map(key=>[key,totals[key]/100])),
    explanation:'按北京时间的实际入账月份统计。利润合计＝寄售利润＋分销收益，不含充值或未入账利润；燃料费净扣除＝扣除－取消退回，跨月退款记在退款月，可能为负数。充值、后台核减和其他变动（含转赠）单列，不计入燃料费净扣除。已删除会员的历史流水保留。'}};
}
