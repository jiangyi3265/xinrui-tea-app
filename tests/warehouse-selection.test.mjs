import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = (await fs.readFile(new URL('../src/browser/workflows.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
function page() {
  const modals=[];
  const context = { window: {}, uni:{showModal:options=>modals.push(options)}, document: { createElement: () => ({}), head: { appendChild() {} } }, crypto: { randomUUID: () => 'test-id' }, styles: '', settlementStyles: '', settlementState: () => ({}), settlementMethods: {} };
  vm.runInNewContext(source, context);
  const component = context.window.__teaWorkflowPage('warehouse'), requests = [];
  const state = { ...component.data(), ...component.methods, $set: (object, key, value) => { object[key] = value; }, $nextTick: fn => fn(), $refs: {}, api: (route, params) => new Promise((resolve, reject) => requests.push({ route, params, resolve, reject })) };
  return { state, requests, modals };
}
const a = { order_id: 101 }, b = { order_id: 102 };
const quote = price => ({ e_price: '0.00', consignment_goods_price: price });

test('a slow earlier quote never overwrites the latest selected warehouse item', async () => {
  const { state, requests } = page();
  const first = state.choose(a, 'listing'), second = state.choose(b, 'listing');
  requests[1].resolve(quote('31.82')); await second;
  requests[0].resolve(quote('63.65')); await first;
  assert.equal(state.selected.order_id, 102);
  assert.equal(state.form.sale_price, '31.82');
  assert.equal(state.quote.consignment_goods_price, '31.82');
});

test('an earlier failed quote cannot dismiss a newer selection', async () => {
  const { state, requests } = page();
  const first = state.choose(a, 'listing'), second = state.choose(b, 'listing');
  requests[1].resolve(quote('31.82')); await second;
  requests[0].reject(Error('old request failed')); await first;
  assert.equal(state.selected?.order_id, 102); assert.equal(state.error, '');
});

test('cancelled selections and navigation ignore late warehouse quote responses', async () => {
  for (const navigate of [false, true]) {
    const { state, requests } = page();
    const selecting = state.choose(a, 'listing');
    state.selected = null;
    if (navigate) { state.view = 'account'; state.form = { bank: 'saved account' }; }
    requests[0].resolve(quote('63.65')); await selecting;
    assert.equal(state.form.sale_price, undefined);
    assert.equal(state.quote.consignment_goods_price, undefined);
    if (navigate) assert.equal(state.form.bank, 'saved account');
  }
});

test('warehouse actions cannot submit until their current quote has loaded', async () => {
  const { state, requests } = page(); let submissions = 0;
  state.run = () => { submissions++; };
  const selecting = state.choose(a, 'listing');
  state.submitWarehouse(); assert.equal(submissions, 0);
  requests[0].resolve(quote('63.65')); await selecting;
  state.submitWarehouse(); assert.equal(submissions, 1);
});

test('dismissed cancellation confirmation sends no request; confirmed cancellation targets only the chosen order',async()=>{
  const {state,requests,modals}=page();
  const item={order_id:102,canCancel:true,cancelUntil:state.cancelNow+300000,fuel_paid:'2.00'};
  state.run=action=>action();
  state.cancelOrder(item);modals[0].success({confirm:false,cancel:true});assert.equal(requests.length,0);
  state.cancelOrder(item);modals[1].success({confirm:true});
  assert.equal(requests.length,1);assert.equal(requests[0].route,'/order/cancel_grab');assert.equal(requests[0].params.order_id,102);
  requests[0].resolve({});
});
test('the cancellation entry expires using synchronized server time and never allows settled goods',()=>{
  const {state,modals}=page();
  const item={order_id:102,canCancel:true,cancelUntil:1000};
  state.cancelNow=1000;assert.equal(state.canCancelOrder(item),true);
  state.cancelNow=1001;assert.equal(state.canCancelOrder(item),false);
  state.cancelOrder(item);assert.equal(modals.length,0);
  state.cancelNow=900;assert.equal(state.canCancelOrder({...item,canCancel:false}),false);
});
