import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { findByField } from './clone-state.mjs';

export function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(String(password), salt, 32).toString('hex')}`;
}
export function passwordMatches(password, stored) {
  if (!stored) return false;
  const [salt, digest] = stored.split(':');
  if (!salt || !/^[a-f0-9]{64}$/.test(digest || '')) return false;
  const actual = passwordHash(password, salt).split(':')[1];
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(digest, 'hex'));
}

const scryptAsync = promisify(crypto.scrypt);
// A pending login can derive its key off the event loop while other shoppers
// browse. Only the current request can reuse the check, for the identical
// input and stored credential. A changed password is checked again.
export async function prepareLoginPasswordCheck(password, stored) {
  if (typeof stored !== 'string') return;
  const [salt, digest] = stored.split(':');
  if (!salt || !/^[a-f0-9]{64}$/.test(digest || '')) return;
  const actual = await scryptAsync(String(password), salt, 32);
  const matches = crypto.timingSafeEqual(actual, Buffer.from(digest, 'hex'));
  return (input, credential) => input === password && credential === stored
    ? matches : passwordMatches(input, credential);
}
export function createStore(file = '.local/data.json') {
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {
    users: [{
      member_id: 1, phone: '13800138000', nickName: '本地演示',
      passwordHash: passwordHash('tea-demo-2026'),
      headimg: '/h5/static/img/photo.e65d4f32.png',
      amount: '0.00', e_card_number: '0.00', score: '0.00',
      invitation_code: 'DEMO001', is_advance: 0, advance_expired: '',
      addresses: [], orders: [], ledger: [], payment: {},
    }], sessions: {}, nextId: 100,
  };
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };
  save();
  return createMemoryStore(state, save);
}

// A published snapshot never changes. Keep only positions so callers always
// receive their private member object, even when two requests share an index.
const memberPositions = new WeakMap();

function findSnapshotMember(snapshotUsers, users, memberId) {
  let positions = memberPositions.get(snapshotUsers);
  if (!positions) {
    positions = new Map();
    for (let i = 0; i < snapshotUsers.length; i++) {
      const id = snapshotUsers[i].member_id;
      if (!positions.has(id)) positions.set(id, i);
    }
    memberPositions.set(snapshotUsers, positions);
  }
  const index = positions.get(memberId);
  return index === undefined ? undefined : users[index];
}

// One request owns this object. In shared mode RuoYi commits the resulting
// state in MySQL; the compatibility engine never writes a second data store.
export function createMemoryStore(state, save = () => {}, mode = 'demo') {
  const store = { state, save, mode, id: () => ++state.nextId, user(token) {
    const source = store.readSnapshot;
    const session = (source || state).sessions[token];
    if (!session || session.expires < Date.now()) return null;
    const user = source ? findSnapshotMember(source.users, state.users, session.memberId)
      : findByField(state.users, 'member_id', session.memberId);
    // A member disabled by the RuoYi admin must lose access immediately,
    // including already-issued H5 sessions.
    return user?.status === '1' || user?.deletedAt ? null : user;
  }, login(user) {
    const token = crypto.randomBytes(32).toString('hex');
    state.sessions[token] = { memberId: user.member_id, expires: Date.now() + 86400000 };
    save();
    return token;
  } };
  return store;
}
