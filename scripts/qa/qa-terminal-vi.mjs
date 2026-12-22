// Run after pnpm run build on macOS. Exercises real keyboard -> xterm -> PTY -> vi.
import { openToolPanel } from './fixtures/tool-panel.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = process.env.PI_STUDIO_PACKAGED_APP;
const output = path.join(root, '.qa');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'pi-terminal-vi-'));
const sample = path.join(profile, 'sample.txt');
const env = {
  ...process.env,
  PI_STUDIO_USER_DATA: profile,
  PI_STUDIO_DB: path.join(profile, 'studio.sqlite'),
  PI_WORKSPACE: profile,
  ZDOTDIR: profile,
  SHELL: '/bin/zsh',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;
let app;
let mainPage;
try {
  for (const name of ['.zshenv', '.zshrc', '.zprofile', '.zlogin']) {
    await writeFile(path.join(profile, name), '');
  }
  await writeFile(sample, 'alpha\nbravo\ncharlie\n');
  app = await _electron.launch({ executablePath, args: executablePath ? [] : [root], cwd: profile, env });
  mainPage = await app.firstWindow();
  let page = mainPage;
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(cwd => window.piApi.floatingWorkspaceSetSettings({
    quitPolicy: 'clear', terminalCwdPolicy: 'always-default', defaultTerminalCwd: cwd,
  }), profile);
  page = await openToolPanel(app, mainPage);
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  const browserTab = mainPage.locator('.rw-tab-hit').filter({ hasText: '浏览器' });
  await browserTab.waitFor();
  await mainPage.locator('.rw-tab-add').click();
  await mainPage.locator('.rw-start').getByText('新终端',{exact:true}).click();
  await page.locator('.terminal-live-state').filter({ hasText: '运行中' }).waitFor();
  await page.locator('.terminal-host').click();
  await page.evaluate(() => {
    window.viOutput = '';
    window.piApi.onTerminalEvent(event => {
      if (event.type === 'data') window.viOutput = (window.viOutput + event.data).slice(-16000);
    });
  });
  await page.keyboard.type('/usr/bin/vi -Nu NONE -i NONE -n sample.txt');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.viOutput.includes('charlie'));
  // Vim sends DECRQM after its initial screen. Exiting too soon misses the
  // production-bundle parser crash and only verifies that input reaches the PTY.
  await page.waitForFunction(() => window.viOutput.includes('\u001b[?12$p'));
  await browserTab.click();
  await mainPage.locator('.rw-tab-hit[aria-selected="true"]').filter({ hasText: '浏览器' }).waitFor();
  const terminalTab = mainPage.locator('.rw-tab-hit').filter({ hasNotText: '浏览器' });
  await terminalTab.click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  // Selecting an already-active tab used to leave all input on the tab header.
  await terminalTab.click();
  assert.ok(await page.locator('.xterm-helper-textarea').evaluate(input => document.activeElement === input));
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowRight', 'ArrowLeft',
    'r', 'X', 'u', 'Control+r', 'i', 'Q', 'Escape']) {
    await page.keyboard.press(key);
  }
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.viOutput.includes('written'));
  assert.equal(await readFile(sample, 'utf8'), 'alpha\nbQXavo\ncharlie\n');
  assert.deepEqual(errors, [], 'The built terminal must parse Vim mode queries without freezing');
  console.log('Passed vi arrows, undo/redo, insert, Escape and save after tab reactivation.');
} finally {
  try {
    await Promise.race([
      mainPage?.evaluate(() => window.piApi?.floatingWorkspaceSetSettings?.({ quitPolicy: 'clear' })),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
  } catch { /* ignore */ }
  if (app) {
    const child = app.process();
    const timer = setTimeout(() => {
      try { child?.kill('SIGKILL'); } catch { /* ignore */ }
    }, 10000);
    timer.unref();
    try {
      await app.close();
    } catch {
      try { child?.kill('SIGKILL'); } catch { /* ignore */ }
    } finally {
      clearTimeout(timer);
    }
  }
  await rm(profile, { recursive: true, force: true });
}
