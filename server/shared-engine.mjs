import http from 'node:http';
import crypto from 'node:crypto';
import { createMemoryStore } from './store.mjs';
import { queuedLoginPasswordCheck, LoginQueueFull } from './login-password-work.mjs';
import { sharedAdmin, sharedH5 } from './shared-api.mjs';
import { EngineStateCache } from './engine-state.mjs';
import { LoginProofs } from './login-proofs.mjs';

const secret = process.env.TEA_ENGINE_SECRET;
if (!secret || secret.length < 32) throw new Error('TEA_ENGINE_SECRET must contain at least 32 characters');
const expected = crypto.createHash('sha256').update(secret).digest();
const snapshots = new EngineStateCache();
const loginProofs = new LoginProofs();
http.createServer(async (req, res) => {
  const reply = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  const provided = crypto.createHash('sha256').update(String(req.headers['x-tea-engine-secret'] || '')).digest();
  if (!crypto.timingSafeEqual(provided, expected)) return reply(403, { error: 'Forbidden' });
  if (req.method !== 'POST' || req.url !== '/execute') return reply(404, { error: 'Not found' });
  try {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024 * 1024) return reply(413, { error: 'State too large' }); chunks.push(chunk); }
    const request = JSON.parse(Buffer.concat(chunks));
    const { route, params = {}, token = '', method, actor } = request;
    const login = !actor && method === 'POST' && route === '/member/accountLogin';
    if (request.loginPhase === 'prepare') {
      if (!login || request.stateProtocol !== 4 || !/^[a-f0-9]{64}$/.test(request.stateKey || '') ||
          request.state !== undefined) return reply(400, { error: 'Invalid login preparation' });
      const state = snapshots.inputState(request);
      if (!state) return reply(200, { stateProtocol: 4, stateRequired: true });
      const member = state.users.find(user => user.phone === params.phone);
      return reply(200, { loginProof: await loginProofs.prepare(params, member) });
    }
    let checkLoginPassword;
    if (login && String(params.password || '').length <= 128) {
      const member = snapshots.inputState(request)?.users?.find(user => user.phone === params.phone);
      if (member) checkLoginPassword = loginProofs.consume(request.loginProof, params, member) ??
        await queuedLoginPasswordCheck(params.password, member.passwordHash);
    }
    reply(200, snapshots.execute(request, (state, readSnapshot) => {
      const store = createMemoryStore(state, () => {}, 'shared');
      store.checkLoginPassword = checkLoginPassword;
      store.readSnapshot = readSnapshot;
      const member = actor || login || !token ? null : store.user(token);
      const subject = actor ? 'admin:' + actor.userId : member?.member_id ? 'member:' + member.member_id : 'anonymous';
      const result = actor ? sharedAdmin(store, route, params, actor, method) : sharedH5(store, route, params, token, method);
      if (login && result.code === 1) {
        // A browser can switch from an existing account to a different one.
        // Attribute this login to the member named in the newly issued session.
        const session = state.sessions[result.data.token];
        if (session?.memberId == null) throw new Error('Missing issued login session');
        return { result, subject: 'member:' + session.memberId };
      }
      return { result, subject };
    }));
  } catch (error) {
    if (error instanceof LoginQueueFull) return reply(503, { error: 'Login queue is busy' });
    console.error('Business execution failed:', error.name);
    reply(500, { error: 'Business execution failed; no state committed' });
  }
}).listen(Number(process.env.TEA_ENGINE_PORT || 8091), process.env.TEA_ENGINE_BIND_ADDRESS || '127.0.0.1', () => console.log('Private tea engine listening (authenticated internal service)'));
