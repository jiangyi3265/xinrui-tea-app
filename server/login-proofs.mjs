import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { queuedLoginPasswordCheck } from './login-password-work.mjs';

// Internal, one-use handoff from password derivation to the SQL-locked login.
// Only an opaque handle leaves the engine. No plaintext password or reusable
// credential is kept in the handoff table.
export class LoginProofs {
  #key = randomBytes(32);
  #pending = new Map();
  #preparing = 0;
  #now;
  constructor(now = () => performance.now()) { this.#now = now; }

  #binding(params, member) {
    return createHmac('sha256', this.#key)
      .update(JSON.stringify([params.phone, params.password, member.member_id, member.passwordHash]))
      .digest();
  }

  async prepare(params, member) {
    const handle = randomBytes(32).toString('hex');
    if (!member || typeof params.phone !== 'string' || typeof params.password !== 'string' ||
        params.password.length > 128 || this.#preparing >= 32) return handle;
    this.#preparing++;
    try {
      const check = await queuedLoginPasswordCheck(params.password, member.passwordHash);
      if (!check) return handle;
      const now = this.#now();
      for (const [id, proof] of this.#pending) {
        if (proof.expires > now && this.#pending.size < 512) break;
        this.#pending.delete(id);
      }
      this.#pending.set(handle, { expires: now + 30000, binding: this.#binding(params, member),
        matches: check(params.password, member.passwordHash) });
    } finally { this.#preparing--; }
    return handle;
  }

  consume(handle, params, member) {
    const proof = this.#pending.get(handle);
    if (!proof) return;
    this.#pending.delete(handle);
    if (!member || typeof params.phone !== 'string' || typeof params.password !== 'string' ||
        params.password.length > 128 || proof.expires <= this.#now() ||
        !timingSafeEqual(proof.binding, this.#binding(params, member))) return;
    const password = params.password, stored = member.passwordHash;
    return (input, credential) => input === password && credential === stored && proof.matches;
  }
}
