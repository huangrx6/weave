// macOS, after pnpm run build. Real zsh sessions in the workbench WebContentsView.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { hideToolPanel, openToolPanel } from './fixtures/tool-panel.mjs';

await mkdir('.qa', { recursive: true });
const root = await mkdtemp(path.resolve('.qa/tool-terminal-restore-'));
const profile = path.join(root, 'profile');
const cwd = path.join(root, 'workspace');
let app, main, panel;
try {
  await mkdir(profile);
  await mkdir(cwd);
  await writeFile(path.join(profile, '.zshrc'), 'unset HISTFILE\nPROMPT="qa> "\n');
  Object.assign(process.env, { SHELL: '/bin/zsh', ZDOTDIR: profile, QA_CWD: cwd });
  ({ app, page: main } = await launchTestDesktop(cwd, profile, 1440, 900, { extraArgs: ['--weave-qa-hidden'] }));
  // The native tool view requires a visible host. Keep this isolated test
  // window transparent and out of the user's input path.
  const host = await app.browserWindow(main);
  await host.evaluate(win => { win.setOpacity(0); win.setIgnoreMouseEvents(true); win.showInactive(); });
  await host.dispose();
  await main.evaluate(cwd => window.piApi.floatingWorkspaceSetSettings({
    quitPolicy: 'clear', terminalCwdPolicy: 'always-default', defaultTerminalCwd: cwd,
  }), cwd);
  panel = await openToolPanel(app, main);
  const errors = [];
  for (const page of [main, panel]) {
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
  }
  const webgl = await panel.evaluate(() => {
    window.output = '';
    window.piApi.onTerminalEvent(event => { if (event.type === 'data') window.output += event.data; });
    window.gridWidth = id => {
      const rows = document.querySelectorAll('.tool-group:not([hidden]) .tool-content:not([hidden]) .xterm-rows > div');
      const match = Array.from(rows).find(row => row.textContent.trim() === 'grid-' + id);
      if (!match) return null;
      const range = document.createRange();
      range.selectNodeContents(match);
      return range.getBoundingClientRect().width / match.textContent.length;
    };
    document.addEventListener('focusin', event => {
      if (!event.target.matches('.xterm-helper-textarea')) return;
      window.focusAt = performance.timeOrigin + performance.now();
      window.focusWidth = window.gridWidth(window.checkId);
    });
    return !!document.createElement('canvas').getContext('webgl2');
  });
  const tabs = main.locator('.rw-tab-hit');
  const active = panel.locator('.tool-group:not([hidden]) .tool-content:not([hidden]) .xterm');
  const canvas = active.locator('.xterm-screen canvas').first();
  const expand = main.getByRole('button', { name: '展开右侧面板', exact: true });
  const focused = () => panel.waitForFunction(() =>
    document.activeElement?.matches('.tool-group:not([hidden]) .tool-content:not([hidden]) .xterm-helper-textarea'));
  async function command(line, result) {
    await focused();
    await panel.evaluate(() => { window.output = ''; });
    await panel.keyboard.type(line);
    await panel.keyboard.press('Enter');
    await panel.waitForFunction(text => window.output.includes(text), result);
  }
  async function create(id) {
    await main.locator('.rw-tab-add').click();
    await panel.evaluate(() => { window.output = ''; });
    await main.locator('.rw-start').getByText('新终端', { exact: true }).click();
    await panel.waitForFunction(() => window.output.includes('qa>'));
    await command('[[ "$PWD" -ef "$QA_CWD" && -z "$whichShell" ]] && whichShell=' + id + ' && echo "grid-$whichShell"', 'grid-' + id);
  }
  async function charWidth(id) {
    return (await panel.waitForFunction(id => window.gridWidth(id), id)).jsonValue();
  }
  const report = [];
  async function restore(button, action, id, baseline, retainedGpu = false) {
    // Click and focus happen in separate renderers. Compare their absolute times.
    await panel.evaluate(id => { window.focusAt = 0; window.checkId = id; }, id);
    await button.evaluate(el => el.addEventListener('click', () => {
      window.switchAt = performance.timeOrigin + performance.now();
    }, { capture: true, once: true }));
    await button.click();
    await panel.waitForFunction(() => window.focusAt > 0);
    await focused();
    const { focusAt, focusWidth } = await panel.evaluate(() => ({ focusAt: window.focusAt, focusWidth: window.focusWidth }));
    const elapsed = focusAt - await main.evaluate(() => window.switchAt);
    // Measure existing rows before input. Typing can mask an incorrect initial layout.
    await panel.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (retainedGpu) {
      await canvas.waitFor({ state: 'attached' });
      report.push({ action, focusMs: Math.round(elapsed), pxPerChar: 'WebGL' });
    } else {
      const width = await charWidth(id);
      report.push({ action, focusMs: Math.round(elapsed), atFocus: focusWidth?.toFixed(2), pxPerChar: width.toFixed(2) });
      assert.ok(Math.abs(width - baseline) < 0.5, action + ' character width ' + width + ' vs ' + baseline);
    }
    await command('echo "resumed-$whichShell"', 'resumed-' + id);
  }
  await create('one');
  const firstWidth = await charWidth('one');
  await command("printf '%05000d\\n' 1; echo grid-$whichShell", 'grid-one');
  if (webgl) await canvas.waitFor({ state: 'attached' });
  // Hiding the whole panel preserves the selected renderer. Selecting a
  // different terminal should release its WebGL resources instead.
  await hideToolPanel(main);
  await restore(expand, 'Reopen after large output', 'one', firstWidth, webgl);
  await create('two');
  const secondWidth = await charWidth('two');
  await panel.locator('.tool-content[hidden] .xterm-screen canvas').first().waitFor({ state: 'detached' });
  assert.equal(await tabs.count(), 3);
  await restore(tabs.nth(1), 'After large output', 'one', firstWidth);
  await restore(tabs.nth(2), 'Switch to second', 'two', secondWidth);
  await restore(tabs.nth(1), 'Back to first', 'one', firstWidth);
  await tabs.first().click();
  await panel.locator('.tool-stage-header[data-mode=browser]').waitFor();
  await restore(tabs.nth(1), 'From browser', 'one', firstWidth);
  await hideToolPanel(main);
  await restore(expand, 'Reopen on DOM', 'one', firstWidth);
  assert.deepEqual(errors, []);
  console.table(report);
  console.log('PASS tool window terminal focus, independent shells, text widths and panel restore. WebGL available', webgl);
} catch (error) {
  console.error(await main?.evaluate(async () => ({
    visible: await window.piApi.toolWindowVisible(),
    tabs: [...document.querySelectorAll('.rw-tab-hit')].map(node => [node.textContent, node.ariaSelected]),
  })).catch(() => null));
  console.error(await panel?.evaluate(() => ({
    hidden: document.hidden, focus: document.activeElement?.className,
    terminalCount: document.querySelectorAll('.xterm').length, outputLength: window.output?.length,
  })).catch(() => null));
  throw error;
} finally {
  try {
    if (main && !main.isClosed()) await main.evaluate(() => window.piApi.terminalSessionsKillAll());
  } finally {
    try { await app?.close(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}
