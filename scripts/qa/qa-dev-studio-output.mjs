// Run after pnpm run build. All launch targets belong to a disposable project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve(process.env.WEAVE_QA_CAPTURE || '.qa/dev-studio-output');
await mkdir(out, { recursive: true });
const sandbox = await mkdtemp(path.join(out, 'desktop-'));
const cwd = path.join(sandbox, 'atlas-commerce');
const profile = path.join(sandbox, 'profile');
const service = (id, name) => ({ id, name, dir: '.', kind: 'node', entry: 'service.cjs', args: [id] });
const orders = service('orders', '订单服务');
const gateway = service('gateway', '支付网关');
const idle = service('reports', '账单导出');
const index = { id: 'catalog', name: '商品索引', dir: '.', kind: 'command', entry: 'node service.cjs catalog', args: [] };
const others = [
  service('inventory', '库存同步'), service('pricing', '价格计算'), service('search', '商品搜索'),
  service('mail', '消息投递'), service('fulfillment', '订单履约'), service('audit', '审计'), service('shipping', '配送状态同步'),
];
const fixture = `
const { existsSync } = require('node:fs');
const target = process.argv[2];
if (target === 'catalog') {
  console.log('[catalog] Building product index');
  if (!existsSync('catalog.json')) {
    console.error('[catalog] Missing input file catalog.json');
    process.exitCode = 1;
  } else console.log('[catalog] Index ready');
} else {
  console.log('[' + target + '] Service ready');
  process.stdin.on('data', data => console.log('[' + target + '] ' + data.toString().trim()));
  setTimeout(() => process.exit(0), 180000).unref();
}
`;
let app, page;
const request = (action, fields = {}) => page.evaluate(input => window.piApi.devStudio(input), { cwd, action, ...fields });
const errors = [];
try {
  await mkdir(profile);
  await mkdir(cwd);
  if (process.platform === 'darwin') {
    await writeFile(path.join(profile, '.zshrc'), 'unset HISTFILE\nPROMPT="orders › "\n');
    Object.assign(process.env, { SHELL: '/bin/zsh', ZDOTDIR: profile });
  }
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  await writeFile(path.join(cwd, 'service.cjs'), fixture);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1700, 940, { extraArgs: ['--weave-qa-hidden'] }));
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 45000 });
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'clear' }));
  await page.evaluate(cwd => {
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'project', cwd, tab: 'code' }));
    localStorage.setItem('dev-studio.split.v1', JSON.stringify({ tree: 230, inspector: 310, output: 320 }));
  }, cwd);
  await page.reload();
  const studio = page.locator('.dev-studio');
  const head = studio.locator('.ds-output-head');
  const tabs = head.getByRole('tablist', { name: '服务输出' });
  const output = studio.locator('.ds-log-view pre');
  const trigger = studio.locator('.ds-launch .pi-select-trigger');
  const button = (name, root = head) => root.getByRole('button', { name, exact: true });
  const tab = config => tabs.getByRole('tab', { name: config.name, exact: true });
  const capture = async name => {
    await page.mouse.move(8, 8);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const launch = async config => {
    await request('save', { config });
    const { runs } = await request('start', { config });
    return runs.find(run => run.configId === config.id).id;
  };
  const expectLog = async (config, text) => {
    await tabs.getByRole('tab', { name: config.name, exact: true, selected: true }).waitFor();
    await trigger.filter({ hasText: config.name }).waitFor();
    await output.filter({ hasText: text }).waitFor();
    assert.equal(await tabs.getByRole('tab', { selected: true }).count(), 1);
  };
  // Selecting a configuration that has never run must not retarget console actions.
  const chooseIdle = async () => {
    await trigger.click();
    await page.getByRole('option').filter({ hasText: idle.name }).click();
    await trigger.filter({ hasText: idle.name }).waitFor();
  };
  await studio.waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  assert.equal((await request('state')).runs.length, 0);
  await request('save', { config: idle });
  const orderId = await launch(orders);
  const gatewayId = await launch(gateway);
  const failedId = await launch(index);
  const footer = studio.locator('.ds-statusbar');
  const logs = button('运行日志', footer);
  const terminal = button('终端', footer);
  await logs.click();
  await tab(orders).click();
  await expectLog(orders, '[orders] Service ready');
  // Run records can be selected but have no close action to reveal on hover.
  const backgroundTab = tabs.locator('.ds-session[data-active=false]').first();
  const appearance = () => backgroundTab.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    const { backgroundColor, color } = getComputedStyle(el);
    return [backgroundColor, color];
  });
  const idleStyle = await appearance();
  await backgroundTab.hover();
  assert.deepEqual(await appearance(), idleStyle);
  assert.equal(await tabs.locator('.tab-close').count(), 0);
  const input = studio.getByLabel('标准输入', { exact: true });
  await input.fill('only-for-orders');
  const lines = Array.from({ length: 120 }, (_, i) => 'order ' + i);
  await request('input', { id: orderId, text: lines.join('\n') + '\n' });
  await output.filter({ hasText: 'order 119' }).waitFor();
  await output.evaluate(el => new Promise(resolve => {
    el.addEventListener('scroll', () => requestAnimationFrame(() => resolve()), { once: true });
    el.scrollTop = 120;
  }));
  await terminal.click();
  await studio.locator('.ds-terminal .xterm:visible').waitFor();
  assert.equal(await tabs.count(), 0);
  await request('input', { id: orderId, text: 'while-hidden\n' });
  await page.waitForFunction(async cwd => (await window.piApi.devStudio({ action: 'state', cwd }))
    .runs.some(run => run.log.includes('while-hidden')), cwd);
  assert.equal(await terminal.getAttribute('aria-expanded'), 'true');
  await logs.click();
  await expectLog(orders, '[orders] while-hidden');
  assert.equal(await input.inputValue(), 'only-for-orders');
  assert.equal(await output.evaluate(el => el.scrollTop), 120);
  await logs.click();
  await studio.locator('.ds-console').waitFor({ state: 'hidden' });
  await logs.click();
  await expectLog(orders, '[orders] while-hidden');
  assert.equal(await output.evaluate(el => el.scrollTop), 120);
  console.log('PASS live log updates, scroll position, service and pending input across terminal and panel switches.');
  await tab(orders).press('ArrowRight');
  await expectLog(gateway, '[gateway] Service ready');
  assert.equal(await input.inputValue(), '');
  await tab(gateway).press('ArrowLeft');
  await expectLog(orders, '[orders] Service ready');
  assert.equal(await input.inputValue(), 'only-for-orders');
  await input.fill('');
  await tab(gateway).click();
  await expectLog(gateway, '[gateway] Service ready');
  assert.doesNotMatch(await output.innerText(), /\[orders\]/);
  await tab(index).click();
  await expectLog(index, '退出码 1');
  assert.match(await output.innerText(), /Missing input file catalog\.json/);
  assert.equal((await output.innerText()).match(/退出码\s*1/g)?.length, 1);
  assert.equal(await studio.locator('.ds-output .ds-notice').count(), 0);
  const icon = await tabs.locator('.ds-run-dot').first().boundingBox();
  const logLeft = await output.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  assert.ok(Math.abs(icon.x - logLeft) <= 2, 'log text starts at the first service indicator');
  await capture('failed-dark');
  const clip = await studio.locator('.ds-console').boundingBox();
  clip.height += (await footer.boundingBox()).height;
  await page.screenshot({ path: path.join(out, 'log-panel.png'), clip, scale: 'css', animations: 'disabled' });

  await chooseIdle();
  await writeFile(path.join(cwd, 'catalog.json'), '[]');
  await button('重试').click();
  await page.locator('.ds-preview strong').filter({ hasText: index.name }).waitFor();
  await button('确认运行', page).click();
  await expectLog(index, '[catalog] Index ready');
  const retry = (await request('state')).runs.find(run => run.configId === index.id && run.id !== failedId);
  assert.ok(retry, 'retry creates a new instance of this configuration');
  await button('全部运行记录').click();
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitemcheckbox', { name: /商品索引.*失败/ }).click();
  await expectLog(index, 'Missing input file');
  await chooseIdle();
  await button('清空输出').click();
  await output.filter({ hasText: 'Missing input file' }).waitFor({ state: 'hidden' });
  const runs = (await request('state')).runs;
  assert.equal(runs.find(run => run.id === failedId).log, '');
  assert.match(runs.find(run => run.id === retry.id).log, /Index ready/);
  assert.match(runs.find(run => run.id === orderId).log, /\[orders\]/);
  await tab(gateway).click();
  await expectLog(gateway, '[gateway] Service ready');
  await chooseIdle();
  await button('停止当前服务').click();
  await tabs.locator('[role=tab][aria-selected=true] .ds-run-dot[data-state=stopped]').waitFor();
  assert.equal((await request('state')).runs.find(run => run.id === gatewayId).state, 'stopped');
  assert.equal((await request('state')).runs.find(run => run.id === orderId).state, 'running');

  for (const config of others) await launch(config);
  await button('全部运行记录').click();
  await menu.getByRole('menuitemcheckbox', { name: /配送状态同步/ }).click();
  await expectLog(others.at(-1), '[shipping] Service ready');
  assert.equal((await request('state')).runs.filter(run => run.state === 'running').length, 8);
  await capture('services-dark');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setSize(win.getMinimumSize()[0], 730);
  });
  await page.waitForFunction(() => innerWidth < 1050);
  await button('全部运行记录').click();
  const all = menu.getByRole('menuitemcheckbox');
  for (const config of [orders, gateway, ...others]) await all.filter({ hasText: config.name }).waitFor();
  await capture('history-narrow');
  await all.filter({ hasText: orders.name }).click();
  await expectLog(orders, '[orders] Service ready');
  await page.waitForFunction(() => {
    const selected = document.querySelector('[aria-label="服务输出"] [aria-selected=true]');
    if (!selected) return false;
    const box = selected.getBoundingClientRect();
    return box.width > 0 && selected.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  });
  assert.ok(await head.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'console header fits at minimum window width');
  await capture('services-narrow');
  assert.deepEqual(errors, []);
  console.log('PASS service tabs, exit status, retry, isolated clear and stop, narrow history menu.');
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1200), errors);
    await page.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' }).catch(() => {});
  }
  throw error;
} finally {
  try {
    if (app) {
      if (!page.isClosed()) await page.evaluate(() => window.piApi.terminalSessionsKillAll());
      const state = await request('state').catch(() => undefined);
      for (const run of state?.runs ?? []) {
        if (['starting', 'running', 'paused'].includes(run.state)) await request('stop', { id: run.id });
      }
    }
  } finally {
    try { await app?.close(); }
    finally { await rm(sandbox, { recursive: true, force: true }); }
  }
}
