import assert from 'node:assert/strict';
import test from 'node:test';
import { privateState } from '../server/clone-state.mjs';
import { sharedH5 } from '../server/shared-api.mjs';
import { createMemoryStore, passwordHash, prepareLoginPasswordCheck } from '../server/store.mjs';
import { snapshotReadAllowed } from '../server/read-routes.mjs';
import { clock } from '../server/schedule.mjs';

function request(state, route, params = {}, token = '', method = 'POST') {
  const store = createMemoryStore(privateState(state), () => {}, 'shared');
  return sharedH5(store, route, params, token, method);
}

test('off-thread login check stays bound to the supplied credential and rechecks account status', async () => {
  const password = '017036', phone = '13900000001';
  const oldHash = passwordHash(password);
  const member = {phone, member_id:1, status:'0', passwordHash:oldHash};
  const state = {users:[member],sessions:{}};
  const store = createMemoryStore(state, () => {}, 'shared');
  const check = await prepareLoginPasswordCheck(password, oldHash);
  assert.equal(check(password,oldHash),true);
  assert.equal(check('different',oldHash),false);
  store.checkLoginPassword = check;
  const login = () => sharedH5(store,'/member/accountLogin',{phone,password},'','POST');
  member.status='1';
  assert.equal(login().code,0);
  member.status='0';
  member.passwordHash=passwordHash('654321');
  assert.equal(login().code,0);
  assert.deepEqual(state.sessions,{});
  assert.equal((await prepareLoginPasswordCheck('incorrect',oldHash))('incorrect',oldHash),false);
  member.passwordHash=oldHash;
  assert.equal(login().code,1);
});

test('entry bundles match individual page reads and keep viewer-dependent results private', t => {
  t.mock.method(clock, 'now', () => Date.parse('2026-12-01T09:31:00+08:00'));
  const state = {
    nextId:10, catalog:[], auctions:[], auctionBids:[],
    content:{ banners:[{image:'home.png'}], agreement:{consignment_rule:'sign here'} },
    users:[
      {member_id:1, nickName:'seller', e_card_number:'17.00', sign_image:'signed', certification:{status:'已通过'},
        warehouse:[{order_id:65, goods_id:99, goods_name:'tea', pay_status:'寄卖中', sale_price:'21.00'}]},
      {member_id:2, e_card_number:'3.00', certification:{status:'待审核'}}
    ],
    sessions:{first:{memberId:1, expires:Date.now()+60000}, second:{memberId:2, expires:Date.now()+60000}}
  };
  const home = request(state, '/index/getHomeBootstrap', {category_id:22, homepage:0, member_id:2}, 'first').data;
  assert.deepEqual(home, {
    store:request(state, '/index/getStoreInfo').data, banner:request(state, '/index/getBannerList').data,
    categories:request(state, '/goods/getCategory').data, goods:request(state, '/category/getCategoryGoodsList', {homepage:1, marketplace:1}).data,
  });
  assert.equal(home.goods.list.data[0].is_own,false);
  assert.deepEqual(request(state, '/index/getHomeBootstrap', {}, 'second').data, home);
  state.content.banners[0].image = 'replacement.png';
  assert.equal(request(state, '/index/getHomeBootstrap').data.banner[0].image, 'replacement.png');
  for (const token of ['first','second','']) {
    const hall = request(state, '/goods/getHallBootstrap', {}, token);
    assert.deepEqual(hall.data, {
      sessions:request(state, '/goods/getLootList', {}, token).data,
      subscribe:request(state, '/index/getSubscribeSetting', {}, token).data,
      notice:request(state, '/member/getNotice', {}, token)
    });
    const args = {session_id:'grab'};
    assert.deepEqual(request(state, '/goods/checkGrabEntry', args, token).data, {
      business:request(state, '/index/close_consignment', args, token),
      identity:request(state, '/certification/getIsRealName', {}, token)
    });
  }
  assert.equal(request(state, '/goods/checkGrabEntry', {}, 'second').data.identity.code, 0);
  assert.equal(request(state, '/goods/checkGrabEntry', {}, 'first').data.identity.code, 1);
  state.users[0].status = '1';
  assert.equal(request(state, '/goods/checkGrabEntry', {}, 'first').data.identity.code, -500);
  delete state.content.agreement;
  assert.equal(request(state, '/goods/getHallBootstrap', {}, 'second').data.notice.code, 0);
});

test('snapshot lookup isolates member data and applies account changes at their own revision', () => {
  const expiration = Date.now()+60000;
  const sessions = { token:{memberId:1,expires:expiration}, text:{memberId:'1',expires:expiration}, expired:{memberId:1,expires:0} };
  const users = [{member_id:1, nickName:'first'}, {member_id:1, nickName:'duplicate'}, {member_id:'1', nickName:'text'}];
  function readStore(list) {
    const snapshot = { users:list, sessions };
    const store = createMemoryStore(privateState(snapshot), () => {}, 'shared');
    store.readSnapshot = snapshot;
    return store;
  }
  const first = readStore(users), second = readStore(users);
  first.user('token').nickName = 'local change';
  assert.equal(second.user('token').nickName, 'first');
  assert.equal(second.user('text').nickName, 'text');
  assert.equal(second.user('expired'), null);
  assert.equal(second.user('absent'), null);
  assert.equal(readStore([{...users[0], status:'1'},...users.slice(1)]).user('token'), null);
  assert.equal(readStore([{...users[0], deletedAt:'now'},...users.slice(1)]).user('token'), null);
  assert.equal(second.user('token').nickName, 'first');
  const mutable = createMemoryStore({users:[...users],sessions:{...sessions}}, () => {}, 'shared');
  const {user} = mutable;
  assert.equal(user('token').nickName,'first');
  mutable.state.users.shift();
  assert.equal(user('token').nickName,'duplicate');
  delete mutable.state.sessions.token;
  assert.equal(user('token'),null);
});

test('login checks only the supplied account and initializes its legacy fields on success', () => {
  const password = 'old.12345';
  const state = { users: [
    { phone: '10000000001', member_id: 1, passwordHash: passwordHash(password) },
    { phone: '10000000002', member_id: 2 }
  ], sessions: {} };
  const store = createMemoryStore(state, () => {}, 'shared');
  const login = (p, method = 'POST') => sharedH5(store, '/member/accountLogin', p, '', method);
  const credentials = { phone: state.users[0].phone, password };
  assert.equal(login(credentials, 'GET').code, 0);
  assert.equal(login({ ...credentials, password: 'wrong' }).code, 0);
  assert.equal(login({ ...credentials, phone: '10000000003' }).code, 0);
  assert.deepEqual(state.sessions, {});
  assert.equal(state.users[0].warehouse, undefined);
  const session = login(credentials);
  assert.equal(session.code, 1);
  assert.equal(store.user(session.data.token), state.users[0]);
  assert.deepEqual(state.users[0].warehouse, []);
  assert.equal(state.users[1].warehouse, undefined);
  assert.equal(snapshotReadAllowed({ route: '/member/accountLogin', method: 'POST' }), false);
  state.users[0].status = '1';
  assert.match(login(credentials).msg, /暂停/);
  assert.match(login({ ...credentials, password: 'wrong' }).msg, /账号或密码错误/);
  state.users[0].status = '0';
  state.users[0].deletedAt = '2026-12-01';
  assert.equal(login(credentials).code, 0);
  assert.equal(Object.keys(state.sessions).length, 1);
});

test('hall notices and certification retain access rules without loading other members or historical sessions', () => {
  const member = { member_id: 1, sign_image: 'signature', certification: { status: '已通过' } };
  const state = { users: [member, { member_id: 2 }], sessions: { first: { memberId: 1, expires: Date.now()+60000 } },
    content: { agreement: { consignment_rule: 'hall rules' } }, catalog: [],
    adminNotices: [{ noticeId: 9, noticeTitle: 'Visible', noticeContent: 'current' }, { noticeId: 110, status:'1' }]
  };
  Object.defineProperty(state, 'offlineSessions', {get(){ assert.fail('unrelated session history read'); }});
  Object.defineProperty(state.users[1], 'orders', {get(){ assert.fail('unrelated member history read'); }});
  const store = createMemoryStore(state, () => {}, 'shared');
  const call = (route, token = '', p = {}) => sharedH5(store, route, p, token, 'POST');
  assert.equal(snapshotReadAllowed({ route: '/notice/getNotice', method:'POST' }), true);
  assert.deepEqual(call('/notice/getNotice').data.map(n => n.id), [9]);
  assert.equal(call('/notice/getNoticeInfo', '', {id:110}).code, 0);
  assert.equal(call('/notice/getNoticeInfo', '', {id:10}).data.title, '用户须知');
  assert.deepEqual(call('/member/getNotice','first').data, { is_sign:1, content:'hall rules' });
  assert.equal(call('/certification/getIsRealName','first').code, 1);
  assert.deepEqual(call('/certification/status','first').data, member.certification);
  for (const route of ['/member/getNotice','/certification/getIsRealName','/certification/status']) {
    assert.equal(call(route).code, -500);
    member.status='1';
    assert.equal(call(route,'first').code, -500);
    member.status='0';
  }
});

test('homepage configuration reads do not visit member histories or resolve grab sessions', () => {
  const content = {
    store: { name: 'Live store', register_verify: '1' },
    navigation: [{ name: 'Home' }],
    banners: [{ image: 'first.png' }]
  };
  const state = { content, sessions: {}, users: [], offlineSessions: {} };
  const store = createMemoryStore(state, () => {}, 'shared');
  for (const field of ['users', 'offlineSessions']) {
    Object.defineProperty(state, field, { get() { assert.fail('unexpected read of ' + field); } });
  }
  const read = route => sharedH5(store, route, {}, '', 'GET').data;
  assert.equal(snapshotReadAllowed({ route: '/index/getLoginPageInfo', method: 'POST' }), true);
  assert.deepEqual(read('/index/getLoginPageInfo'), { name: '', toExamine: '' });
  content.share = { name: 'Login greeting', images: 'large image', description: 'extra' };
  content.store.toExamine = '2';
  assert.deepEqual(read('/index/getShareInfo'), content.share);
  assert.deepEqual(read('/index/getLoginPageInfo'), { name: 'Login greeting', toExamine: '2' });
  delete content.store.toExamine;
  assert.deepEqual(read('/index/getStoreInfo'), { name: 'Live store', register_verify: '0' });
  assert.deepEqual(read('/index/getNavLists'), content.navigation);
  const first = read('/index/getBannerList');
  first[0].image = 'local.png';
  assert.equal(content.banners[0].image, 'first.png');
  content.banners[0].image = 'second.png';
  assert.deepEqual(read('/index/getBannerList'), [{ image: 'second.png' }]);
  assert.equal(request({ sessions: {}, users: [] }, '/index/getStoreInfo').data.register_verify, '0');
  assert.deepEqual(request({ sessions: {}, users: [] }, '/index/getNavLists').data, []);
  assert.equal(sharedH5(store, '/index/getBannerList', {}, '', 'DELETE').code, 0);
});

test('catalog, hall and profile pages leave unrelated transaction histories untouched for legacy members', () => {
  // Copying one of these arrays just to browse scales with the full history.
  const history = new Proxy([{ id: 1 }], { get(target, key, receiver) {
    if (key === 'slice' || key === 'map') assert.fail('copied unrelated transaction history');
    return Reflect.get(target, key, receiver);
  } });
  const state = {
    users: [
      { member_id: 1, nickName: 'First', orders: history, ledger: history },
      { member_id: 2, nickName: 'Second', orders: history, ledger: history, payment: { bank: 'second bank' } },
      { member_id: 3, status: '1' }, { member_id: 4, deletedAt: '2026-01-01' }
    ],
    sessions: Object.fromEntries([1,2,3,4].map(memberId => ['token' + memberId, { memberId, expires: Date.now() + 3600000 }])),
    content: { business: { grabLimit: 7 } }, nextId: 100, catalog: [], auctions: [], auctionBids: []
  };
  state.sessions.expired = { memberId: 1, expires: Date.now() - 1 };
  for (const [route, params] of [
    ['/goods/getLootList', {}], ['/category/getCategoryGoodsList', { homepage: 1, marketplace: 1 }],
    ['/loodgoods/getCategoryGoodsList', { specialarea_id: 'grab' }], ['/goods/getCategory', {}],
    ['/index/getSubscribeSetting', {}], ['/index/close_consignment', {}]
  ]) {
    assert.equal(request(state, route, params, 'token1').code, 1, route);
  }
  const profile = token => request(state, '/member/getMemberDetails', {}, token);
  const first = profile('token1');
  assert.equal(first.code, 1);
  assert.equal(first.data.member_id, 1);
  assert.equal(first.data.grabLimit, 7);
  assert.deepEqual(first.data.pay_info, {});
  assert.equal(profile('token2').data.pay_info.bank, 'second bank');
  for (const invalid of ['', 'token3', 'token4', 'expired']) assert.equal(profile(invalid).code, -500);
  assert.equal(Object.hasOwn(state.users[0], 'warehouse'), false);
  assert.equal(Object.hasOwn(state.users[0], 'payment'), false);
});
