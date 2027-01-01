// Run after pnpm run build. Edit and preview a disposable project, never launch its services.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-launch');
await mkdir(out, { recursive: true });
const sandbox = await mkdtemp(path.join(out, 'desktop-'));
const cwd = path.join(sandbox, 'atlas-commerce');
const profile = path.join(sandbox, 'profile');
const frontend = '商城前端';
const backend = '订单服务';
const group = '前后端联调';
const env = ['VITE_API_URL=http://localhost:8080', 'VITE_MODE=local'];

let app;
try {
  await mkdir(profile);
  await mkdir(path.join(cwd, 'apps/web'), { recursive: true });
  await mkdir(path.join(cwd, 'services/orders'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
  await writeFile(path.join(cwd, 'apps/web/package.json'), JSON.stringify({
    name: 'storefront', packageManager: 'pnpm@9.15.0', scripts: { dev: 'vite --host 127.0.0.1', test: 'vitest run' },
  }));
  await writeFile(path.join(cwd, 'services/orders/server.cjs'), '// Configuration fixture.\n');
  const desktop = await launchProjectDesktop(cwd, profile, 1440, 940, { extraArgs: ['--weave-qa-hidden'] });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 45000 });
  await page.evaluate(cwd => {
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'project', cwd, tab: 'code' }));
  }, cwd);
  await page.reload();
  const toolbar = page.locator('.dev-studio .ds-toolbar');
  const dialog = page.locator('dialog[open] .ds-dialog');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const field = name => dialog.getByLabel(name, { exact: true });
  const state = () => page.evaluate(cwd => window.piApi.devStudio({ cwd, action: 'state' }), cwd);
  const open = async () => {
    await toolbar.getByRole('button', { name: '更多开发操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '启动配置', exact: true }).click();
    await dialog.waitFor();
  };
  const choose = async (label, value) => {
    await dialog.getByRole('button', { name: new RegExp('^' + label + '，') }).click();
    await page.getByRole('option').filter({ has: page.getByText(value, { exact: true }) }).click();
  };
  const save = async name => {
    await button('保存配置').click();
    await dialog.waitFor({ state: 'hidden' });
    await toolbar.locator('.ds-launch .pi-select-trigger').filter({ hasText: name }).waitFor();
    const { configs, runs } = await state();
    assert.equal(runs.length, 0);
    const saved = configs.find(item => item.name === name && !item.source);
    assert.ok(saved, 'configuration should persist as a local copy');
    return saved;
  };
  const capture = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(async () => { await document.fonts.ready; });
    const text = await dialog.innerText();
    assert.ok(!text.includes(sandbox) && !text.includes(path.resolve('.')), 'hide absolute paths in screenshots');
    await dialog.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  await toolbar.waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const { configs } = await state();
  const web = configs.find(item => item.dir === 'apps/web' && item.entry === 'pnpm run dev');
  const api = configs.find(item => item.kind === 'node' && item.entry === 'services/orders/server.cjs');
  assert.ok(web && api, 'both project services should be detected');

  await open();
  await choose('选择已有配置', web.name);
  await button('命令来源，apps/web/package.json').waitFor();
  await button('包管理器，自动 · pnpm').waitFor();
  await choose('脚本', 'test');
  await choose('包管理器', 'npm');
  await choose('脚本', 'dev');
  await button('包管理器，npm').waitFor();
  await field('名称').fill(frontend);
  await field('服务端口 · 可选').fill('5173');
  await dialog.getByRole('checkbox', { name: /--port 5173/ }).check();
  await button('参数与环境').click();
  await field('环境变量 · 每行一个').fill(env.join('\n'));
  await button('启动预览').click();
  const preview = dialog.locator('.ds-preview');
  assert.match(await preview.innerText(), /apps\/web.*npm run dev -- --port 5173/);
  assert.ok(!(await preview.innerText()).includes('VITE_MODE=local'));
  assert.match(await preview.innerText(), /vite --host 127\.0\.0\.1/);
  await button('常规').click();
  await capture('package');
  const client = await save(frontend);
  assert.equal(client.kind, 'command');
  assert.equal(client.entry, 'npm run dev');
  assert.equal(client.dir, 'apps/web');
  assert.equal(client.port, 5173);
  assert.equal(client.packagePort, true);
  assert.deepEqual(client.env, env);

  await open();
  await button('脚本，dev').waitFor();
  await button('包管理器，npm').waitFor();
  await button('参数与环境').click();
  assert.equal(await dialog.getByRole('textbox', { name: '环境变量 · 每行一个', exact: true }).inputValue(), env.join('\n'));
  await button('常规').click();
  await choose('选择已有配置', api.name);
  await field('名称').fill(backend);
  await field('服务端口 · 可选').fill('8080');
  const server = await save(backend);
  assert.equal(server.kind, 'node');
  assert.equal(server.port, 8080);
  assert.equal(server.env?.length ?? 0, 0);
  console.log('PASS package selection, manager override, script preview, per-service ports and environment.');

  await open();
  await button('新建配置').click();
  await choose('启动方式', '组合启动');
  await field('名称').fill(group);
  for (const name of [frontend, backend]) {
    const service = dialog.getByRole('checkbox', { name, exact: true });
    await service.click();
    assert.ok(await service.isChecked());
  }
  await button('上移 ' + backend).click();
  assert.ok(await dialog.locator('.ds-member label').evaluateAll(labels => labels.every(label => {
    const box = label.querySelector('input').getBoundingClientRect();
    const text = label.lastElementChild.getBoundingClientRect();
    return text.left >= box.right && Math.abs(text.top + text.height / 2 - box.top - box.height / 2) < 2;
  })), 'checkboxes align horizontally with service names');
  assert.deepEqual(await dialog.getByRole('checkbox', { checked: true }).evaluateAll(items => items.map(item => item.ariaLabel)),
    [backend, frontend]);
  await capture('group');
  await button('启动预览').click();
  const text = await preview.innerText();
  assert.ok(text.includes(backend) && text.indexOf(backend) < text.indexOf(frontend));
  assert.ok(text.includes(server.entry) && text.includes(client.entry));
  const combined = await save(group);
  assert.equal(combined.kind, 'group');
  assert.deepEqual(combined.members, [server.id, client.id]);
  await toolbar.getByRole('button', { name: '调试', exact: true }).click();
  await button('确认调试').waitFor();
  assert.deepEqual(await preview.locator('strong').evaluateAll(labels => labels.map(label => label.textContent.split(' · ')[0])),
    ['调试', '运行']);
  await button('取消').click();
  assert.equal((await state()).runs.length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS compound launch order, preview and saved service IDs without executing the fixture.');
} finally {
  try { await app?.close(); }
  finally { await rm(sandbox, { recursive: true, force: true }); }
}
