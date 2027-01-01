import { composerValue } from './fixtures/composer-editor.mjs';
/**
 * Verify a rejected production settings chunk stays inside its local boundary.
 * Run after `pnpm run build`: node scripts/qa/qa-settings-load-failure.mjs
 * Uses a disposable profile/workspace; never changes or removes build assets.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { enterNewRoom } from './fixtures/room-launch.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const assetDirectory = path.join(root, 'dist/renderer', 'assets');
const assets = await readdir(assetDirectory);
const usageChunks = assets.filter((name) => /^UsageSettings-[\w-]+\.js$/.test(name));
assert.equal(usageChunks.length, 1, 'build must contain one deferred UsageSettings JS chunk');
const blockedChunk = usageChunks[0];
const blockedUrl = pathToFileURL(path.join(assetDirectory, blockedChunk)).href;
const output = path.join(root, '.qa', 'settings-load-failure');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'FailureQA');

let app;
let page;
const pageErrors = [];
const results = { passed: false, blockedChunk, blockedRequests: [], checks: [] };
const draft = '保留这份未发送草稿：设置加载失败后仍能继续输入。';

async function assertDraft(composer, label) {
  assert.equal(await composerValue(composer), draft, label);
  const submitted = await page.evaluate(async cwd => {
    const [room] = await window.piApi.teamThreadsList(cwd, { includeSettled: true });
    const { events } = await window.piApi.teamThreadGet(room.id);
    return events.some(event => ['user_message', 'agent_turn', 'plan_proposal'].includes(event.kind));
  }, workspace);
  assert.equal(submitted, false, 'QA never sends the draft');
  results.checks.push(label);
}

try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await app.evaluate(({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: 'FailureQA' });
  }, workspace);
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  assert.match(page.url(), /^file:/, 'failure injection targets the production renderer');

  const space = async name => {
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  if (!await page.locator('.spatial-folder-open').count()) await space('项目空间');
  await page.locator('.spatial-folder-open').filter({ hasText: 'FailureQA' }).click();
  const chat = await enterNewRoom(page, '设置异常验证');
  await chat.fill(draft);
  // The project is inert while a different space is active.
  const composer = page.locator('[role="textbox"][aria-label="继续对话"]');

  // Electron WebRequest also sees file: resources. Block exactly one JS asset in
  // this disposable renderer's session; other resources and the built file stay intact.
  await app.evaluate(({ BrowserWindow }, target) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('index.html'));
    if (!window) throw new Error('QA renderer window not found');
    const gate = globalThis.__settingsLoadFailureQa = { blockedRequests: [], pending: [] };
    window.webContents.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, callback) => {
      if (details.url !== target) return callback({ cancel: false });
      gate.blockedRequests.push(details.url);
      if (gate.pending) gate.pending.push(callback);
      else callback({ cancel: true });
    });
  }, blockedUrl);

  await space('系统设置');
  const navigation = page.locator('.settings-navigation');
  await navigation.getByRole('button', { name: '使用量', exact: true }).click();
  const loading = page.locator('.settings-overlay .page-mask[data-loading=true]');
  await loading.getByRole('status').filter({ hasText: '正在打开设置' }).waitFor();
  await app.evaluate(() => {
    const gate = globalThis.__settingsLoadFailureQa;
    for (const callback of gate.pending) callback({ cancel: true });
    gate.pending = null;
  });
  const failure = page.locator('.settings-content .deferred-settings-state[role="alert"]');
  await failure.getByRole('heading', { name: '这个设置页暂时无法打开', exact: true }).waitFor();
  await loading.waitFor({ state: 'detached' });
  assert.equal(await navigation.isVisible(), true, 'settings navigation survives a chunk failure');
  assert.equal(await composer.count(), 1, 'conversation composer remains mounted behind settings');
  await page.waitForFunction(() => document.activeElement === document.querySelector('.deferred-settings-state h2'));
  await assertDraft(composer, 'draft survives the first chunk failure');
  await page.screenshot({ path: path.join(output, '01-load-failure.png'), animations: 'disabled' });

  results.blockedRequests = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('index.html'));
    window.webContents.session.webRequest.onBeforeRequest(null);
    return globalThis.__settingsLoadFailureQa.blockedRequests;
  });
  // Vite may request both a module preload and the import for the same URL.
  assert.ok(results.blockedRequests.length > 0, 'the intended deferred chunk was requested');
  assert.deepEqual([...new Set(results.blockedRequests)], [blockedUrl], 'only the intended deferred chunk was blocked');

  await failure.getByRole('button', { name: '打开通用设置', exact: true }).click();
  await page.locator('.settings-content').getByRole('heading', { name: '通用', exact: true }).waitFor();
  assert.equal(await failure.count(), 0, 'changing pages resets only the failed page boundary');
  await page.keyboard.press('Escape');
  await chat.waitFor();
  await assertDraft(composer, 'draft survives opening general settings and returning');

  // Removing the network failure does not clear React.lazy's cached rejection.
  // Re-entering the failed page must remain recoverable, not blank the app.
  await space('系统设置');
  await navigation.getByRole('button', { name: '使用量', exact: true }).click();
  await failure.waitFor();
  await page.keyboard.press('Escape');
  await chat.waitFor();
  await assertDraft(composer, 'Escape on the failed page restores the draft');

  await space('系统设置');
  await navigation.getByRole('button', { name: '快捷键', exact: true }).click();
  await page.locator('.settings-content').getByRole('heading', { name: '快捷键', exact: true }).waitFor();
  await page.getByRole('list', { name: '通用与导航' }).getByRole('button', { name: /^打开设置：/ }).waitFor();
  assert.equal(await failure.count(), 0, 'another deferred page can load after the first page fails');
  assert.equal(await page.locator('.shortcut-row').count() > 0, true, 'the other page rendered its real controls');
  await page.screenshot({ path: path.join(output, '02-other-lazy-page.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await chat.waitFor();
  await assertDraft(composer, 'draft survives navigating to another deferred page');

  // Chromium/React may report the intentionally rejected import as a page error.
  // Any unrelated renderer error still fails this QA.
  assert.deepEqual(pageErrors.filter((message) => !message.includes(blockedChunk)), [], 'no unrelated renderer errors');
  results.passed = true;
  console.log(`Settings load failure QA passed; output: ${output}`);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ ...results, pageErrors }, null, 2));
  try {
    if (app) await app.close();
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
