import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/dev-studio-trial');
const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'weave-dev-studio-trial-')));
const cwd = path.join(sandbox, 'Atlas Commerce');
const profile = path.join(sandbox, 'profile');
const file = 'src/refund.ts';
const lines = [
  'type Order = { id: string; paid: number; refunded: number }',
  '',
  '/**',
  ' * 核对可退余额，生成本次退款记录。',
  ' */',
  'export function approveRefund(',
  '  order: Order,',
  '  amount: number,',
  ') {',
  '  const { paid, refunded } = order',
  '  const available = paid - refunded',
  '',
  '  // 允许全额退回剩余余额',
  '  if (amount > available) {',
  "    throw new Error('退款金额超过可退余额')",
  '  }',
  '',
  '  const remaining = available - amount',
  '',
  '  return {',
  '    orderId: order.id,',
  '    amount,',
  '    remaining,',
  "    status: 'approved',",
  '  }',
  '}',
  '',
].join('\n');
const edit = (name, text) => writeFile(path.join(cwd, name), text);
const git = args => execFileSync('git', args, { cwd, stdio: 'pipe' });
let app, page;
try {
  await mkdir(output, { recursive: true });
  await mkdir(profile);
  await mkdir(path.join(cwd, 'src'), { recursive: true });
  git(['init', '--quiet']);
  await edit(file, lines.replace('amount >', 'amount >='));
  await edit('src/order.py', 'def total(count: int, price: int = 8):\n    return count * price\n');
  await edit('src/Price.java', 'class Price { static int total(int count) { return count * 8; } }\n');
  await edit('README.md', '# Atlas Commerce');
  await edit('tsconfig.json', '{"compilerOptions":{"target":"es2022","moduleResolution":"node"}}');
  git(['add', '.']);
  git(['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=' + sandbox, 'commit', '-qm', 'Trial baseline']);
  await edit(file, lines);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 900));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(root => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'project', cwd: root, tab: 'code' })), cwd);
  await page.reload();
  const studio = page.locator('.dev-studio');
  const source = studio.locator('.dev-source');
  const files = studio.locator('.dev-tree');
  const tree = name => files.locator('[role=treeitem][title="' + name + '"]');
  const row = text => source.locator('.view-line').filter({ hasText: text }).first();
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });

  await studio.waitFor();
  await tree('src').click();
  const menu = async name => {
    await button('更多开发操作').click();
    await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitemcheckbox', { name, exact: true }).click();
  };
  const align = async () => {
    const status = await studio.locator('.ds-statusbar').boundingBox();
    const side = await studio.locator('.ds-inspector > footer').boundingBox();
    assert.equal(status.height, 34);
    assert.equal(status.height, side.height);
    assert.equal(status.y, side.y);
  };
  await tree(file).dblclick();
  await row('approveRefund').waitFor();
  const buttons = studio.locator('.ds-toolbar button');
  const before = await buttons.count();
  await menu('函数试算');
  const panel = studio.locator('.ds-trial');
  const field = name => panel.getByLabel(name, { exact: true });
  await field('order').fill('{');
  await panel.getByRole('alert').filter({ hasText: 'JSON' }).waitFor();
  await field('amount 的输入类型，number').click();
  await page.getByRole('option', { name: 'string', exact: true }).click();
  await panel.locator('input[type=text][aria-label=amount]').fill('80');
  await button('重置', panel).click();
  await field('order').fill(JSON.stringify({id:'ORD-1024', paid:120, refunded:40}, null, 2));
  await field('amount').fill('80');
  const result = panel.locator('.ds-outcome');
  await result.last().filter({ hasText: 'approved' }).waitFor();
  await result.first().filter({ hasText: '抛出异常' }).waitFor();
  assert.equal(await buttons.count(), before);
  await source.locator('.studio-trial-selected').first().waitFor();
  await align();
  await page.locator('.studio-sidebar-toggle').click();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  await capture('trial');
  await button('79', panel).click();
  await panel.getByText('步骤和结果一致').waitFor();
  await button('81', panel).click();
  await result.last().filter({ hasText: '抛出异常' }).waitFor();
  await button('80', panel).click();
  await panel.getByText('结果不同').waitFor();
  await button('对比执行过程').click();
  const trace = page.getByRole('slider', {name:'回看执行步骤'});
  await trace.waitFor();
  await panel.getByText('首次分歧', {exact:false}).waitFor();
  assert.match(await panel.locator('.ds-step-detail').first().innerText(), /true/);
  assert.match(await panel.locator('.ds-step-detail').last().innerText(), /false/);
  const fork = await trace.getAttribute('aria-valuenow');
  const footer = studio.locator('.ds-statusbar');
  const compare = button('执行对照', footer);
  const logs = button('运行日志', footer);
  assert.equal(await compare.getAttribute('aria-expanded'), 'true');
  await logs.click();
  await trace.waitFor({ state: 'hidden' });
  assert.equal(await logs.getAttribute('aria-expanded'), 'true');
  await compare.click();
  await trace.waitFor();
  assert.equal(await trace.getAttribute('aria-valuenow'), fork);
  assert.equal(await buttons.count(), before);
  await align();
  await capture('compare');
  await trace.press('Home');
  assert.equal(await trace.getAttribute('aria-valuenow'), '1');
  await button('下一步', studio.locator('.ds-compare')).click();
  assert.equal(await trace.getAttribute('aria-valuenow'), '2');
  const rect = await trace.boundingBox();
  await page.mouse.move(rect.x + 10, rect.y + 28);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 10, rect.y + 25, { steps: 8 });
  await page.mouse.up();
  assert.equal(await trace.getAttribute('aria-valuenow'), await trace.getAttribute('aria-valuemax'));
  await button('回到分歧').click();
  assert.equal(await trace.getAttribute('aria-valuenow'), fork);
  const divider = page.getByRole('separator', {name:'执行对照高度'});
  await divider.press('ArrowUp');
  assert.equal(await divider.getAttribute('aria-valuenow'), '158');
  await divider.press('Enter');
  await button('返回试算').click();
  await compare.waitFor({ state: 'hidden' });
  await button('固定此版').click();
  await result.first().filter({hasText:'固定版本'}).waitFor();
  await button('对比执行过程').click();
  await trace.waitFor();
  const previousHeight = (await studio.locator('.ds-console').boundingBox()).height;
  await source.locator('.view-lines').first().click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.insertText(lines.replace('amount >', 'amount >='));
  assert.equal((await studio.locator('.ds-console').boundingBox()).height, previousHeight);
  await result.last().filter({hasText:'当前草稿'}).waitFor();
  assert.equal((await studio.locator('.ds-console').boundingBox()).height, previousHeight);
  await button('返回试算').click();
  assert.match(await result.last().innerText(), /抛出异常/);
  assert.equal(await readFile(path.join(cwd, file), 'utf8'), lines);
  await tree('README.md').click();
  await panel.getByRole('alert').waitFor();
  assert.equal(await result.count(), 0);
  await tree('src/order.py').click();
  await field('count').fill('5');
  await result.last().filter({hasText:'40'}).waitFor();
  await tree('src/Price.java').click();
  await field('count').fill('3');
  await result.last().filter({hasText:'24'}).waitFor();
  await menu('执行对照');
  await trace.waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 680));
  await align();
  await capture('compact');
  await menu('断点和变量');
  await studio.locator('.ds-inspector .ds-draft').waitFor();
  await align();
  assert.equal(await trace.count(), 0);
  await source.locator('.studio-trial-selected, .studio-trial-value, .studio-trial-line').first().waitFor({state:'detached'});
  assert.deepEqual(errors, []);
  console.log('PASS TS, Python, Java, Git HEAD, draft, pin, fork, drag, keyboard, toolbar, footers');
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
    console.error((await page.locator('body').innerText()).slice(0, 1400));
  }
  throw error;
} finally {
  await app?.close();
  await rm(sandbox, { recursive: true, force: true });
}
