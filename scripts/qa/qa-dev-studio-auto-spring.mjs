// macOS + JDK 17+ + cached Maven dependencies. Use only the disposable copy
// from startSpringFixture, deliberately removing its manual replay entry.
import '../../tests/electron/helpers/isolated-studio-data.cjs';
import assert from 'node:assert/strict';
import { access, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime } from '../../electron/main/domains/dev-studio/runtime.cjs';
import { startSpringFixture } from './fixtures/dev-studio-spring/fixture.mjs';

const fixture = await startSpringFixture();
const { cwd, file, line, port } = fixture;
const settings = new Map();
const database = {
  getSetting: (key, initial) => settings.get(key) ?? initial,
  setSetting: (key, value) => settings.set(key, value),
};
const manifest = path.join(cwd, 'src/test/resources/weave-replay.json');
const entry = path.join(cwd, 'web/target/test-classes/qa/refund/TestReplay.class');
const config = { id: 'spring', name: 'Spring Boot', kind: 'java-attach', port };
let runtime, pending, closing;

async function waitRun(accept) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const [run] = (await runtime.request({ action: 'state' })).runs;
    if (!run || ['failed', 'done', 'stopped'].includes(run.state)) assert.fail(run?.error || run?.state || 'Missing JVM');
    if (accept(run)) return run;
    await delay(40);
  }
  assert.fail('Timed out waiting for the Spring Boot debugger');
}

async function replayPair(snapshotId, orderId, stubs) {
  const { plan, error } = await runtime.pauseTrial({ action: 'plan', snapshotId, args: [orderId, 81], stubs });
  assert.ok(plan?.token, error);
  assert.equal(plan.auto, true);
  assert.notEqual(plan.main, fixture.mainClass);
  assert.ok(Array.isArray(plan.beans));
  assert.ok(Array.isArray(plan.interfaces));
  for (const name of ['Orders', 'PaymentGateway']) {
    assert.ok(plan.interfaces.some(item => item.includes(name)), 'Missing auto-discovered interface ' + name);
  }
  const request = { action: 'replay', snapshotId, token: plan.token };
  const result = await runtime.pauseTrial(request);
  assert.ok(result.replay, result.error);
  assert.ok((await runtime.pauseTrial(request)).error, 'A replay confirmation cannot be reused');
  return result.replay;
}

function needOf(result, label) {
  const { need } = result;
  assert.ok(need?.key && typeof need.key === 'string');
  assert.match(need.label, label);
  assert.ok(need.type && typeof need.type === 'string');
  return need;
}

async function cleanup() {
  try { await runtime?.dispose(); }
  finally {
    await fixture.close();
    await pending?.catch(() => {});
  }
}
function close() { return closing ??= cleanup(); }
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => close().finally(() => process.exit(1)));
}

try {
  await unlink(manifest);
  await unlink(entry);
  const initial = await fixture.stats();
  assert.equal(initial.proxy, true);
  assert.deepEqual(initial.calls, []);
  runtime = createRuntime({ cwd, database, changed() {}, assertOpen() {} });
  await runtime.request({ action: 'start', config, debug: true, points: [{ path: file, line }] });
  const { id } = await waitRun(run => run.verified?.some(p => p.path === file && p.line === line));
  pending = fixture.refund(80);
  pending.catch(() => {});
  const paused = await waitRun(run => run.state === 'paused');
  const frame = paused.frameIndex || 0;
  assert.deepEqual([paused.stack[frame].path, paused.stack[frame].line], [file, line]);
  assert.deepEqual(paused.capture.params.map(p => p.value), ['ORD-1024', 80]);
  const { snapshot, error } = await runtime.pauseTrial({
    action: 'capture', id, pauseId: paused.pauseId, targetId: paused.targetId, path: file, frame,
  });
  assert.ok(snapshot?.id, error);
  assert.equal(snapshot.method, 'refund');
  assert.equal(snapshot.descriptor, '(Ljava/lang/String;I)Ljava/lang/String;');
  console.log('Spring Boot', initial.boot, '· JDI refund(String, int) · no manifest or compiled test entry');

  const first = await replayPair(snapshot.id, 'ORD-1024', []);
  const available = needOf(first.base, /Orders.*available/);
  assert.equal(needOf(first.current, /Orders.*available/).key, available.key);
  const stubs = [{ key: available.key, value: '80' }];
  const second = await replayPair(snapshot.id, 'ORD-1024', stubs);
  const payment = needOf(second.base, /PaymentGateway.*refund/);
  assert.notEqual(available.key, payment.key);
  assert.equal(second.current.value, 'REJECTED');
  console.log('Automatic dependency discovery · Orders.available → 80 · PaymentGateway.refund requested only by A');

  stubs.push({ key: payment.key, value: 'APPROVED' });
  const third = await replayPair(snapshot.id, 'ORD-1024', stubs);
  assert.deepEqual([third.base.value, third.current.value], ['APPROVED', 'REJECTED']);
  for (const result of [third.base, third.current]) {
    assert.equal(result.thrown, false);
    assert.ok(!result.need);
  }
  const changed = await replayPair(snapshot.id, 'ORD-1025', stubs);
  assert.equal(changed.base.value, 'APPROVED');
  assert.notEqual(needOf(changed.current, /Orders.*available/).key, available.key);
  console.log('80 approved / 81 rejected · changing the order invalidated the old stub');

  const after = await waitRun(run => run.state === 'paused');
  assert.equal(after.pauseId, paused.pauseId);
  assert.deepEqual(after.capture.params.map(p => p.value), ['ORD-1024', 80]);
  await runtime.request({ action: 'control', command: 'resume', id });
  assert.equal(await pending, 'APPROVED');
  const finished = await fixture.stats();
  assert.deepEqual([finished.reads, finished.commits, finished.payments], [1, 1, 1]);
  assert.deepEqual(finished.calls, ['orders.available(ORD-1024)', 'pay.refund(ORD-1024,80)']);
  for (const file of [manifest, entry]) await assert.rejects(access(file), { code: 'ENOENT' });
  console.log('PASS automatic Spring replay · original HTTP 80 APPROVED · 1 commit · 1 fake payment');
} finally {
  await close();
}
