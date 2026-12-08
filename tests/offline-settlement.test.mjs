import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../server/store.mjs';
import { sharedAdmin, sharedH5 } from '../server/shared-api.mjs';
import { defaults } from '../server/workflows.mjs';
import { clock, dayKey, windowOf } from '../server/schedule.mjs';

const realClock = clock.now;
after(() => { clock.now = realClock; });
const at = (hm, day = '2026-10-05') => { clock.now = () => Date.parse(day + 'T' + hm + ':00+08:00'); };
const bank = name => ({ bank: '验收银行', bank_name: name, bank_card: '6222000000000000' });

test('summary payment lists omit image bodies while original vouchers and details remain intact', () => {
  const f = setup('perOrder', false);
  f.buy(1, f.list(0, 103)); at('09:37'); f.h5('/settlement/generate', {}, 1);
  const transfer = f.state.offlineTransfers.find(t => t.leg === 'collection');
  const image = f.upload(1, 'large-receipt-' + 'A'.repeat(500000));
  assert.equal(f.h5('/settlement/voucher', { transferId: transfer.id, payment_voucher: image, request_id: 'summary-receipt' }, 1).code, 1);
  const full = f.admin('/settlements').data.rows;
  const before = JSON.stringify(f.state);
  const summary = f.admin('/settlements', { summary: '1' }).data.rows;
  const row = summary.find(x => x.recordId === transfer.id);
  assert.equal(row.hasVoucher, true); assert.equal(row.payment_voucher, undefined); assert.equal(row.voucher, undefined);
  assert.deepEqual(summary.map(x => x.recordId), full.map(x => x.recordId));
  assert.equal(row.pay_price, full.find(x => x.recordId === transfer.id).pay_price);
  assert(JSON.stringify(summary).length < JSON.stringify(full).length / 10);
  const detail = f.admin('/settlements/' + transfer.id, { view: 'details' }).data;
  assert.equal(detail.payment_voucher, image); assert.equal(detail.recordId, transfer.id);
  assert.equal(JSON.stringify(f.state), before, 'lazy detail reads must not change money, payment instructions or receipts');
});

test('read-only payment details do not lock a newly completed platform payout account', () => {
  const f = setup('perOrder', false); f.users[0].payment = {};
  f.buy(1, f.list(0, 103)); at('09:37'); f.h5('/settlement/generate', {}, 1);
  const payout = f.state.offlineTransfers.find(t => t.leg === 'payout');
  f.users[0].payment = bank('后补账户');
  assert.equal(f.admin('/settlements/' + payout.id, { view: 'details' }).code, 200);
  assert.equal(payout.payment, undefined);
  assert.equal(f.admin('/settlements/' + payout.id).code, 200);
  assert.equal(payout.payment.bank_name, '后补账户', 'explicit payout entry retains its account locking behavior');
});

function platformProof(f,transfer,label='proof-'+transfer.id) {
  const view=f.admin('/settlements/'+transfer.id).data;
  return {action:'platform-payout',request_id:'platform-'+label,voucher:'data:image/png;base64,'+Buffer.from(label).toString('base64'),bankReference:'bank-'+label,remark:'隔离凭证核实',paymentKey:JSON.stringify(Object.fromEntries(Object.entries(view.payment).sort(([a],[b])=>a.localeCompare(b))))};
}

test('bulk platform payout confirms only eligible platform legs, stores evidence once and never exposes all recipients receipt to a member',()=>{
  const f=setup('perOrder',false);f.buy(1,f.list(0,103));f.buy(1,f.list(3,206));at('09:37');f.h5('/settlement/generate',{},1);
  assert.equal(f.admin('/settlements/platform-payout-all').data.count,0);
  for(const t of f.state.offlineTransfers.filter(t=>t.leg==='collection')){f.voucher(1,t.id);f.approve(t)}
  const preview=f.admin('/settlements/platform-payout-all').data;assert.equal(preview.count,2);assert.equal(preview.totalAmount,'309.00');
  const body={revision:preview.revision,request_id:'batch-payout-0001',voucher:'data:image/png;base64,'+Buffer.from('batch-proof').toString('base64'),bankReference:'batch-bank-1',remark:'逐一核实实际到账',confirmed:true};
  const before=JSON.stringify(f.state);
  for(const change of [{confirmed:false},{revision:'stale'},{voucher:'not-image'},{remark:''}]){assert.equal(f.admin('/settlements/platform-payout-all',{...body,...change},'PUT').code,400);assert.equal(JSON.stringify(f.state),before)}
  assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').data.confirmed,2);assert.equal(f.users[0].score,'1.00');assert.equal(f.users[3].score,'2.00');
  assert.equal(Object.keys(f.state.offlinePayoutProofs).length,1);assert.equal(JSON.stringify(f.state).split(body.voucher).length-1,1);
  for(const t of f.state.offlineTransfers.filter(t=>t.leg==='payout')){assert.equal(t.status,'paid');assert.equal(f.admin('/settlements/'+t.id,{view:'details'}).data.payment_voucher,body.voucher);const receiver=f.users.findIndex(u=>u.member_id===t.payeeId);assert(!JSON.stringify(f.h5('/settlement/transfer',{transferId:t.id},receiver)).includes(body.voucher))}
  const after=JSON.stringify(f.state);assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,200);assert.equal(JSON.stringify(f.state),after);assert.equal(f.admin('/settlements/platform-payout-all',{...body,remark:'different'},'PUT').code,400);
});

test('bulk platform payout rejects changed receiving accounts and inconsistent inventory without partial money changes',()=>{
  const f=setup('perOrder',false);f.users[0].payment={};f.buy(1,f.list(0,103));at('09:37');f.h5('/settlement/generate',{},1);
  for(const t of f.state.offlineTransfers.filter(t=>t.leg==='collection')){f.voucher(1,t.id);f.approve(t)}
  assert.equal(f.admin('/settlements/platform-payout-all').data.count,1,'missing account no longer blocks a manual payout');f.users[0].payment=bank('补齐');
  const preview=f.admin('/settlements/platform-payout-all').data;
  const body={revision:preview.revision,request_id:'batch-payout-0002',voucher:'data:image/png;base64,'+Buffer.from('batch-proof-2').toString('base64'),bankReference:'batch-bank-2',remark:'核实',confirmed:true};
  f.users[0].payment.bank_name='changed';assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,400);
  body.revision=f.admin('/settlements/platform-payout-all').data.revision;f.users[1].warehouse=[];const before=JSON.stringify(f.state);assert.equal(f.admin('/settlements/platform-payout-all',body,'PUT').code,400);assert.equal(JSON.stringify(f.state),before);
});

test('new platform clearing bulk confirmation completes collection first and payout later without premature profit',()=>{
  const f=setup('perOrder',false),{state,users,buy,list,h5,admin,voucher}=f;
  buy(1,list(0,103));buy(1,list(0,206));at('09:37');h5('/settlement/generate',{},1);
  const collections=state.offlineTransfers.filter(t=>t.leg==='collection'),payouts=state.offlineTransfers.filter(t=>t.leg==='payout');
  const image=f.upload(1,'buyer-merged-to-platform');
  assert.equal(h5('/settlement/voucher',{transferIds:collections.map(x=>x.id),payment_voucher:image,request_id:'buyer-merged-request'},1).code,1);
  let preview=admin('/settlements/confirm-all').data;
  assert.equal(preview.totalAmount,'309.00');assert.equal(preview.transferCount,2);assert.equal(preview.skippedCount,2);
  assert.equal(admin('/settlements/confirm-all',{revision:preview.revision,remark:'隔离核实平台收到买款'},'PUT').code,200);
  assert.equal(users[0].score,'0.00');assert(state.offlineBatches.every(x=>x.status==='pending'));
  for(const transfer of payouts)assert.equal(admin('/settlements/'+transfer.id,platformProof(f,transfer,'platform-merged-seller'),'PUT').code,200);
  preview=admin('/settlements/platform-payout-all').data;assert.equal(preview.totalAmount,'309.00');
  assert.equal(admin('/settlements/confirm-all').data.transferCount,0,'collection confirmation cannot also pay platform liabilities');
  const body={revision:preview.revision,remark:'隔离核实两笔卖家到账',request_id:'manual-review-payouts',confirmed:true};
  assert.equal(admin('/settlements/platform-payout-all',body,'PUT').code,200);
  assert.equal(users[0].score,'3.00');assert.equal(users[0].profits.length,2);assert(state.offlineBatches.every(x=>x.status==='settled'));
  const before=JSON.stringify(state);assert.equal(admin('/settlements/platform-payout-all',body,'PUT').code,200);assert.equal(JSON.stringify(state),before);
});

test('platform payout rejects reused rejected proof and other recipients while new proof settles once',()=>{
  const f=setup('perOrder',false),{state,users,buy,list,h5,admin,voucher,approve}=f;
  buy(1,list(0,103));buy(1,list(3,206));at('09:37');h5('/settlement/generate',{},1);
  const collections=state.offlineTransfers.filter(t=>t.leg==='collection'),payouts=state.offlineTransfers.filter(t=>t.leg==='payout');
  for(const t of collections){assert.equal(voucher(1,t.id).code,1);assert.equal(approve(t).code,200)}
  const body=platformProof(f,payouts[0],'original-platform-proof');assert.equal(admin('/settlements/'+payouts[0].id,body,'PUT').code,200);
  assert.equal(admin('/settlements/'+payouts[0].id,{action:'reject',remark:'金额不符'},'PUT').code,200);
  assert.equal(admin('/settlements/'+payouts[0].id,{...body,request_id:'new-rejected-request'},'PUT').code,400);
  assert.equal(admin('/settlements/'+payouts[1].id,{...platformProof(f,payouts[1]),voucher:body.voucher},'PUT').code,400);
  assert.equal(users[0].score,'0.00');assert.equal(users[3].score,'0.00');
  assert.equal(admin('/settlements/'+payouts[0].id,platformProof(f,payouts[0],'new-platform-proof'),'PUT').code,200);
  assert.equal(approve(payouts[0]).code,200);assert.equal(approve(payouts[0]).code,200);assert.equal(users[0].score,'1.00');assert.equal(users[3].score,'0.00');
});

test('completing missing seller account locks the administrator-viewed payout instructions before rotation',()=>{
  const f=setup('perOrder',false),{state,users,buy,list,h5,admin,voucher,approve}=f;
  users[0].payment={};buy(1,list(0,103));at('09:37');h5('/settlement/generate',{},1);
  const [collection,payout]=state.offlineTransfers;voucher(1,collection.id);approve(collection);
  assert.equal(admin('/settlements/'+payout.id).data.missingPayment,true);assert.equal(payout.payment,undefined);
  users[0].payment=bank('补齐卖家');const body=platformProof(f,payout);assert(payout.paymentLockedAt);
  users[0].payment={...bank('更换卖家'),bank_card:'6222111111111111'};
  assert.equal(admin('/settlements/'+payout.id).data.payment.bank_name,'补齐卖家');
  assert.equal(admin('/settlements/'+payout.id,body,'PUT').code,200);assert.equal(approve(payout).code,200);
  assert.equal(payout.submissions[0].payment.bank_name,'补齐卖家');
});

test('new per-order receipts are collected and paid by platform with two independently confirmed legs', () => {
  const f = setup('perOrder',false), {state,users,h5,admin,buy,list,voucher,approve} = f;
  const source = list(0,103), id = buy(1,source).data.order_id;
  at('09:37'); assert.equal(h5('/settlement/generate',{},1).code,1);
  const [collection,payout] = state.offlineTransfers;
  assert.deepEqual([collection.payerId,collection.payeeId,payout.payerId,payout.payeeId],[users[1].member_id,0,0,users[0].member_id]);
  assert.equal(collection.amount,payout.amount);
  assert.equal(h5('/settlement/session',{},0).data.tasks[0].payerName,'平台');
  assert.equal(h5('/settlement/session',{},1).data.tasks[0].payeeName,'平台收款');
  assert.equal(h5('/settlement/transfer',{transferId:payout.id},2).code,0);
  const image = 'data:image/png;base64,' + Buffer.from('platform-proof').toString('base64');
  const view = admin('/settlements/'+payout.id).data;
  const body = {action:'platform-payout',request_id:'platform-receipt-1',voucher:image,bankReference:'actual-reference',remark:'隔离验证实际到账',paymentKey:JSON.stringify(Object.fromEntries(Object.entries(view.payment).sort(([a],[b])=>a.localeCompare(b))))};
  assert.equal(admin('/settlements/'+payout.id,body,'PUT').code,400,'cannot register payout before buyer receipt');
  assert.equal(admin('/settlements/'+collection.id,{action:'approve',remark:''},'PUT').code,400,'manual confirmation requires an audit explanation');
  assert.equal(voucher(1,collection.id).code,1); assert.equal(approve(collection).code,200);
  const goods = users[1].warehouse.find(x=>x.order_id===id);
  assert.equal(goods.settlement_state,'pending'); assert.equal(users[0].score,'0.00');
  assert.equal(admin('/warehouse/consign-all',{},'PUT').data.items,0);
  assert.equal(admin('/settlements/'+payout.id,{...body,voucher:'invalid'},'PUT').code,400);
  assert.equal(admin('/settlements/'+payout.id,{...body,paymentKey:'changed'},'PUT').code,400);
  assert.equal(admin('/settlements/'+payout.id,body,'PUT').code,200);
  assert.equal(admin('/settlements/'+payout.id,body,'PUT').code,200,'retry does not duplicate proof');
  assert.equal(payout.submissions.length,1); assert.equal(goods.settlement_state,'pending');
  assert.equal(approve(payout).code,200); assert.equal(approve(payout).code,200);
  assert.equal(goods.settlement_state,'settled'); assert.equal(users[0].score,'1.00'); assert.equal(users[0].profits.length,1);
  assert.equal(source.pay_status,'已售出'); assert.equal(admin('/warehouse/consign-all',{},'PUT').data.items,1);
});

test('team net mode continues to show the real individual payer and personal receiving code', () => {
  const {state,users,h5,buy,list} = setup('teamNet',false);
  buy(1,list(0,103)); at('09:37'); assert.equal(h5('/settlement/generate',{},1).code,1);
  assert.equal(state.offlineTransfers.length,1);
  const task = h5('/settlement/session',{},0).data.tasks[0];
  assert.equal(task.payerId,users[1].member_id); assert.equal(task.payerName,users[1].nickName); assert.equal(task.payeeId,users[0].member_id);
  assert.equal(task.payment.bank_name,users[0].nickName);
});

test('all-member warehouse and ledger pages sort newest first and exact member filters retain pagination', () => {
  const {users,admin} = setup('perOrder',false);
  users.forEach((u,i)=>{
    u.warehouse = Array.from({length:12},(_,j)=>({order_id:1000+i*100+j,order_no:'W'+i+j,create_time:`2026-10-${String(1+i).padStart(2,'0')} 12:00:00`,pay_status:'结算完毕'}));
    u.ledger = Array.from({length:12},(_,j)=>({id:2000+i*100+j,title:'测试流水',create_time:`2026-10-${String(1+i).padStart(2,'0')}T04:00:00.000Z`}));
  });
  for(const resource of ['warehouse','ledger']) {
    const all = admin('/'+resource,{pageNum:1,pageSize:10}).data;
    assert.equal(all.total,60); assert.equal(all.rows[0].memberId,users[4].member_id); assert.equal(all.memberOptions.length,5);
    const one = admin('/'+resource,{memberId:users[2].member_id,pageNum:2,pageSize:10}).data;
    assert.equal(one.total,12); assert.equal(one.rows.length,2); assert(one.rows.every(x=>x.memberId===users[2].member_id));
    assert.equal(admin('/'+resource,{keyword:users[1].phone}).data.total,12);
  }
});

test('payment review interleaves all members and UTC and Beijing dates in descending actual time',()=>{
  const {users,admin} = setup('perOrder',false);
  users[0].settlements = [{id:1,create_time:'2026-10-03 09:00:00',pay_status:0},{id:2,create_time:'2026-10-10 09:00:00',pay_status:0}];
  users[1].settlements = [{id:3,create_time:'2026-10-10T01:01:00.000Z',pay_status:0},{id:4,create_time:'2026-10-10T02:59:00.000Z',pay_status:0}];
  assert.deepEqual(admin('/settlements').data.rows.map(x=>x.recordId),[4,3,2,1]);
});

test('member consignment lots appear before platform stock and remain individually purchasable',()=>{
  const {users,admin,h5,list} = setup('perOrder',false);
  for(let i=0;i<20;i++) admin('/products',{goods_name:'平台'+i,price:100,stock:5},'POST');
  const first=list(0,103),second=list(0,206);
  const rows=h5('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab',page:1},1).data.list;
  assert.equal(rows.total,22); assert.deepEqual(rows.data.slice(0,2).map(x=>x.order_id),[second.order_id,first.order_id]);
  assert(rows.data.slice(0,2).every(x=>x.source==='consignment'));
  const own=h5('/loodgoods/getCategoryGoodsList',{specialarea_id:'grab',page:1},0).data.list;
  assert.equal(own.total,22,'seller sees their own consignments alongside all other stock');
  assert(own.data.slice(0,2).every(x=>x.is_own===true));
  assert(rows.data.every(x=>x.is_own===false));
  assert.equal(h5('/order/toAddOrder',{order_id:first.order_id,goods_id:first.goods_id},0).code,0,'viewing own consignment never permits self-purchase');
});
function setup(mode = 'perOrder', legacy = true) {
  const state = { users: [], sessions: {}, nextId: 100, catalog: [], auctions: [], auctionBids: [], adminNotices: [], content: {} };
  const store = createMemoryStore(state, () => {}, 'shared');
  const admin = (route, params = {}, method = 'GET') => sharedAdmin(store, '/tea' + route, params, { userName: '财务验收', userId: 1 }, method);
  const h5 = (route, params = {}, index = 0, method = 'POST') => sharedH5(store, route, params, typeof index === 'number' ? tokens[index] : index, method);
  for (let i = 0; i < 5; i++) admin('/members', { phone: '1990000000' + i, nickName: ['团长A','直属B','孙C','曾孙D','外团E'][i], password: '135790', payPassword: '246810', invitationCode: i > 0 && i < 4 ? state.users[i - 1].invitation_code : '' }, 'POST');
  const users = state.users, tokens = users.map(user => store.login(user));
  for (const user of users) { user.amount = '5000.00'; user.e_card_number = '500.00'; user.score = '0.00'; user.certification = { status: '已通过' }; user.payment = bank(user.nickName); }
  state.content.store.pay = bank('平台');
  assert.equal(admin('/content/business', { revision: admin('/content').data.rows.find(row=>row.id==='business').revision, value: { ...defaults, settlementMode: mode } }, 'PUT').code, 200);
  at('09:31');
  const list = (index, price, day = '2026-10-04') => {
    const id = store.id(), item = { order_id: id, order_no: 'W' + id, member_id: users[index].member_id, goods_id: 900, goods_name: '历史已付款茶', image: '/tea.png', goods_num: 1, pay_price: (price / 1.03).toFixed(2), sale_price: price.toFixed(2), pay_status: '寄卖中', is_consignment: 1, is_delivery: 0, grab_day: day, create_time: day + ' 09:31:00' };
    users[index].warehouse.push(item); return item;
  };
  const buy = (index, item, request_id = 'purchase-' + item.order_id + '-' + index) => {
    // Existing fixtures exercise historical direct transfers, which must remain
    // unchanged after the new platform-clearing release.
    const day = dayKey(clock.now());
    if (day === '2026-10-05' && mode === 'perOrder' && !state.offlineSessions?.[day]) {
      state.offlineSessions ||= {};
      state.offlineSessions[day] = { day,mode,routingVersion:legacy?1:2,grabStart:defaults.grabStart,grabEnd:defaults.grabEnd,grabSaturday:false,grabSunday:false,status:'collecting',endAt:windowOf(defaults,'grab').end,createdAt:new Date(clock.now()).toISOString() };
    }
    return h5('/order/toAddOrder', { order_id: item.order_id, request_id }, index);
  };
  const upload = (index, label) => {
    const image = 'data:image/png;base64,' + Buffer.from(label).toString('base64');
    assert.equal(h5('/_upload', { image }, index).code, 1); return image;
  };
  const voucher = (index, transferId, label = 'receipt-' + transferId) => h5('/settlement/voucher', { transferId, payment_voucher: upload(index, label), request_id: 'request-' + label }, index);
  const approve = transfer => admin('/settlements/' + transfer.id, { action: 'approve', memberId: transfer.payerId, remark: '已核实银行收款' }, 'PUT');
  return { state, store, users, tokens, admin, h5, list, buy, upload, voucher, approve };
}

test('platform account completion and rotation preserve viewed instructions and future sessions use the new account', () => {
  const { state, users, admin, h5 } = setup();
  state.content.store.pay = {};
  const product = admin('/products', { goods_name: '平台收款验收', price: 100, stock: 5 }, 'POST').data;
  for (const index of [0, 1]) assert.equal(h5('/order/toAddOrder', { goods_id: product.goods_id, request_id: 'missing-account-' + index }, index).code, 1);
  at('09:37'); assert.equal(h5('/settlement/generate', {}, 0).code, 1);
  const [first, second] = state.offlineTransfers;
  assert.equal(h5('/settlement/transfer', { transferId: first.id }, 0).data.missingPayment, true);
  assert.equal(first.payment, undefined);
  const financialBefore = users.map(user => ({ amount: user.amount, fuel: user.e_card_number, score: user.score }));
  assert.equal(admin('/content/platform-payment', { channel: 'bank', value: bank('补齐平台') }, 'PUT').code, 200);
  assert.equal(h5('/settlement/session', {}, 0).data.tasks[0].missingPayment, false);
  const viewed = h5('/settlement/transfer', { transferId: first.id }, 0).data;
  assert.equal(viewed.payment.bank_name, '补齐平台'); assert(first.paymentLockedAt);
  const rotated = { ...bank('更换平台'), bank_card: '6222111111111111' };
  assert.equal(admin('/content/platform-payment', { channel: 'bank', value: rotated }, 'PUT').code, 200);
  assert.equal(h5('/settlement/transfer', { transferId: first.id }, 0).data.payment.bank_name, '补齐平台');
  assert.equal(h5('/settlement/transfer', { transferId: second.id }, 1).data.payment.bank_name, '更换平台');
  assert.deepEqual(users.map(user => ({ amount: user.amount, fuel: user.e_card_number, score: user.score })), financialBefore);
  at('09:31', '2026-10-06'); assert.equal(h5('/order/toAddOrder', { goods_id: product.goods_id, request_id: 'new-account' }, 0).code, 1);
  at('09:37', '2026-10-06'); assert.equal(h5('/settlement/generate', {}, 0).code, 1);
  assert.equal(state.offlineTransfers.at(-1).payment.bank_card, '6222111111111111');
  assert.equal(first.amount, '100.00'); assert.equal(second.amount, '100.00');
});

test('cancelled purchase retries fail explicitly without reserving stock or charging fuel again', () => {
  const { state, users, admin, h5, list, buy } = setup();
  const source = list(0, 103), request_id = 'cancelled-consignment';
  const order = buy(1, source, request_id).data;
  assert.equal(h5('/order/cancel_grab', order, 1).code, 1);
  for (const route of ['/order/toAddOrder', '/market/buy']) {
    const result = h5(route, { order_id: source.order_id, request_id }, 1);
    assert.equal(result.code, 0, route + ' must not report cancelled goods as a successful purchase');
  }
  assert.equal(source.pay_status, '寄卖中'); assert.equal(users[1].e_card_number, '500.00');
  assert.equal(buy(1, source, 'new-consignment-request').code, 1);
  const platform = admin('/products', { goods_name: '取消重试茶', price: 40, stock: 2 }, 'POST').data;
  const p = { goods_id: platform.goods_id, request_id: 'cancelled-platform' };
  const reserved = h5('/order/toAddOrder', p, 2).data;
  assert.equal(h5('/order/cancel_grab', reserved, 2).code, 1);
  assert.equal(h5('/order/toAddOrder', p, 2).code, 0);
  assert.equal(state.catalog.find(x => x.goods_id === platform.goods_id).spec[0].stock_num, 2);
  assert.equal(users[2].e_card_number, '500.00');
  assert.equal(h5('/order/toAddOrder', { ...p, request_id: 'new-platform-request' }, 2).code, 1);
});

test('an empty session date consigns only the normalized current session inventory', () => {
  const { users, state, h5, list, buy, voucher, approve } = setup();
  const source = list(0, 103), todayId = buy(1, source).data.order_id;
  const old = list(1, 200); old.pay_status = '结算完毕'; old.is_consignment = 0;
  at('09:37'); assert.equal(h5('/settlement/generate', {}, 1).code, 1);
  const transfer = state.offlineTransfers[0];
  assert.equal(voucher(1, transfer.id).code, 1); assert.equal(approve(transfer).code, 200);
  at('15:00'); const result = h5('/warehouse/consignAll', { date: '' }, 1);
  assert.equal(result.code, 1); assert.equal(result.data.count, 1);
  assert.equal(users[1].warehouse.find(x => x.order_id === todayId).pay_status, '寄卖中');
  assert.equal(old.pay_status, '结算完毕');
});

test('daily statements preserve purchase totals after splitting inventory, including previous-day totals', () => {
  const { admin, h5, list } = setup();
  const item = list(0, 10.31, '2026-10-05');
  Object.assign(item, { goods_num: 3, pay_price: '10.01', pay_status: '结算完毕', is_consignment: 0 });
  const before = admin('/ledger', { view: 'statement', date: '2026-10-05' }).data;
  assert.equal(h5('/order/toSplitOrder', { order_id: item.order_id, quantity: 1 }, 0).code, 1);
  const afterSplit = admin('/ledger', { view: 'statement', date: '2026-10-05' }).data;
  assert.equal(afterSplit.totals.buy, before.totals.buy);
  assert.equal(afterSplit.totals.buy, 10.01);
  assert.equal(admin('/ledger', { view: 'statement', date: '2026-10-06' }).data.totals.prevBuy, 10.01);
});

test('per-order offline sale waits for evidence and confirmation; legacy payment and fee paths cannot bypass it', () => {
  const { state, users, admin, h5, list, buy, upload, voucher, approve } = setup();
  const source = list(0, 103), orderId = buy(1, source).data.order_id, goods = users[1].warehouse.find(item => item.order_id === orderId);
  assert.equal(goods.payment_method, 'offline'); assert.equal(goods.pay_status, '待支付'); assert.equal(source.pay_status, '待收款');
  assert.equal(users[1].amount, '5000.00'); assert.equal(users[1].e_card_number, '497.94'); assert.equal(users[0].score, '0.00');
  assert.equal(h5('/warehouse/pay', { order_id: orderId, pay_password: '246810' }, 1).code, 0);
  const oldRecord = users[1].settlements.find(item => item.order_id === orderId);
  assert.equal(h5('/order/payment_voucher', { id: oldRecord.id, payment_voucher: upload(1, 'old-bypass') }, 1).code, 0);
  oldRecord.pay_status = 1;
  assert.equal(admin('/settlements/' + oldRecord.id, { action: 'approve', memberId: users[1].member_id }, 'PUT').code, 400);
  oldRecord.pay_status = 0;
  users[1].listingFees.push({ voucher_id: 9999, order_id: orderId, status: 1 });
  assert.equal(admin('/fees/9999', { action: 'approve', memberId: users[1].member_id }, 'PUT').code, 400);
  assert.equal(h5('/settlement/generate', {}, 1).code, 0);
  assert.equal(admin('/settlements/generate', {}, 'PUT').code, 400);
  at('09:37'); assert.equal(h5('/settlement/session', {}, 1).data.phase, 'frozen');
  assert.equal(h5('/settlement/generate', {}, 1).code, 1);
  const transfer = state.offlineTransfers[0]; assert.equal(transfer.amount, '103.00'); assert.equal(transfer.payeeId, users[0].member_id);
  assert.equal(admin('/settlements/'+transfer.id,{action:'approve',remark:''},'PUT').code, 400, 'manual confirmation requires an explanation');
  assert.equal(h5('/settlement/transfer', { transferId: transfer.id }, 2).code, 0);
  assert.equal(voucher(2, transfer.id, 'wrong-member').code, 0);
  users[0].payment.bank_card = '6222111111111111';
  assert.equal(h5('/settlement/transfer', { transferId: transfer.id }, 1).data.payment.bank_card, '6222000000000000');
  assert.equal(voucher(1, transfer.id, 'first-receipt').code, 1);
  assert.equal(voucher(1, transfer.id, 'first-receipt').code, 1, 'request retry does not create another submission');
  assert.equal(transfer.submissions.length, 1);
  assert.equal(voucher(1, transfer.id, 'overwrite-review').code, 0);
  assert.equal(admin('/settlements/' + transfer.id, { action: 'reject', remark: '' }, 'PUT').code, 400);
  assert.equal(admin('/settlements/' + transfer.id, { action: 'reject', remark: '图片不清楚' }, 'PUT').code, 200);
  assert.equal(h5('/settlement/voucher', { transferId: transfer.id, payment_voucher: transfer.voucher, request_id: 'different-request' }, 1).code, 0);
  assert.equal(voucher(1, transfer.id, 'clear-receipt').code, 1);
  at('15:00');
  for (const route of ['/warehouse/listing','/order/toServiceCharge','/order/toServiceChargeWithVoucher']) assert.equal(h5(route, { order_id: orderId, pay_password: '246810' }, 1).code, 0);
  assert.equal(approve(transfer).code, 200); assert.equal(approve(transfer).code, 200);
  assert.equal(goods.pay_status, '结算完毕'); assert.equal(source.pay_status, '已售出');
  assert.equal(users[0].score, '1.00'); assert.equal(users[0].profits.length, 1); assert.equal(users[0].amount, '5000.00');
  assert.equal(admin('/settlements/' + transfer.id, { action: 'reject', remark: '不能撤销' }, 'PUT').code, 400);
  assert.equal(h5('/warehouse/consignAll', { date: '2026-10-05' }, 1).code, 1);
  assert.equal(goods.pay_status, '寄卖中');
  assert.equal(state.offlineTrades[0].amount, '103.00'); assert.equal(transfer.payment.bank_card, '6222000000000000');
});

test('team netting includes every referral level, platform receivables and no yesterday holding credit; cross-team trades stay direct', () => {
  const { state, users, admin, h5, list, buy, voucher, approve } = setup('teamNet');
  const a = list(0, 103), b = list(1, 61.80), outside = list(4, 20);
  assert.equal(buy(1, a).code, 1); assert.equal(buy(0, b).code, 1); assert.equal(buy(0, outside).code, 1);
  const platform = admin('/products', { goods_name: '平台首售', price: 40, stock: 2 }, 'POST').data;
  assert.equal(h5('/order/toAddOrder', { goods_id: platform.goods_id, request_id: 'deep-platform-order' }, 3).code, 1);
  list(2, 9999, '2026-10-04'); // Yesterday inventory was not sold today: no credit.
  at('09:37'); assert.equal(h5('/settlement/generate', {}, 3).code, 1);
  assert.equal(state.offlineBatches.length, 2);
  const cross = state.offlineTransfers.find(transfer => transfer.boundary === 'cross_team');
  assert.equal(cross.payerId, users[0].member_id); assert.equal(cross.payeeId, users[4].member_id); assert.equal(cross.amount, '20.00');
  const main = state.offlineBatches.find(batch => batch.boundary !== 'cross_team');
  assert.ok(main.memberIds.includes(users[3].member_id), 'great-grandchild is included in the same root team');
  const net = new Map();
  for (const transfer of state.offlineTransfers.filter(item => item.batchId === main.id)) {
    net.set(transfer.payerId, (net.get(transfer.payerId) || 0) - Math.round(Number(transfer.amount) * 100));
    net.set(transfer.payeeId, (net.get(transfer.payeeId) || 0) + Math.round(Number(transfer.amount) * 100));
  }
  assert.equal(net.get(users[0].member_id), 4120); assert.equal(net.get(users[1].member_id), -4120); assert.equal(net.get(users[3].member_id), -4000); assert.equal(net.get(0), 4000);
  assert.equal(net.has(users[2].member_id), false); assert.equal([...net.values()].reduce((a, b) => a + b, 0), 0);
  const summary = h5('/settlement/session', {}, 0).data.summary;
  assert.equal(summary.grossBuy, '81.80'); assert.equal(summary.grossSell, '103.00');
  assert.equal(summary.netAmount, '21.20'); assert.equal(summary.receivable, '41.20'); assert.equal(summary.payable, '20.00');
  const privacy = h5('/settlement/session', {}, 2).data;
  assert.equal(privacy.tasks.length, 0); assert.equal(privacy.batches.length, 0);
  const financialBefore = users.map(user => ({ amount: user.amount, fuel: user.e_card_number }));
  const transfers = state.offlineTransfers.filter(item => item.batchId === main.id);
  for (let i = 0; i < transfers.length; i++) {
    const transfer = transfers[i], payer = users.findIndex(user => user.member_id === transfer.payerId);
    assert.equal(voucher(payer, transfer.id).code, 1); assert.equal(approve(transfer).code, 200);
    if (i < transfers.length - 1) { assert.equal(main.status, 'pending'); assert.equal(users[0].score, '0.00'); }
  }
  assert.equal(main.status, 'settled'); assert.equal(users[0].score, '1.00'); assert.equal(users[1].score, '0.60');
  assert.deepEqual(users.map(user => ({ amount: user.amount, fuel: user.e_card_number })), financialBefore, 'cash settlement never moves in-system balances or recharges fuel');
  assert.equal(h5('/settlement/session', {}, 0).data.canConsign, false, 'cross-team pending batch remains separately payable');
  assert.equal(voucher(0, cross.id).code, 1); assert.equal(approve(cross).code, 200);
  assert.equal(h5('/settlement/session', {}, 0).data.canConsign, true);
});

test('zero-net batches require audited administrator confirmation and then settle every involved sale exactly once', () => {
  const { state, users, admin, h5, list, buy } = setup('teamNet');
  buy(1, list(0, 100)); buy(0, list(1, 100));
  at('09:37'); assert.equal(h5('/settlement/generate', {}, 0).code, 1);
  const batch = state.offlineBatches[0]; assert.equal(batch.zeroNet, true); assert.equal(state.offlineTransfers.length, 0);
  const view = h5('/settlement/session', {}, 0).data;
  assert.equal(view.summary.netDirection, 'zero'); assert.equal(view.summary.netAmount, '0.00'); assert.equal(view.canConsign, false);
  assert.equal(users[0].score, '0.00');
  assert.equal(admin('/settlements/confirm-zero', { batchId: batch.id }, 'PUT').code, 400);
  const listing = admin('/settlements', { view: 'batches', date: '2026-10-05' }).data.rows[0];
  assert.equal(listing.orderNos.length, 2); assert.equal(listing.memberBalances.every(row => row.net === '0.00'), true);
  for (let i = 0; i < 2; i++) assert.equal(admin('/settlements/confirm-zero', { batchId: batch.id, remark: '已核对双方本日真实成交，等额抵扣' }, 'PUT').code, 200);
  assert.equal(batch.status, 'settled'); assert.equal(batch.confirmedBy, '财务验收'); assert.match(batch.remark, /等额抵扣/);
  assert.equal(users[0].score, '0.97'); assert.equal(users[1].score, '0.97'); assert.equal(users[0].profits.length, 1);
});

test('mode and session times lock at first sale; freeze/retries preserve transfers and forbid late purchases or cancellation', () => {
  const { state, users, admin, h5, list, buy, voucher } = setup('perOrder');
  buy(1, list(0, 100));
  assert.equal(admin('/content/business', { revision: admin('/content').data.rows.find(row=>row.id==='business').revision, value: { ...defaults, settlementMode: 'teamNet', grabStart: '08:00', grabEnd: '23:59' } }, 'PUT').code, 200);
  const display = h5('/goods/getLootList', {}, 1).data.list[0].time_list.time;
  assert.equal(display.start_end_time, '09:30'); assert.equal(display.start_end_time1, '09:35');
  let view = h5('/settlement/session', {}, 1).data;
  assert.equal(view.mode, 'perOrder'); assert.equal(view.configuredMode, 'teamNet'); assert.equal(view.modeLocked, true);
  at('09:37'); h5('/settlement/generate', {}, 1);
  const transfer = state.offlineTransfers[0]; voucher(1, transfer.id);
  const before = JSON.stringify(state.offlineTransfers);
  assert.equal(h5('/settlement/generate', {}, 1).data.existing, true); assert.equal(JSON.stringify(state.offlineTransfers), before);
  assert.equal(h5('/order/cancel_grab', { order_id: state.offlineTrades[0].orderId }, 1).code, 0);
  assert.equal(buy(1, list(0, 105)).code, 0);
  at('09:31', '2026-10-06'); assert.equal(buy(1, list(0, 105)).code, 1);
  view = h5('/settlement/session', {}, 1).data; assert.equal(view.mode, 'teamNet'); assert.equal(view.date, '2026-10-06');
  assert.equal(h5('/settlement/session', { date: '2026-10-05' }, 1).data.tasks[0].status, 'review');
  assert.equal(JSON.stringify(state.offlineTransfers), before, 'new session does not rewrite prior pending evidence');
  assert.equal(admin('/content/business', { revision: admin('/content').data.rows.find(row=>row.id==='business').revision, value: { ...defaults, settlementMode: 'invalid' } }, 'PUT').code, 400);
});

test('cancellation restores consigned/platform stock and fuel once; request retry does not reserve twice; malformed teams fail safely', () => {
  const { state, users, admin, h5, list, buy } = setup();
  const source = list(0, 100), first = buy(1, source, 'same-reservation');
  assert.equal(buy(1, source, 'same-reservation').data.order_id, first.data.order_id); assert.equal(state.offlineTrades.length, 1);
  assert.equal(buy(2, source).code, 0);
  for (let i = 0; i < 2; i++) assert.equal(h5('/order/cancel_grab', { order_id: first.data.order_id }, 1).code, 1);
  assert.equal(source.pay_status, '寄卖中'); assert.equal(users[1].e_card_number, '500.00'); assert.equal(state.offlineTrades[0].status, 'cancelled');
  const product = admin('/products', { goods_name: '库存取消', price: 100, stock: 2 }, 'POST').data;
  const p = { goods_id: product.goods_id, request_id: 'platform-reservation' }, reserved = h5('/order/toAddOrder', p, 1);
  assert.equal(h5('/order/toAddOrder', p, 1).data.order_id, reserved.data.order_id);
  assert.equal(state.catalog[0].spec[0].stock_num, 1);
  h5('/order/cancel_grab', { order_id: reserved.data.order_id }, 1); assert.equal(state.catalog[0].spec[0].stock_num, 2); assert.equal(users[1].e_card_number, '500.00');
  users[0].parentId = users[3].member_id;
  const before = JSON.stringify(state);
  assert.match(buy(1, source).msg, /循环/); assert.equal(JSON.stringify(state), before);
});

test('missing receiving accounts are explicit and can be completed later; unowned/reused vouchers and malformed dates are rejected', () => {
  const { state, users, h5, list, buy, upload, voucher } = setup();
  users[0].payment = {}; buy(1, list(0, 100)); buy(2, list(0, 110));
  at('09:37'); h5('/settlement/generate', {}, 1);
  const [first, second] = state.offlineTransfers;
  assert.equal(h5('/settlement/transfer', { transferId: first.id }, 1).data.missingPayment, true);
  assert.match(voucher(1, first.id, 'missing-payment').msg, /尚未设置/);
  users[0].payment = bank('已补齐');
  const image = upload(1, 'unique-receipt');
  assert.equal(h5('/settlement/voucher', { transferId: first.id, payment_voucher: image, request_id: 'unique-receipt-request' }, 1).code, 1);
  assert.equal(h5('/settlement/voucher', { transferId: second.id, payment_voucher: image, request_id: 'copied-other-member' }, 2).code, 0);
  upload(2, 'unique-receipt');
  assert.match(h5('/settlement/voucher', { transferId: second.id, payment_voucher: image, request_id: 'copied-uploaded-image' }, 2).msg, /已用于其他.*业务/);
  for (const date of ['2026-02-30', '2026-10-5', 'not-date']) assert.equal(h5('/settlement/session', { date }, 1).code, 0);
  assert.equal(h5('/settlement/session', {}, '').code, -500);
  assert.equal(h5('/settlement/voucher', {}, 1, 'GET').code, 0);
  assert.equal(h5('/settlement/generate', {}, 4).code, 0, 'outside non-participant cannot freeze another session');
});

test('legacy completed and pending warehouse records retain compatibility and never create new trades or duplicate prior profit', () => {
  const { state, users, admin, h5, store } = setup();
  const old = { order_id: 888, order_no: 'LEGACY888', goods_id: 900, goods_name: '旧仓库', image: '/old.png', pay_price: '80.00', pay_status: '结算完毕', goods_num: 1 };
  users[0].warehouse.push(old); users[0].profits.push({ id: 777, order_id: 888, type: 3, amount: '0.80' }); users[0].score = '0.80';
  const pending = { ...old, order_id: 889, order_no: 'LEGACY889', pay_status: '待支付' }; users[0].warehouse.push(pending);
  users[0].settlements.push({ id: store.id(), order_id: 889, direction: 'out', pay_status: 0, pay_price: '80.00' });
  assert.equal(h5('/warehouse/pay', { order_id: 889, pay_password: '246810' }).code, 1);
  assert.equal(pending.pay_status, '结算完毕'); assert.equal(users[0].score, '0.80'); assert.equal(users[0].profits.length, 1);
  at('15:00'); assert.equal(h5('/warehouse/listing', { order_id: 888 }).code, 1);
  assert.equal(state.offlineTrades, undefined); assert.equal(state.offlineBatches, undefined);
  assert.equal(admin('/settlements/generate', {}, 'PUT').code, 400);
});


test('each purchase can be cancelled through five minutes, restoring only its stock, quota and fuel once', () => {
  const { state, users, admin, h5 } = setup();
  const product = admin('/products', { goods_name: '连续抢购茶', price: 100, stock: 3 }, 'POST').data;
  const buy = id => h5('/order/toAddOrder', { goods_id: product.goods_id, request_id: id }, 1);
  const first = buy('five-minute-first'), second = buy('five-minute-second');
  assert.equal(first.code, 1); assert.equal(first.data.stockRemaining, 2);
  assert.equal(second.code, 1); assert.equal(second.data.stockRemaining, 1);
  assert.notEqual(first.data.order_id, second.data.order_id);
  assert.equal(buy('over-quota').code, 0);
  assert.equal(users[1].e_card_number, '496.00');
  const row = h5('/warehouse/list', {side:'buyer'}, 1).data.find(x => x.order_id === first.data.order_id);
  assert.equal(row.canCancel, true); assert.equal(row.cancelUntil-row.serverNow, 300000);
  assert.equal(h5('/order/cancel_grab', {order_id:first.data.order_id}, 2).code, 0);
  at('09:32');
  assert.equal(h5('/order/cancel_grab', {order_id:first.data.order_id}, 1).code, 1);
  assert.equal(users[1].e_card_number, '498.00');
  assert.equal(state.catalog.find(x => x.goods_id === product.goods_id).spec[0].stock_num, 2);
  assert.equal(buy('restored-quota').code, 1);
  at('09:36'); // Exactly five minutes after the second purchase remains allowed.
  assert.equal(h5('/order/cancel_grab', {order_id:second.data.order_id}, 1).code, 1);
  assert.equal(users[1].e_card_number, '498.00');
  const before = JSON.stringify(state);
  at('09:45');
  assert.equal(h5('/order/cancel_grab', {order_id:second.data.order_id}, 1).code, 1);
  assert.equal(JSON.stringify(state), before);
  assert.equal(users[1].ledger.filter(x => x.remark === '取消抢购退回燃料费').length || users[1].ledger.filter(x => x.type === '取消抢购退回燃料费').length, 2);
});

test('expired cancellation cannot change stock, fuel, seller profit or settlement records', () => {
  const { state, users, h5, list, buy } = setup();
  const source = list(0, 103), orderId = buy(1, source).data.order_id;
  clock.now = () => Date.parse('2026-10-05T09:36:00.001+08:00');
  const row = h5('/warehouse/list', {side:'buyer'}, 1).data.find(x => x.order_id === orderId);
  assert.equal(row.canCancel, false);
  const before = JSON.stringify(state);
  const result = h5('/order/cancel_grab', {order_id:orderId}, 1);
  assert.equal(result.code, 0); assert.match(result.msg, /超过 5 分钟/);
  assert.equal(JSON.stringify(state), before);
  assert.equal(source.pay_status, '待收款');
  assert.equal(users[1].e_card_number, '497.94'); assert.equal(users[0].score, '0.00');
});

test('late purchases keep their full cancellation window after session end and prevent premature freeze', () => {
  const { state, users, admin, h5, list, buy } = setup('teamNet');
  at('09:34');
  const source = list(0, 103), orderId = buy(1, source).data.order_id;
  at('09:36');
  const view = h5('/settlement/session', {}, 1).data;
  assert.equal(view.phase, 'cancelling'); assert.equal(view.readyAt, '2026-10-05T01:39:00.000Z');
  assert.equal(h5('/settlement/generate', {}, 1).code, 0);
  assert.equal(admin('/settlements/generate', {}, 'PUT').code, 400);
  assert.equal((state.offlineTransfers || []).length, 0); assert.equal(state.offlineSessions['2026-10-05'].status, 'collecting');
  at('09:39'); assert.equal(h5('/order/cancel_grab', {order_id:orderId}, 1).code, 1);
  assert.equal(users[1].e_card_number, '500.00'); assert.equal(source.pay_status, '寄卖中');
  assert.equal(admin('/settlements/generate', {}, 'PUT').code, 200);
  assert.equal(state.offlineTransfers.length, 0); assert.equal(state.offlineBatches.length, 0);
});

test('team netting shows the actual member QR for personal receivables and platform QR for platform receivables', () => {
  const { state, users, admin, h5, list, buy } = setup('teamNet');
  users[0].payment = { wx_name:'团长个人收款', wx_image:'/member-qr.png' };
  state.content.store.pay = { wx_name:'平台收款', wx_image:'/platform-qr.png' };
  assert.equal(buy(1, list(0, 103)).code, 1);
  const product = admin('/products', { goods_name:'平台供货', price:40, stock:2 }, 'POST').data;
  assert.equal(h5('/order/toAddOrder', {goods_id:product.goods_id,request_id:'team-platform'}, 1).code, 1);
  at('09:37'); assert.equal(h5('/settlement/generate', {}, 1).code, 1);
  const tasks = h5('/settlement/session', {}, 1).data.tasks;
  assert.equal(tasks.find(x => x.payeeId === users[0].member_id).payment.wx_image, '/member-qr.png');
  assert.equal(tasks.find(x => x.payeeId === 0).payment.wx_image, '/platform-qr.png');
  assert.equal(tasks.reduce((sum,x) => sum+Number(x.amount),0), 143);
});


test('same-payer same-payee transfers share one voucher, expose total, and cannot be reused by another payer or business',()=>{
  const {state,users,h5,list,buy,upload,voucher}=setup();
  buy(1,list(0,103));buy(1,list(0,206));buy(2,list(0,103));
  at('09:37');h5('/settlement/generate',{},1);
  const [first,second,other]=state.offlineTransfers;
  assert.equal(voucher(1,first.id,'combined-payment').code,1);
  assert.equal(voucher(1,second.id,'combined-payment').code,1);
  assert.equal(voucher(2,other.id,'combined-payment').code,0);
  const detail=h5('/settlement/transfer',{transferId:first.id},1).data;
  assert.equal(detail.voucherGroup.count,2);assert.equal(detail.voucherGroup.totalAmount,'309.00');
  assert.equal(users[0].score,'0.00');assert.equal(first.status,'review');assert.equal(second.status,'review');
  state.voucherClaims[first.submissions[0].hash]='recharge:123';
  assert.equal(h5('/settlement/voucher',{transferId:other.id,payment_voucher:upload(2,'combined-payment'),request_id:'other-business'},2).code,0);
});

test('merged voucher submission is atomic, preserves per-transfer amounts and handles exact retries once',()=>{
  const {state,h5,list,buy,upload}=setup();
  buy(1,list(0,103));buy(1,list(0,206));at('09:37');h5('/settlement/generate',{},1);
  const ids=state.offlineTransfers.map(x=>x.id),image=upload(1,'merged-submit');
  const detail=h5('/settlement/transfer',{transferIds:ids},1).data;
  assert.equal(detail.merged,true);assert.equal(detail.amount,'309.00');
  const params={transferIds:ids,payment_voucher:image,request_id:'merged-request'};
  assert.equal(h5('/settlement/voucher',params,1).code,1);assert.equal(h5('/settlement/voucher',params,1).code,1);
  assert.deepEqual(state.offlineTransfers.map(x=>x.amount),['103.00','206.00']);assert(state.offlineTransfers.every(x=>x.submissions.length===1 && x.status==='review'));
  assert.equal(h5('/settlement/voucher',{...params,transferIds:[ids[0]]},1).code,0);
});

test('merging different owners, recipients, accounts or duplicate IDs fails without modifying any transfer',()=>{
  const {state,h5,list,buy,upload}=setup();
  buy(1,list(0,103));buy(1,list(3,206));buy(2,list(0,103));at('09:37');h5('/settlement/generate',{},1);
  const [a,b,c]=state.offlineTransfers,image=upload(1,'invalid-group');
  for(const ids of [[a.id,b.id],[a.id,c.id],[a.id,a.id],[]]){
    const before=JSON.stringify(state);assert.equal(h5('/settlement/voucher',{transferIds:ids,payment_voucher:image,request_id:'invalid-merge'},1).code,0);assert.equal(JSON.stringify(state),before);
  }
  b.payeeId=a.payeeId;b.payment={...a.payment,bank_card:'6222111111111111'};
  const before=JSON.stringify(state);assert.equal(h5('/settlement/voucher',{transferIds:[a.id,b.id],payment_voucher:image,request_id:'different-account'},1).code,0);assert.equal(JSON.stringify(state),before);
});

test('legacy voucher claims permit sharing only within the same payer, payee and date; rejected screenshots require replacement',()=>{
  const {state,h5,list,buy,upload,voucher,admin}=setup();
  buy(1,list(0,103));buy(1,list(0,206));at('09:37');h5('/settlement/generate',{},1);
  const [a,b]=state.offlineTransfers;voucher(1,a.id,'old-shared');
  state.voucherClaims[a.submissions[0].hash]='offline-transfer:'+a.id;
  assert.equal(voucher(1,b.id,'old-shared').code,1);
  assert.equal(admin('/settlements/'+a.id,{action:'reject',remark:'合并金额不足'},'PUT').code,200);
  assert.equal(h5('/settlement/voucher',{transferId:a.id,payment_voucher:upload(1,'old-shared'),request_id:'rejected-retry'},1).code,0);
  at('09:31','2026-10-06');buy(1,list(0,103));at('09:37','2026-10-06');h5('/settlement/generate',{},1);
  assert.equal(voucher(1,state.offlineTransfers.at(-1).id,'old-shared').code,0);
});

test('bulk confirmation covers the selected date including missing vouchers and credits profit once on retries',()=>{
  const {state,users,h5,list,buy,voucher,admin,approve}=setup();
  admin('/content/business',{revision:admin('/content').data.rows.find(row=>row.id==='business').revision,value:{...defaults,grabLimit:20}},'PUT');
  for(let i=0;i<13;i++)assert.equal(buy(1,list(0,103)).code,1);
  at('09:37');h5('/settlement/generate',{},1);
  for(const x of state.offlineTransfers.slice(0,12))assert.equal(voucher(1,x.id).code,1);
  approve(state.offlineTransfers[0]);
  const preview=admin('/settlements/confirm-all',{date:'2026-10-05'}).data;
  assert.equal(preview.transferCount,12);assert.equal(preview.totalAmount,'1236.00');assert.equal(preview.skippedCount,0);
  const params={date:preview.date,revision:preview.revision,remark:'已核实全部实际到账'};
  assert.equal(admin('/settlements/confirm-all',{...params,remark:''},'PUT').code,400);
  const result=admin('/settlements/confirm-all',params,'PUT');assert.equal(result.code,200);assert.equal(result.data.confirmed,12);
  const before=JSON.stringify(state);assert.equal(admin('/settlements/confirm-all',params,'PUT').code,200);assert.equal(JSON.stringify(state),before);
  assert.equal(state.offlineTransfers.at(-1).status,'paid');assert.equal(users[0].score,'13.00');assert.equal(state.offlineBulkConfirmations.length,1);
});

test('stale bulk previews and inconsistent inventory reject the whole confirmation without partial credit',()=>{
  const {state,users,h5,list,buy,voucher,admin}=setup();
  const source=list(0,103);buy(1,source);buy(1,list(0,206));at('09:37');h5('/settlement/generate',{},1);
  for(const x of state.offlineTransfers)voucher(1,x.id);
  let preview=admin('/settlements/confirm-all').data;
  admin('/settlements/'+state.offlineTransfers[0].id,{action:'reject',remark:'待核实'},'PUT');
  const before=JSON.stringify(state);assert.equal(admin('/settlements/confirm-all',{revision:preview.revision,remark:'核实'},'PUT').code,400);assert.equal(JSON.stringify(state),before);
  voucher(1,state.offlineTransfers[0].id,'replacement-proof');source.pendingOfflineTradeId=-1;
  preview=admin('/settlements/confirm-all').data;const broken=JSON.stringify(state);
  assert.equal(admin('/settlements/confirm-all',{revision:preview.revision,remark:'核实'},'PUT').code,400);assert.equal(JSON.stringify(state),broken);assert.equal(users[0].score,'0.00');
});

test('bulk confirmation includes explicit zero-net batches while retaining audited operator and explanation',()=>{
  const {state,users,h5,list,buy,admin}=setup('teamNet');
  buy(1,list(0,103));buy(0,list(1,103));at('09:37');h5('/settlement/generate',{},1);
  const preview=admin('/settlements/confirm-all').data;assert.equal(preview.zeroCount,1);assert.equal(preview.transferCount,0);
  assert.equal(admin('/settlements/confirm-all',{revision:preview.revision,remark:'已核实本场抵扣'},'PUT').code,200);
  assert.equal(state.offlineBatches[0].status,'settled');assert.equal(users[0].score,'1.00');assert.equal(users[1].score,'1.00');
  assert.equal(state.offlineBulkConfirmations[0].by,'财务验收');
});
