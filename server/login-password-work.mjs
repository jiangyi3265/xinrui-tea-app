import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { posix } from 'node:path';
import { prepareLoginPasswordCheck } from './store.mjs';

function readText(path) {
  try { return readFileSync(path, 'utf8').trim(); } catch { return ''; }
}

export function loginPasswordConcurrency(override, affinity = availableParallelism(), read = readText) {
  const explicit = Number(override);
  if (/^[1-9]\d*$/.test(override ?? '') && Number.isSafeInteger(explicit)) return explicit;
  // Docker can expose the container itself or the host's whole hierarchy.
  // CPU affinity alone need not reflect a CFS bandwidth quota.
  let quota = Infinity, detected = false;
  const groups = read('/proc/self/cgroup').split('\n');
  for (const entry of groups) {
    const match = entry.match(/^\d+:([^:]*):(\/.*)$/);
    if (!match) continue;
    const v2 = match[1] === '';
    if (!v2 && !match[1].split(',').includes('cpu')) continue;
    const mounts = v2 ? ['/sys/fs/cgroup'] : ['/sys/fs/cgroup/cpu','/sys/fs/cgroup/cpu,cpuacct','/sys/fs/cgroup/cpuacct,cpu'];
    for (const mount of mounts) {
      let path = posix.resolve('/', match[2]);
      while (true) {
        const dir = posix.resolve(mount, '.' + path);
        const [max, period] = v2 ? read(dir + '/cpu.max').split(/\s+/)
          : [read(dir + '/cpu.cfs_quota_us'), read(dir + '/cpu.cfs_period_us')];
        if ((max === 'max' || max === '-1' || Number(max) > 0) && Number(period) > 0) {
          detected = true;
          if (Number(max) > 0) quota = Math.min(quota, Number(max) / Number(period));
        }
        if (path === '/') break;
        path = posix.dirname(path);
      }
    }
  }
  const cores = detected && affinity > 0 ? Math.min(affinity, quota) : 1;
  return Math.max(1, Math.min(2, Math.floor(cores / 2)));
}

export class LoginQueueFull extends Error {}

// Both SQL preflight and a locked retry share this FIFO. A separate uv thread
// per submitted login can otherwise spend the burst fighting the same CPU quota.
export function limitLoginWork(work, limit, maxWaiting = 32) {
  const waiting = [];
  let active = 0;
  return async (...args) => {
    if (active < limit) active++;
    else {
      if (waiting.length >= maxWaiting) throw new LoginQueueFull();
      await new Promise(resolve => waiting.push(resolve));
    }
    try { return await work(...args); }
    finally {
      const next = waiting.shift();
      if (next) next(); // Hand the occupied slot directly to the oldest waiter.
      else active--;
    }
  };
}

export const queuedLoginPasswordCheck = limitLoginWork(prepareLoginPasswordCheck,
  loginPasswordConcurrency(process.env.TEA_LOGIN_KDF_CONCURRENCY));
