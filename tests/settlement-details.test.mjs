import test from 'node:test';
import assert from 'node:assert/strict';
import { settlementState, settlementMethods, mergeableGroups } from '../src/browser/settlement-workflow.js';
function vm(api) {
  return { ...settlementState(), view: 'settlement', settlementDate: '2026-10-05', busy: false, data: { tasks: [{ transferId: 1, payment: { wx_name: '列表旧值' } }] }, api, $set: (object, key, value) => { object[key] = value; }, $nextTick: callback => callback(), $refs: {}, ...settlementMethods };
}
test('a late session response cannot reset the newly selected session or date',async()=>{
 let resolve;const page=vm(()=>new Promise(r=>resolve=r));page.settlementSessionId='default';page.loadVersion=1;
 const pending=page.loadSettlement();page.settlementSessionId='afternoon';page.settlementDate='2026-10-06';page.loadVersion++;
 resolve({date:'2026-10-05',sessionId:'default',tasks:[]});await pending;
 assert.equal(page.settlementSessionId,'afternoon');assert.equal(page.settlementDate,'2026-10-06');
});
test('opening payment instructions awaits the authoritative snapshot before displaying the account', async () => {
  let resolve;
  const page = vm(() => new Promise(r => { resolve = r; }));
  const pending = page.openSettlement(page.data.tasks[0]);
  assert.equal(page.busy, true); assert.equal(page.activeTransferId, '');
  resolve({ transferId: 1, payment: { wx_name: '服务器锁定的账户' } }); await pending;
  assert.equal(page.activeTransferId, '1'); assert.equal(page.data.tasks[0].payment.wx_name, '服务器锁定的账户'); assert.equal(page.busy, false);
});
test('payment detail failure or navigation never displays stale list instructions', async () => {
  const failed = vm(async () => { throw new Error('读取失败'); });
  await failed.openSettlement(failed.data.tasks[0]);
  assert.equal(failed.activeTransferId, ''); assert.equal(failed.error, '读取失败'); assert.equal(failed.busy, false);
  let resolve;
  const navigated = vm(() => new Promise(r => { resolve = r; }));
  const pending = navigated.openSettlement(navigated.data.tasks[0]); navigated.view = 'warehouse';
  resolve({ transferId: 1, payment: { wx_name: '不应显示' } }); await pending;
  assert.equal(navigated.activeTransferId, ''); assert.equal(navigated.busy, false);
});
test('refreshing an open payment detail fetches its stored account instead of a changing list account', async () => {
  const page = vm(async route => route.endsWith('/session') ? { date: '2026-10-05', tasks: [{ transferId: 1, payment: { wx_name: '列表账户' } }] } : { transferId: 1, payment: { wx_name: '原锁定账户' } });
  page.activeTransferId = '1';
  const result = await page.loadSettlement();
  assert.equal(result.tasks[0].payment.wx_name, '原锁定账户'); assert.equal(page.settlementTask.payment.wx_name, '原锁定账户');
});


test('merged details retain individual amounts and keep merged drafts separate from single-payment drafts', async () => {
  const requests=[];
  const merged={transferId:1,transferIds:[1,2],merged:true,amount:'309.00',direction:'pay',status:'pending',payment:{bank_name:'收款人'}};
  const page=vm(async (route,params)=>{requests.push({route,params});return route.endsWith('/session')?{date:'2026-10-05',tasks:page.data.tasks}:merged;});
  page.data.tasks=[{transferId:1,amount:'103.00'},{transferId:2,amount:'206.00'}];
  page.settlementDrafts['1']={image:'single-voucher',requestId:'single-request'};
  await page.openSettlementGroup(page.data.tasks);
  assert.deepEqual(page.activeTransferIds,[1,2]);assert.equal(page.settlementTask.amount,'309.00');
  assert.deepEqual(page.data.tasks.map(x=>x.amount),['103.00','206.00']);
  assert.equal(page.settlementDraft(merged).image,'');assert.equal(page.settlementDrafts['1'].image,'single-voucher');
  const refreshed=await page.loadSettlement();
  assert.deepEqual(refreshed.tasks.map(x=>x.amount),['103.00','206.00']);assert.deepEqual(requests.at(-1).params.transferIds,[1,2]);
  page.settlementBack();assert.deepEqual(page.activeTransferIds,[]);assert.equal(page.settlementTask,null);
});

test('merged voucher submission sends all IDs once and clears only its own draft', async () => {
  const requests=[],page=vm(async(route,params)=>{requests.push({route,params});});
  const merged={transferId:1,transferIds:[1,2],merged:true,direction:'pay',status:'pending'};
  page.$delete=(obj,key)=>delete obj[key];page.run=async callback=>callback();
  page.settlementDrafts={'1':{image:'single'},'merge-1-2':{image:'merged',requestId:'group-request'}};
  await page.submitSettlementVoucher(merged);
  assert.equal(requests.length,1);assert.deepEqual(requests[0].params.transferIds,[1,2]);
  assert.equal(requests[0].params.payment_voucher,'merged');assert.equal(page.settlementDrafts['merge-1-2'],undefined);assert.equal(page.settlementDrafts['1'].image,'single');
});

test('merge offers exclude paid, missing account, different recipient, day and account snapshot', () => {
  const base={direction:'pay',status:'pending',businessDate:'2026-10-05',payerId:1,payeeId:2,payment:{bank:'银行',bank_card:'123',bank_name:'张三'}};
  const tasks=[{...base,transferId:1},{...base,transferId:2,status:'rejected',payment:{bank_name:'张三',bank_card:'123',bank:'银行'}},
    {...base,transferId:3,status:'review'},{...base,transferId:4,missingPayment:true},{...base,transferId:5,payeeId:3},
    {...base,transferId:6,businessDate:'2026-10-06'},{...base,transferId:7,payment:{...base.payment,bank_card:'456'}}];
  assert.deepEqual(mergeableGroups(tasks).map(rows=>rows.map(x=>x.transferId)),[[1,2]]);
});
