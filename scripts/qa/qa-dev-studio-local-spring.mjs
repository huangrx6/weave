// After building the renderer, pass a trusted, already compiled Xforge server
// directory. All writes and both live Spring calls happen in the staged copy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startLocalSpring } from './fixtures/dev-studio-local-spring.mjs';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

if (!process.argv[2]) throw Error('Usage: node scripts/qa/qa-dev-studio-local-spring.mjs ../xforge/server');
const output = path.resolve('.qa/dev-studio-local-spring');
const fixture = await startLocalSpring(path.resolve(process.argv[2]));
const { cwd, files, port } = fixture;
const profile = path.join(path.dirname(cwd), 'desktop-profile');
const config = { id: 'local-spring', name: 'Spring Boot', kind: 'java-attach', port };
const errors = [];
let app, page, id, pending;
const request = input => page.evaluate(data => window.piApi.devStudio(data), { cwd, ...input });
const run = async () => (await request({ action: 'state' })).runs.find(row => row.id === id);
const noManifest = () => assert.rejects(access(path.join(cwd, 'src/test/resources/weave-replay.json')), { code: 'ENOENT' });

async function until(accept, message) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const row = await run();
    if (accept(row)) return row;
    if (['done', 'failed', 'stopped'].includes(row.state)) assert.fail(row.error || row.state);
    await delay(60);
  }
  assert.fail(message);
}

try {
  await mkdir(output, { recursive: true });
  await mkdir(profile);
  await noManifest();
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 920));
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(30000);
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(root => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'project', cwd: root, tab: 'code' })), cwd);
  await page.reload();
  const studio = page.locator('.dev-studio');
  const inspector = studio.locator('.ds-inspector');
  const trial = studio.locator('.ds-pause-trial');
  const result = studio.locator('.ds-replay-result');
  const toolbar = studio.locator('.ds-toolbar button');
  const button = (name, root = inspector) => root.getByRole('button', { name, exact: true });
  await studio.waitFor();
  if (await page.locator('.studio-sidebar:not([data-closed=true])').isVisible()) {
    await page.locator('.studio-sidebar-toggle').click();
    await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  }
  await request({ action: 'save', config });
  const started = await request({ action: 'start', config, debug: true, points: files });
  id = started.runs.find(row => row.configId === config.id).id;
  await until(r => files.every(f => r.verified?.some(p => p.path === f.path && p.line === f.line)),
    'Both local Spring breakpoints must bind');

  let pauseId, original, buttons;
  async function enter(index, invoke, params) {
    pending = invoke();
    pending.catch(() => {});
    const paused = await until(r => r.state === 'paused' && r.capture && r.pauseId !== pauseId,
      'The next Spring request did not pause');
    const frame = paused.stack[paused.frameIndex || 0];
    assert.deepEqual([frame.path, frame.line], [files[index].path, files[index].line]);
    assert.deepEqual(paused.capture.params.map(p => p.value), params);
    original = params;
    pauseId = paused.pauseId;
    await button('继续调试', studio).waitFor();
    await button('用这组值试算').waitFor();
    await studio.locator('.dev-source .monaco-editor').waitFor();
    buttons = await toolbar.count();
    await button('用这组值试算').click();
  }
  async function capture(name) {
    const current = await run();
    assert.equal(current.state, 'paused');
    assert.equal(current.pauseId, pauseId);
    assert.deepEqual(current.capture.params.map(p => p.value), original);
    assert.equal(await toolbar.count(), buttons);
    assert.equal(await studio.locator('.ds-replay-pairs > div').count(), 2);
    if (name === 'limit' || name === 'classification')
      assert.equal(await studio.locator('.ds-replay-pairs [data-result=done]').count(),name === 'limit' ? 1 : 2);
    await noManifest();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  }
  async function resume(expected) {
    await page.keyboard.press('F5');
    await until(r => r.state === 'running', 'F5 did not resume the original request');
    assert.equal(await pending, expected);
    await button('关闭侧栏').click();
    await inspector.waitFor({ state: 'detached' });
  }
  async function confirm() {
    await trial.filter({ hasText: '自动生成' }).waitFor();
    await button('确认回放两次').click();
  }
  async function results(...values) {
    for (const hasText of values) await result.filter({ hasText }).first().waitFor({ timeout: 60000 });
  }

  await enter(0, () => fixture.classify('png'), ['png']);
  const extension = trial.locator('[aria-label="extension"]');
  assert.equal(await extension.inputValue(), 'png');
  await extension.fill('pdf');
  await button('准备隔离回放').click();
  await confirm();
  await results('image', 'document');
  await capture('classification');
  await resume('image');

  await enter(1, () => fixture.validate(19), [19, '0']);
  const count = trial.locator('[aria-label="currentCount"]');
  assert.equal(await count.inputValue(), '19');
  await count.fill('20');
  await button('准备隔离回放').click();
  await trial.filter({ hasText: 'ConfigService' }).waitFor();
  await button('确认回放两次').waitFor();
  await capture('plan');
  await confirm();
  const mock = trial.locator('[aria-label="模拟返回值"]');
  await mock.waitFor({ timeout: 60000 });
  await capture('missing');
  await mock.fill('20');
  await button('核对并重试').click();
  await confirm();
  await results('正常完成', 'BusinessException');
  await capture('limit');
  await resume('OK');
  await noManifest();
  assert.deepEqual(errors, []);
  console.log('PASS local Spring Boot · no manifest · png / pdf · ConfigService stub · 19 / 20 · both original calls unchanged');
} finally {
  try {
    if (id && !page.isClosed()) await request({ action: 'stop', id }).catch(() => {});
    await app?.close();
  } finally {
    await fixture.close();
    await pending?.catch(() => {});
  }
}
