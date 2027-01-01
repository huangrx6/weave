// Run after building the renderer on macOS. Only the disposable Spring fixture
// and an isolated Electron profile participate in this check.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSpringFixture } from './fixtures/dev-studio-spring/fixture.mjs';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/dev-studio-spring-desktop');
const fixture = await startSpringFixture();
const { cwd, file, line, port } = fixture;
const profile = path.join(path.dirname(cwd), 'desktop-profile');
const config = { id: 'spring', name: 'Spring Boot', kind: 'java-attach', port };
const errors = [];
let app, page, id, pending;
const request = input => page.evaluate(data => window.piApi.devStudio(data), { cwd, ...input });
const run = async () => (await request({ action: 'state' })).runs.find(row => row.id === id);
async function capture(name) {
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
}
async function waitBound() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const row = await run();
    if (row.verified?.some(p => p.path === file && p.line === line)) return;
    if (['done', 'failed', 'stopped'].includes(row.state)) assert.fail(row.error || row.state);
    await delay(80);
  }
  assert.fail('Spring breakpoint did not bind');
}

try {
  await mkdir(output, { recursive: true });
  await mkdir(profile);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  const initial = await fixture.stats();
  assert.equal(initial.proxy, true);
  assert.deepEqual(initial.calls, []);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 920));
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(root => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'project', cwd: root, tab: 'code' })), cwd);
  await page.reload();
  const studio = page.locator('.dev-studio');
  const inspector = studio.locator('.ds-inspector');
  const trial = studio.locator('.ds-pause-trial');
  const outputPane = studio.locator('.ds-console');
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const toolbar = studio.locator('.ds-toolbar button');
  await studio.waitFor();
  if (await page.locator('.studio-sidebar:not([data-closed=true])').isVisible()) {
    await page.locator('.studio-sidebar-toggle').click();
    await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  }

  await request({ action: 'save', config });
  const started = await request({ action: 'start', config, debug: true, points: [{ path: file, line }] });
  id = started.runs.find(row => row.configId === config.id).id;
  await waitBound();
  pending = fixture.refund(80);
  pending.catch(() => {});
  const enter = button('用这组值试算', inspector);
  await enter.waitFor({ timeout: 30000 });
  await studio.locator('.dev-source .monaco-editor').waitFor();
  await button('继续调试', studio).waitFor();
  const paused = await run();
  const frame = paused.stack[paused.frameIndex || 0];
  assert.equal(paused.state, 'paused');
  assert.deepEqual([frame.path, frame.line], [file, line]);
  assert.deepEqual(paused.capture.params.map(p => p.value), ['ORD-1024', 80]);
  assert.equal(paused.capture.locals.find(p => p.name === 'available')?.value, 80);
  const buttons = await toolbar.count();
  await capture('paused');
  await button('记录下次调用的入口参数', inspector).click();
  await inspector.getByText('已申请记录 · 继续后重新触发').waitFor();

  await enter.click();
  const amount = trial.locator('[aria-label="amount"]');
  assert.equal(await amount.inputValue(), '80');
  assert.match(await trial.locator('[aria-label="orderId"]').inputValue(), /^"?ORD-1024"?$/);
  await amount.fill('81');
  for (const hasText of [/A\s*原参/, /B\s*改参/, '调用前停止', 'REJECTED']) {
    await outputPane.filter({ hasText }).waitFor({ timeout: 30000 });
  }
  assert.equal(await toolbar.count(), buttons);
  const status = await studio.locator('.ds-statusbar').boundingBox();
  const side = await inspector.locator('footer').boundingBox();
  assert.equal(status.height, 34);
  assert.equal(status.height, side.height);
  assert.equal(status.y, side.y);
  await capture('compare');
  // No stale result or editor branch hints while dependency inputs are invalid.
  const order = trial.locator('[aria-label="orderId"]');
  await order.fill('ORD-1025');
  await trial.getByRole('alert').filter({ hasText: /缺少新的 available/ }).waitFor();
  assert.equal(await outputPane.locator('.ds-trace').count(), 0);
  assert.equal(await studio.locator('.studio-trial-selected').count(), 0);
  await order.fill('ORD-1024');
  await outputPane.filter({ hasText: 'REJECTED' }).waitFor();

  const manifest = path.join(cwd, 'src/test/resources/weave-replay.json');
  await rename(manifest, manifest + '.disabled');
  try {
    await button('准备隔离回放').click();
    for (const hasText of ['自动生成', 'Orders', 'PaymentGateway']) {
      await trial.filter({ hasText }).waitFor({ timeout: 30000 });
    }
    await button('取消', trial).click();
    await button('准备隔离回放', trial).waitFor();
  } finally {
    await rename(manifest + '.disabled', manifest);
  }
  await button('准备隔离回放').click();
  const confirm = button('确认回放两次');
  await confirm.waitFor();
  await capture('confirm');
  await confirm.click();
  for (const hasText of ['APPROVED', 'REJECTED']) {
    await studio.locator('.ds-replay-result').filter({ hasText }).first().waitFor({ timeout: 60000 });
  }
  const after = await run();
  assert.equal(after.state, 'paused');
  assert.equal(after.pauseId, paused.pauseId);
  assert.deepEqual(after.capture.params.map(p => p.value), ['ORD-1024', 80]);
  assert.equal(await toolbar.count(), buttons);
  await capture('replay');

  await page.keyboard.press('F5');
  await page.waitForFunction(async ({ cwd, id }) => {
    const state = await window.piApi.devStudio({ cwd, action: 'state' });
    return state.runs.find(row => row.id === id)?.state === 'running';
  }, { cwd, id });
  assert.equal(await pending, 'APPROVED');
  await trial.filter({ hasText: '已脱离原暂停点' }).waitFor();
  await button('返回调整参数').click();
  assert.equal(await amount.inputValue(), '81');
  await amount.fill('79');
  await trial.locator('.ds-outcome').nth(1).filter({ hasText: '调用前停止' }).waitFor();
  await button('返回调试').click();
  await button('返回 #' + paused.pauseId + ' 试算 · refund').click();
  assert.equal(await amount.inputValue(), '79');

  const stats = await fixture.stats();
  assert.deepEqual([stats.reads, stats.commits, stats.payments], [1, 1, 1]);
  assert.deepEqual(stats.calls, ['orders.available(ORD-1024)', 'pay.refund(ORD-1024,80)']);
  pending = fixture.refund(81);
  pending.catch(() => {});
  await inspector.getByText('已记录入口值').click();
  await button('返回 #' + paused.pauseId + ' 试算 · refund').click();
  assert.equal(await amount.inputValue(), '79', 'A later pause must preserve the earlier draft');
  await button('返回调试').click();
  await inspector.locator('details:not([open]) summary').click();
  await button('用入口值替换副本').click();
  assert.equal(await amount.inputValue(), '81');
  await trial.getByText(/#\d+ · 入口值/).waitFor();
  await button('关闭侧栏', inspector).click();
  await inspector.waitFor({ state: 'detached' });
  await page.keyboard.press('F5');
  assert.equal(await pending, 'REJECTED');
  const finished = await fixture.stats();
  assert.deepEqual([finished.reads, finished.commits, finished.payments], [2, 2, 1]);
  assert.deepEqual(errors, []);
  console.log('PASS Electron · Spring Boot', stats.boot, '· JDI → 80 / 81 → isolated A/B → F5 · 1 original payment');
} catch (error) {
  if (page && !page.isClosed()) {
    await capture('failure').catch(() => {});
    console.error((await page.locator('.dev-studio').innerText({ timeout: 1000 }).catch(() => '')).slice(-1400));
  }
  throw error;
} finally {
  try {
    if (id && !page.isClosed()) await request({ action: 'stop', id }).catch(() => {});
    await app?.close();
  } finally {
    await fixture.close();
    await pending?.catch(() => {});
  }
}
