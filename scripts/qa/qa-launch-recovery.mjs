// Fail the first workspace render without touching user data, IPC or a real model.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/launch-recovery-'));
const profile = path.join(output, 'profile');
let app;
try {
  await mkdir(profile);
  const desktop = await launchTestDesktop(output, profile, 960, 680, { extraArgs: ['--weave-qa-hidden'] });
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.spatial-shell').waitFor();
  await page.addInitScript(() => {
    const original = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (name === 'class' && value === 'spatial-shell') throw new Error('模拟恢复对话时渲染失败');
      return original.call(this, name, value);
    };
    window.restoreRenderer = () => { Element.prototype.setAttribute = original; };
  });
  await page.reload();
  const retry = page.getByRole('button', { name: '重试渲染' });
  await retry.waitFor();
  await page.getByText('模拟恢复对话时渲染失败').waitFor();
  assert.equal(await page.locator('#launch-screen').count(), 0);
  assert.equal(await page.locator('#root').evaluate(el => el.inert), false);
  await page.evaluate(() => {
    window.opens = [];
    window.piApi.onOpenMain(event => window.opens.push(event.id));
  });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    for (const id of [1, 2]) win.webContents.send('pi:open-main', { id });
  });
  await retry.focus();
  await page.keyboard.press('Enter');
  await retry.waitFor();
  assert.deepEqual(await page.evaluate(() => window.opens), []);
  if (process.env.WEAVE_QA_SCREEN) {
    console.log(output);
    await page.screenshot({ path: path.join(output, 'retry.png'), scale: 'css' });
  }
  await page.evaluate(() => window.restoreRenderer());
  await retry.click();
  await page.locator('.spatial-shell').waitFor();
  await page.waitForFunction(() => window.opens.length >= 2);
  assert.deepEqual(await page.evaluate(() => window.opens), [1, 2]);
  assert.equal(await page.locator('.app-error-boundary').count(), 0);
  console.log('PASS · 恢复失败可操作、键盘重试、成功后按顺序交付导航');
} finally {
  try { await app?.close(); }
  finally { await rm(process.env.WEAVE_QA_SCREEN ? profile : output, { recursive: true, force: true }); }
}
