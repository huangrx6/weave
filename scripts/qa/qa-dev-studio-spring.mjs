// Requires Java 17+ and a local Maven cache. Both the app and the replay
// project are copies of the dedicated QA fixture, never the user's repository.
import '../../tests/electron/helpers/isolated-studio-data.cjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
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
let runtime;
const config = { id: 'spring', name: 'Spring Boot', kind: 'java-attach', port };
const points = [line, fixture.overloadLine].map(line => ({ path: file, line }));
const stats = async (reads, payments) => {
  const state = await fixture.stats();
  assert.equal(state.proxy, true);
  assert.equal(state.reads, reads);
  assert.equal(state.payments, payments);
  assert.equal(state.commits, reads);
  assert.equal(state.rollbacks, 0);
  assert.equal(state.cacheMisses, reads ? 1 : 0);
  return state;
};

async function waitRun(accept) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const run = (await runtime.request({ action: 'state' })).runs[0];
    if (run.state === 'failed' || run.state === 'done') assert.fail(run.error || run.log || run.state);
    if (accept(run)) return run;
    await delay(40);
  }
  assert.fail('Timed out waiting for the Spring Boot debugger');
}

async function replayPair(snapshotId, orderId, amount) {
  const prepared = await runtime.pauseTrial({ action: 'plan', snapshotId, args: [orderId, amount] });
  assert.ok(prepared.plan?.token, prepared.error);
  assert.equal(prepared.plan.main, fixture.mainClass);
  const request = { action: 'replay', snapshotId, token: prepared.plan.token };
  const { replay, error } = await runtime.pauseTrial(request);
  assert.ok(replay, error);
  assert.ok((await runtime.pauseTrial(request)).error, 'Replay token should only work once');
  return replay;
}

function frameOf(run, expectedLine = line) {
  const frame = run.frameIndex || 0;
  assert.deepEqual([run.stack[frame].path, run.stack[frame].line], [file, expectedLine]);
  return { id: run.id, pauseId: run.pauseId, frame, path: file, targetId: run.targetId };
}

let pending, closing;
async function cleanup() {
  try { await runtime?.dispose(); }
  finally {
    await fixture.close();
    await pending?.catch(() => {});
  }
}
function close() {
  return closing ??= cleanup();
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => close().finally(() => process.exit(1)));
}

try {
  runtime = createRuntime({ cwd, database, changed() {}, assertOpen() {} });
  const { boot } = await stats(0, 0);
  await runtime.request({ action: 'start', config, debug: true, points });
  const { id } = await waitRun(run => points.every(point =>
    run.verified?.some(p => p.path === file && p.line === point.line)));
  pending = fixture.refund(80);
  pending.catch(() => {});
  const run = await waitRun(run => run.state === 'paused');
  const selected = frameOf(run);
  assert.equal(run.capture.owner, 'qa.refund.RefundService');
  assert.equal(run.capture.method, 'refund');
  assert.equal(run.capture.descriptor, '(Ljava/lang/String;I)Ljava/lang/String;');
  assert.deepEqual(run.capture.params.map(p => [p.name, p.value]), [['orderId', 'ORD-1024'], ['amount', 80]]);
  assert.equal(run.capture.locals.find(p => p.name === 'available')?.value, 80);
  const { snapshot, error } = await runtime.pauseTrial({ action: 'capture', ...selected });
  assert.ok(snapshot?.id, error);
  assert.equal(snapshot.source, fixture.source);
  assert.ok((await runtime.pauseTrial({ action: 'capture', ...selected, fromEntry: true })).error,
    'A pause alone must not be presented as a recorded entry');
  console.log('Spring Boot', boot, '· JDI paused in RefundService at line', line, '· amount 80, available 80');

  const snapshotId = snapshot.id;
  const compare = args => runtime.pauseTrial({ action: 'compare', snapshotId, args });
  const ab = await compare(['ORD-1024', 81]);
  assert.equal(ab.error, undefined, ab.error);
  assert.equal(ab.base.stopped, true);
  assert.equal(ab.base.steps.at(-1).kind, 'stop');
  assert.match(ab.current.value, /REJECTED/);
  const condition = result => result.steps.find(s => s.line === line && s.kind === 'branch')?.value;
  assert.equal(condition(ab.base), 'false');
  assert.equal(condition(ab.current), 'true');
  const changed = await compare(['ORD-1025', 81]);
  assert.ok(changed.error && !changed.current, 'An order change must invalidate available');
  assert.equal((await waitRun(r => r.state === 'paused')).capture.params[1].value, 80);
  console.log('Local A stopped before payment · B rejected · changing order invalidated the balance');

  let forward;
  if (process.platform === 'darwin') {
    forward = await replayPair(snapshotId, 'ORD-1024', 81);
    assert.deepEqual(forward.base, {
      value: 'APPROVED', thrown: false, calls: ['orders.available(ORD-1024)', 'pay.refund(ORD-1024,80)'],
    });
    assert.deepEqual(forward.current, {
      value: 'REJECTED', thrown: false, calls: ['orders.available(ORD-1024)'],
    });
    for (const [order, amount, value, calledGateway] of [
      ['ORD-1025', 81, 'APPROVED', true],
      ['ORD-404', 80, 'Missing order fixture', false],
      ['ORD-1024', 79, 'Missing payment fixture', true],
      ['ORD-1024', 78, 'Simulated gateway timeout', true],
    ]) {
      const pair = await replayPair(snapshotId, order, amount);
      const calls = ['orders.available(' + order + ')'];
      if (calledGateway) calls.push('pay.refund(' + order + ',' + amount + ')');
      assert.deepEqual(pair.base, forward.base);
      assert.deepEqual(pair.current, { value, thrown: value !== 'APPROVED', calls });
    }
    console.log('Missing order, missing payment stub and simulated gateway timeout · 3 Spring rollbacks');
    // Simulate an edit only inside the temporary checkout.
    const { plan, error: planError } = await runtime.pauseTrial({ action: 'plan', snapshotId, args: ['ORD-1024', 81] });
    assert.ok(plan?.token, planError);
    const sourcePath = path.join(cwd, file);
    try {
      await writeFile(sourcePath, fixture.source + '\n// changed since capture\n');
      const stale = await runtime.pauseTrial({ action: 'replay', snapshotId, token: plan.token });
      assert.ok(stale.error && !stale.replay, 'A changed source file must invalidate replay');
    } finally {
      await writeFile(sourcePath, fixture.source);
    }
    const afterReplay = await waitRun(r => r.state === 'paused');
    assert.equal(afterReplay.pauseId, selected.pauseId);
    assert.deepEqual(afterReplay.capture.params.map(p => p.value), ['ORD-1024', 80]);
    console.log('Isolated Spring replay · 80 approved, 81 rejected · other order 81 approved · confirmation tokens consumed');
  } else {
    assert.ok((await runtime.pauseTrial({ action: 'plan', snapshotId, args: ['ORD-1024', 81] })).error);
    console.log('No macOS sandbox · isolated replay unavailable, no fallback');
  }

  const armed = await runtime.pauseTrial({ action: 'entry', ...selected });
  assert.ok(armed.armed, armed.error);
  await runtime.request({ action: 'control', command: 'resume', id });
  assert.equal(await pending, 'APPROVED');
  const first = await stats(1, 1);
  assert.deepEqual(first.calls, ['orders.available(ORD-1024)', 'pay.refund(ORD-1024,80)']);
  assert.ok((await runtime.pauseTrial({ action: 'capture', ...selected })).error);

  // An identically named overload should neither consume the pending entry
  // recorder nor be routed into the configured (String, int) replay adapter.
  pending = fixture.review();
  pending.catch(() => {});
  const other = await waitRun(r => r.state === 'paused' && r.pauseId !== selected.pauseId);
  assert.equal(other.capture.method, 'refund');
  assert.equal(other.capture.descriptor, '(Ljava/lang/String;J)Ljava/lang/String;');
  assert.equal(other.capture.entry, undefined);
  const wrong = await runtime.pauseTrial({ action: 'capture', ...frameOf(other, fixture.overloadLine) });
  assert.ok(wrong.snapshot?.id, wrong.error);
  if (process.platform === 'darwin') {
    const mismatch = await runtime.pauseTrial({ action: 'plan', snapshotId: wrong.snapshot.id, args: ['ORD-1024', 81] });
    assert.match(mismatch.error, /签名不匹配/);
  }
  await runtime.pauseTrial({ action: 'drop', snapshotId: wrong.snapshot.id });
  await runtime.request({ action: 'control', command: 'resume', id });
  assert.equal(await pending, 'REVIEW_REQUIRED');
  assert.deepEqual(await stats(1, 1), first);
  console.log('JDI refund(String, long) · skipped int entry recorder · wrong replay signature refused');

  pending = fixture.refund(81);
  pending.catch(() => {});
  const next = await waitRun(r => r.state === 'paused' && r.pauseId !== other.pauseId);
  const fromEntry = await runtime.pauseTrial({ action: 'capture', ...frameOf(next), fromEntry: true });
  assert.ok(fromEntry.snapshot?.fromEntry, fromEntry.error);
  assert.deepEqual(fromEntry.snapshot.params.map(p => p.value), ['ORD-1024', 81]);
  if (forward) {
    const reverse = await replayPair(fromEntry.snapshot.id, 'ORD-1024', 80);
    assert.deepEqual(reverse.base, forward.current);
    assert.deepEqual(reverse.current, forward.base);
    console.log('80 → 81 and 81 → 80 · identical outcomes and call lists · cold order cache per replay');
  }
  assert.ok((await runtime.pauseTrial({ action: 'capture', ...selected })).error);
  await runtime.request({ action: 'control', command: 'resume', id });
  assert.equal(await pending, 'REJECTED');
  await runtime.request({ action: 'stop', id });
  const final = await stats(2, 1);
  assert.deepEqual(final.calls, [...first.calls, 'orders.available(ORD-1024)']);
  const later = await compare(['ORD-1024', 79]);
  assert.equal(later.error, undefined, later.error);
  assert.equal(later.current.stopped, true);
  assert.equal(condition(later.base), 'false');
  console.log('Original HTTP 80 APPROVED · next entry 81 REJECTED · 2 transactions, 1 fake payment · old snapshot reusable after detach');

  await runtime.pauseTrial({ action: 'drop', snapshotId });
  assert.ok((await compare(['ORD-1024', 81])).error);
  console.log('PASS isolated Spring Boot fixture, transaction proxy, HTTP, JDI and pause trials');
} finally {
  await close();
}
