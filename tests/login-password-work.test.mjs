import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { limitLoginWork, loginPasswordConcurrency, LoginQueueFull } from '../server/login-password-work.mjs';

test('login CPU budget considers affinity, parent quotas, v1 and an explicit override', () => {
  const read = (files) => path => files[path] ?? '';
  const group = {'/proc/self/cgroup':'0::/apps/tea'};
  const cg = (max, parent='max 100000') => read({...group,
    '/sys/fs/cgroup/apps/tea/cpu.max':max,'/sys/fs/cgroup/apps/cpu.max':parent});
  assert.equal(loginPasswordConcurrency('',8,cg('100000 100000')),1);
  assert.equal(loginPasswordConcurrency('',8,cg('200000 100000')),1);
  assert.equal(loginPasswordConcurrency('',8,cg('400000 100000')),2);
  assert.equal(loginPasswordConcurrency('',1,cg('max 100000')),1);
  assert.equal(loginPasswordConcurrency('',8,cg('max 100000','100000 100000')),1);
  const v1 = {'/proc/self/cgroup':'9:cpu,cpuacct:/docker/test',
    '/sys/fs/cgroup/cpu/cpu.cfs_quota_us':'400000','/sys/fs/cgroup/cpu/cpu.cfs_period_us':'100000'};
  assert.equal(loginPasswordConcurrency('',8,read(v1)),2);
  assert.equal(loginPasswordConcurrency('',8,read({})),1);
  assert.equal(loginPasswordConcurrency('2',2,cg('200000 100000')),2);
  assert.equal(loginPasswordConcurrency('0',8,cg('100000 100000')),1);
});

test('login work respects FIFO and the active bound even after failure or overflow', async () => {
  const started = [], finish = new Map();
  const run = limitLoginWork(async id => {
    started.push(id);
    await new Promise(resolve => finish.set(id,resolve));
    if (id === 2) throw new Error('verification failed');
    return id;
  }, 2, 2);
  const tasks = [1,2,3,4].map(run);
  const failed = assert.rejects(tasks[1],/verification failed/);
  await assert.rejects(run(5), LoginQueueFull);
  assert.deepEqual(started,[1,2]);
  finish.get(2)();
  await failed;
  assert.deepEqual(started,[1,2,3]);
  finish.get(1)();
  await tasks[0]; await setImmediate();
  assert.deepEqual(started,[1,2,3,4]);
  finish.get(3)(); finish.get(4)();
  assert.deepEqual(await Promise.all(tasks.slice(2)),[3,4]);
});
