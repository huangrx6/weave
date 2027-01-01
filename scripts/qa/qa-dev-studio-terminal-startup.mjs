// Run after pnpm run build on macOS. Keep timings diagnostic, independent of host load.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

await mkdir('.qa', { recursive: true });
const root = await mkdtemp(path.resolve('.qa/terminal-startup-'));
const profile = path.join(root, 'profile');
const cwd = path.join(root, 'project');
const gpu = process.argv[2] ?? 'auto';
let app;
try {
  await mkdir(profile);
  await mkdir(cwd);
  await writeFile(path.join(profile, '.zshrc'), 'unset HISTFILE\nPROMPT="ready> "\n');
  Object.assign(process.env, { SHELL: '/bin/zsh', ZDOTDIR: profile });
  const desktop = await launchProjectDesktop(cwd, profile, 1350, 880, { extraArgs: ['--weave-qa-hidden'] });
  app = desktop.app;
  const { page } = desktop;
  page.setDefaultTimeout(30000);
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(({ cwd, gpu }) => {
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'project', cwd, tab: 'code' }));
    localStorage.setItem('pi-studio:preferences', JSON.stringify({ terminalGpuAcceleration: gpu }));
  }, { cwd, gpu });
  await page.reload();
  const dock = page.locator('.ds-console');
  const add = dock.getByRole('button', { name: '新建终端', exact: true });
  await page.evaluate(() => {
    window.samples = [];
    window.piApi.onTerminalEvent(event => {
      if (event.type !== 'data') return;
      if (event.data.includes('result=42')) window.commandDone = true;
      if (!event.data.includes('ready>')) return;
      const sample = window.samples.at(-1);
      if (sample) sample.prompt ??= Math.round(performance.now() - sample.start);
      else window.firstReady = true;
    });
    document.addEventListener('click', event => {
      if (!event.target.closest('.ds-add-terminal')) return;
      const start = performance.now();
      const sample = { start, gap: 0, labels: [] };
      window.samples.push(sample);
      const elapsed = () => Math.round(performance.now() - start);
      const dock = document.querySelector('.ds-console');
      const observer = new MutationObserver(() => {
        const label = dock.querySelector('[role=tab][aria-selected=true]')?.ariaLabel;
        if (label && label !== sample.labels.at(-1)) sample.labels.push(label);
        sample.tab ??= elapsed();
        if (dock.querySelector('.ds-terminal:not([hidden]) .xterm')) sample.xterm ??= elapsed();
      });
      observer.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] });
      document.addEventListener('focusin', function onFocus(e) {
        if (!e.target.matches('.xterm-helper-textarea')) return;
        sample.focus = elapsed();
        document.removeEventListener('focusin', onFocus);
      });
      let last = 0;
      function next() {
        const now = elapsed();
        sample.frame ??= now;
        sample.webgl ||= !!dock.querySelector('.ds-terminal:not([hidden]) .xterm-screen canvas');
        sample.gap = Math.max(sample.gap, now - last);
        last = now;
        if (now < 350 || !sample.prompt) return requestAnimationFrame(next);
        observer.disconnect();
        sample.done = true;
      }
      requestAnimationFrame(next);
    }, true);
  });
  await page.locator('.dev-studio .ds-statusbar').getByRole('button', { name: '终端', exact: true }).click();
  await page.waitForFunction(() => window.firstReady);
  await dock.getByRole('tab', { name: 'zsh', exact: true }).waitFor();
  for (let i = 2; i <= 9; ++i) {
    await add.click();
    await page.waitForFunction(n => window.samples[n - 2]?.done, i);
    await dock.getByRole('tab', { name: 'zsh (' + i + ')', exact: true }).waitFor();
  }
  const samples = await page.evaluate(() => window.samples.map(({ start, done, labels, ...timing }) =>
    ({ labels: labels.join(' → '), ...timing })));
  console.table(samples);
  assert.ok(samples.every(row => row.focus != null && row.prompt != null));
  assert.ok(samples.every((row, i) => row.labels === 'zsh (' + (i + 2) + ')'), 'tab names stay stable');
  if (gpu !== 'on') assert.ok(samples.every(row => !row.webgl), 'a simple prompt stays on DOM');
  assert.equal(await dock.getByRole('tab').count(), 9);
  const active = dock.locator('.ds-terminal:not([hidden]) .xterm');
  // Measure rendered text, since the focused cursor row may be the only
  // correctly spaced row after WebGL has been released in a hidden tab.
  await page.evaluate(() => {
    window.gridWidth = text => {
      const rows = document.querySelectorAll('.ds-terminal:not([hidden]) .xterm-rows > div');
      const row = [...rows].find(line => line.textContent.trim() === text);
      if (!row) return null;
      const range = document.createRange();
      range.selectNodeContents(row);
      return range.getBoundingClientRect().width / row.textContent.length;
    };
  });
  const measureRow = text => page.evaluate(text => window.gridWidth(text), text);
  const baseline = gpu === 'on' ? null : await measureRow('ready>');
  const canvas = dock.locator('.ds-terminal:not([hidden]) .xterm-screen canvas');
  const webgl = gpu !== 'off' && await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  async function busy() {
    await page.evaluate(() => { window.commandDone = false; });
    await page.keyboard.type("printf '%05000d\\n' 1; echo result=$((6*7))");
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.commandDone);
    if (webgl) await canvas.first().waitFor({ state: 'attached' });
  }
  await busy();
  await add.click();
  await page.waitForFunction(() => window.samples[8]?.done);
  await dock.locator('.ds-terminal[hidden] .xterm-screen canvas').first().waitFor({ state: 'detached' });
  await dock.getByRole('button', { name: '关闭终端', exact: true }).click();
  await page.locator('dialog[open]').getByRole('button', { name: '结束会话', exact: true }).click();
  await dock.getByRole('tab', { name: 'zsh (10)', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await dock.getByRole('tab', { name: 'zsh (9)', exact: true }).getAttribute('aria-selected'), 'true');
  await page.waitForFunction(() => document.activeElement?.matches('.ds-terminal:not([hidden]) .xterm-helper-textarea'));
  if (gpu !== 'on') {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const restored = await measureRow('result=42');
    console.log('CSS pixels per character before output and after closing the next tab', { baseline, restored });
    assert.ok(baseline && restored && Math.abs(restored - baseline) < 0.5, 'unchanged text grid after closing a tab');
  }

  const footer = page.locator('.dev-studio .ds-statusbar');
  const toggle = footer.getByRole('button', { name: '终端', exact: true });
  const logs = footer.getByRole('button', { name: '运行日志', exact: true });
  const previous = dock.getByRole('tab', { name: 'zsh (8)', exact: true });
  const current = dock.getByRole('tab', { name: 'zsh (9)', exact: true });
  const timings = [];
  async function restore(action, control, retained) {
    // Measure from the actual click, excluding Playwright's actionability checks.
    await control.evaluate(button => button.addEventListener('click', () => {
      const start = performance.now();
      const sample = window.restore = {};
      document.addEventListener('focusin', function onFocus(event) {
        if (!event.target.matches('.xterm-helper-textarea')) return;
        sample.focus = Math.round(performance.now() - start);
        document.removeEventListener('focusin', onFocus);
      });
      requestAnimationFrame(() => {
        sample.frame = Math.round(performance.now() - start);
        sample.firstWidth = window.gridWidth('result=42');
        requestAnimationFrame(() => { sample.done = true; });
      });
    }, { once: true, capture: true }));
    await control.click();
    await page.waitForFunction(() => window.restore?.done && window.restore.focus != null);
    const { frame, focus, firstWidth } = await page.evaluate(() => window.restore);
    const width = retained ? 'WebGL' : await measureRow('result=42');
    timings.push({ action, frame, focus, firstWidth, width });
    if (retained) {
      assert.ok(await canvas.first().evaluate((node, old) => node === old, retained), action + ' keeps the same canvas');
    } else if (gpu !== 'on') {
      assert.ok(width && Math.abs(width - baseline) < 0.5, action + ' preserves output width');
      if (firstWidth !== null) assert.ok(Math.abs(firstWidth - baseline) < 0.5, action + ' first frame spacing');
    }
  }
  for (const [name, away, back] of [['switch', previous, current], ['expand', toggle, toggle], ['logs', logs, toggle]]) {
    await busy();
    const retained = webgl && away !== previous ? await canvas.first().elementHandle() : null;
    for (let i = 0; i < 3; i++) {
      await away.click();
      if (away === previous) await page.waitForFunction(() => document.activeElement?.matches('.ds-terminal:not([hidden]) .xterm-helper-textarea'));
      else await active.waitFor({ state: 'hidden' });
      await restore(name, back, retained);
    }
    await retained?.dispose();
  }
  console.table(timings);
  if (gpu !== 'on') {
    await previous.click();
    await page.waitForFunction(() => document.activeElement?.matches('.ds-terminal:not([hidden]) .xterm-helper-textarea'));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('pi-studio:preference-patch',
      { detail: { key: 'terminalFontSize', value: 16 } })));
    // Zoom changes the grid. Wait for the actual reflowed line rather than
    // assuming that xterm has drained the resize queue after two frames.
    const zoomedWidth = async text => (await page.waitForFunction(text => {
      const rows = document.querySelector('.ds-terminal:not([hidden]) .xterm-rows');
      return rows && getComputedStyle(rows).fontSize === '16px' && window.gridWidth(text);
    }, text, { timeout: 3000 })).jsonValue();
    const zoomed = await zoomedWidth('ready>');
    const hiddenRows = dock.locator('.ds-terminal[hidden] .xterm-rows');
    assert.ok(await hiddenRows.evaluateAll(rows => rows.length === 8 && rows.every(row => getComputedStyle(row).fontSize !== '16px')),
      'inactive tabs defer font changes until selected');
    await current.click();
    await page.waitForFunction(() => document.activeElement?.matches('.ds-terminal:not([hidden]) .xterm-helper-textarea'));
    const width = await zoomedWidth('result=42');
    console.log('Zoomed foreground and restored text', { zoomed, width });
    assert.ok(zoomed > baseline && width && Math.abs(width - zoomed) < 0.5, 'same font metrics after background zoom');
  }
  console.log('PASS stable tab names, prompt, command output and renderer lifecycle, GPU mode ' + gpu);
} finally {
  try {
    if (app) await app.firstWindow().then(page => page.evaluate(() => window.piApi.terminalSessionsKillAll()));
  } finally {
    try { await app?.close(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}
