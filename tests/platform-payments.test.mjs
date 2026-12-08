import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sharedAdmin } from '../server/shared-api.mjs';
import { createMemoryStore } from '../server/store.mjs';

const previousUpload = process.env.TEA_UPLOAD_DIR;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-platform-'));
process.env.TEA_UPLOAD_DIR = root;
fs.mkdirSync(path.join(root, 'upload/2026/10/05'), { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1i8AAAAASUVORK5CYII=', 'base64');
for (const name of ['wx', 'zfb', 'new']) fs.writeFileSync(path.join(root, 'upload/2026/10/05', name + '.png'), png);
fs.writeFileSync(path.join(root, 'upload/2026/10/05/fake.png'), 'This is a text file disguised as an image.');
after(() => { if (previousUpload === undefined) delete process.env.TEA_UPLOAD_DIR; else process.env.TEA_UPLOAD_DIR = previousUpload; fs.rmSync(root, { recursive: true, force: true }); });
function setup() {
  const store = createMemoryStore({ users: [], sessions: {}, nextId: 100, catalog: [], auctions: [], auctionBids: [], adminNotices: [], content: {} }, () => {}, 'shared');
  const admin = (p = {}, method = 'GET', actor = { userId: 1, userName: '平台管理员' }) => sharedAdmin(store, '/tea/content/platform-payment', p, actor, method);
  admin();
  store.state.content.store.pay = { bank: '已有银行', bank_name: '原户名', bank_card: '6222000000000000' };
  return { store, admin };
}
const code = name => '/profile/upload/2026/10/05/' + name + '.png';
const jpeg = Buffer.from(fs.readFileSync(new URL('./helpers/valid-jpeg.base64', import.meta.url), 'utf8').trim(), 'base64');
function jpegFile(name, bytes) {
  fs.writeFileSync(path.join(root, 'upload/2026/10/05', name + '.jpg'), bytes);
  return '/profile/upload/2026/10/05/' + name + '.jpg';
}

test('WeChat and Alipay JPEG codes may carry export metadata after their complete image', () => {
  for (const channel of ['wx', 'zfb']) for (const suffix of [Buffer.alloc(0), Buffer.from('export-metadata-24-bytes!')]) {
    const { store, admin } = setup(), originalBank = structuredClone(store.state.content.store.pay);
    const image = jpegFile(channel + '-metadata-' + suffix.length, Buffer.concat([jpeg, suffix]));
    const result = admin({ channel, value: { [channel + '_name']: '真实户名', [channel + '_image']: image } }, 'PUT');
    assert.equal(result.code, 200, result.msg);
    assert.equal(admin().data.payment[channel + '_image'], image);
    for (const [key, value] of Object.entries(originalBank)) assert.equal(admin().data.payment[key], value);
    assert.equal(store.state.platformPaymentHistory.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(root, image.slice('/profile/'.length))), Buffer.concat([jpeg, suffix]));
  }
});

test('JPEG metadata compatibility still rejects truncation, fake markers and oversized files without changing accounts', () => {
  const { store, admin } = setup(), before = JSON.stringify(store.state);
  const fakeThumbnail = Buffer.from([255, 225, 0, 6, 255, 217, 0, 0]);
  const invalid = [
    jpeg.subarray(0, -2),
    Buffer.concat([jpeg.subarray(0, 2), fakeThumbnail, jpeg.subarray(2, -2)]),
    Buffer.concat([Buffer.from([255,216,255]), Buffer.from('This is not a JPEG image'), Buffer.from([255,217])]),
    Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255,224,255,255]), jpeg.subarray(2)]),
    Buffer.concat([jpeg, Buffer.alloc(1024 * 1024)]),
  ];
  for (const [i, bytes] of invalid.entries()) {
    const image = jpegFile('invalid-jpeg-' + i, bytes);
    assert.equal(admin({ channel: 'wx', value: { wx_name: '户名', wx_image: image } }, 'PUT').code, 400, 'case ' + i);
    assert.equal(JSON.stringify(store.state), before);
  }
});
test('platform QR maintenance preserves bank, other channels and store settings, and records rotations', () => {
  const { store, admin } = setup();
  const bank = structuredClone(store.state.content.store.pay), storeBefore = structuredClone(store.state.content.store);
  const wx = { wx_name: ' 微信户名 ', wx_account: 'wx-platform', wx_image: code('wx'), bank_card: 'should-be-ignored' };
  assert.equal(admin({ channel: 'wx', value: wx }, 'PUT').code, 200);
  assert.equal(admin({ channel: 'zfb', value: { zfb_name: '支付宝户名', zfb_image: code('zfb') } }, 'PUT').code, 200);
  assert.equal(admin({ channel: 'wx', value: { wx_name: '新微信户名', wx_image: code('new') } }, 'PUT', { userId: 2, userName: '另一管理员' }).code, 200);
  const saved = admin().data;
  assert.equal(saved.payment.wx_name, '新微信户名'); assert.equal(saved.payment.wx_image, code('new'));
  assert.equal(saved.payment.zfb_name, '支付宝户名'); assert.equal(saved.payment.zfb_image, code('zfb'));
  for (const [key, value] of Object.entries(bank)) assert.equal(saved.payment[key], value);
  const { pay: ignored, ...settings } = store.state.content.store, { pay: ignoredBefore, ...settingsBefore } = storeBefore;
  assert.deepEqual(settings, settingsBefore);
  assert.equal(saved.updatedBy, '另一管理员'); assert(saved.updatedAt);
  assert.equal(store.state.platformPaymentHistory.length, 3);
  assert.equal(store.state.platformPaymentHistory[2].before.wx_name, '微信户名');
  assert.equal(store.state.platformPaymentHistory[2].before.wx_image, code('wx'));
  assert.equal(store.state.platformPaymentHistory[2].operatorId, 2);
  assert.equal(store.state.platformPaymentHistory[2].after.wx_name, '新微信户名');
});
test('invalid platform receiving data never alters existing configuration or history', () => {
  const { store, admin } = setup(), before = JSON.stringify(store.state);
  for (const channel of ['unknown', '__proto__', 'constructor', null, ['wx'], { toString: 'wx' }]) assert.equal(admin({ channel, value: {} }, 'PUT').code, 400);
  for (const image of ['https://other.example/qr.png', '/profile/upload/../secret.png', code('missing'), code('fake'), 'data:image/png;base64,aaa']) {
    assert.equal(admin({ channel: 'wx', value: { wx_name: '户名', wx_image: image } }, 'PUT').code, 400);
  }
  for (const value of [{ bank: '银行', bank_name: '户名', bank_card: '123' }, { bank: '<script>', bank_name: '户名', bank_card: '6222000000000000' }]) assert.equal(admin({ channel: 'bank', value }, 'PUT').code, 400);
  assert.equal(admin({ channel: 'wx', value: { wx_name: '', wx_image: code('wx') } }, 'PUT').code, 400);
  assert.equal(admin({ channel: 'wx', value: [] }, 'PUT').code, 400);
  assert.equal(admin({}, 'DELETE').code, 400);
  assert.equal(JSON.stringify(store.state), before);
});
test('bank maintenance retains uploaded QR and query exposes only receiving fields', () => {
  const { store, admin } = setup();
  admin({ channel: 'wx', value: { wx_name: '微信户名', wx_image: code('wx') } }, 'PUT');
  assert.equal(admin({ channel: 'bank', value: { bank: '新银行', bank_name: '新户名', bank_card: '6222111111111111', bank_branch: '新支行' } }, 'PUT').code, 200);
  store.state.content.store.pay.secret = 'private';
  const view = admin().data.payment;
  assert.equal(view.bank_card, '6222111111111111'); assert.equal(view.wx_image, code('wx')); assert.equal(view.secret, undefined);
});
