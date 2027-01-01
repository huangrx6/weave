import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { checkTabHover } from './fixtures/tab-hover.mjs';

const output = path.resolve(process.env.WEAVE_QA_CAPTURE || '.qa/dev-studio-editor');
await mkdir(output, { recursive: true });
const sandbox = await realpath(await mkdtemp(path.join(output, 'desktop-')));
const cwd = path.join(sandbox, 'invoice-demo');
const profile = path.join(sandbox, 'profile');
const caller = 'src/main.ts', file = 'src/total.ts';
const lines = [
  'export function total(amount: number, discount: number) {',
  '  const price = amount - discount;',
  '  if (price < 0) return 0;',
  '  return price;',
  '}',
  '',
].join('\n');
const edit = (name, text) => writeFile(path.join(cwd, name), text);
const git = args => execFileSync('git', args, { cwd, stdio: 'pipe' });
let app, page;
try {
  await mkdir(profile);
  await mkdir(path.join(cwd, 'src'), { recursive: true });
  git(['init', '--quiet']);
  await edit(file, lines.replace('  if (price < 0) return 0;\n', ''));
  await edit(caller, "import { total } from './total';\n\nconsole.log(total(400, 100));\n");
  await edit('README.md', '# Invoice');
  await edit('tsconfig.json', '{"compilerOptions":{"target":"es2022","moduleResolution":"node"}}');
  // Keep the edited module beyond the initial five changes.
  for (let i = 0; i < 6; i++) await edit('note-' + i + '.md', 'Note ' + i);
  git(['add', '.']);
  await edit(file, lines);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 900, { extraArgs: ['--weave-qa-hidden'] }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.locator('.spatial-shell').waitFor({ timeout: 45000 });
  await page.evaluate(root => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'project', cwd: root, tab: 'code' })), cwd);
  await page.reload();
  const studio = page.locator('.dev-studio');
  const footer = studio.locator('.ds-statusbar');
  const source = studio.locator('.dev-source');
  const tabs = studio.locator('.ds-toolbar .dev-tabs');
  const fileTools = studio.locator('.ds-statusbar > .dev-file-tools .dev-crumb');
  const files = studio.locator('.dev-tree');
  const tree = name => files.locator('[role=treeitem][title="' + name + '"]');
  const row = text => source.locator('.view-line').filter({ hasText: text }).first();
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  const selected = name => tabs.locator('[role=tab][aria-selected=true][title^="' + name + '"]');
  await studio.waitFor();
  await studio.locator('.dev-welcome-more').waitFor();
  assert.ok(!(await footer.innerText()).includes(path.basename(cwd)));
  await capture('files-open');
  await button('收起项目文件', footer).click();
  await files.waitFor({ state: 'hidden' });
  await page.mouse.move(5, 5);
  await capture('files-closed');
  await button('展开项目文件', footer).click();
  await files.waitFor();
  assert.equal(await studio.locator('.dev-welcome-file').count(), 5);
  assert.equal(await studio.locator('.dev-welcome-file[title="' + file + '"]').count(), 0);
  await studio.locator('.dev-welcome-more').click();
  await studio.locator('.dev-welcome-file[title="' + file + '"]').waitFor();
  await tree('src').click();
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('monaco-runtime'))), false);
  await tree(caller).dblclick();
  await row('total(400').waitFor();
  await tree(file).click();
  await row('price < 0').waitFor();
  assert.equal(await tabs.getByRole('tab').count(), 2);
  const activeTab = tabs.locator('.dev-tab[data-active=true]');
  await checkTabHover(activeTab, true);
  await checkTabHover(tabs.locator('.dev-tab[data-active=false]'), false);
  if (process.env.WEAVE_QA_CAPTURE) await tabs.screenshot({ path: path.join(output, 'editor-tabs.png'), scale: 'css' });
  for (const exit of ['click', 'Escape']) {
    await button('更多开发操作', studio).click();
    const enter = page.getByRole('menuitem', { name: '专注阅读', exact: true });
    await enter.locator('.lucide-maximize2').waitFor();
    await enter.click();
    const restore = button('退出专注阅读', studio);
    await restore.locator('.lucide-minimize2').waitFor();
    await files.waitFor({ state: 'hidden' });
    if (exit === 'click') await restore.click();
    else await page.keyboard.press('Escape');
    await files.waitFor();
    await selected(file).waitFor();
  }
  await source.locator('.line-numbers').filter({ hasText: /^3$/ }).first().click();
  await source.locator('.studio-source-pending').first().waitFor();
  await row('price < 0').click();
  await source.locator('.active-line-number').filter({ hasText: /^3$/ }).waitFor();
  await source.locator('.studio-source-change').first().waitFor();
  await capture('changed-lines');
  await page.keyboard.press('F9');
  await source.locator('.studio-source-pending').first().waitFor({ state: 'hidden' });
  await page.keyboard.press('F9');
  await source.locator('.studio-source-pending').first().waitFor();
  await button('查看代码变更', fileTools).click();
  await source.locator('.dev-patch').waitFor();
  await button('查看代码变更', fileTools).click();
  await tree(caller).click();
  await selected(caller).waitFor();
  await row('total(400').waitFor();
  const functionName = row('total(400').locator('span').filter({ hasText: /^total$/ }).first();
  const word = await row('total(400').evaluate(line => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode, at = node.textContent.indexOf('total');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + 2); range.setEnd(node, at + 3);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
  });
  if (word) await page.mouse.click(word.x, word.y);
  else await functionName.click();
  await page.keyboard.press('F12');
  await selected(file).waitFor();
  await row('export function').waitFor();
  await page.keyboard.press('Shift+F12');
  await source.locator('.source-locations button').filter({ hasText: caller }).first().click();
  await selected(caller).waitFor();
  await button('返回上一位置', fileTools).click();
  await selected(file).waitFor();
  await row('export function').waitFor();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await page.keyboard.insertText('// unsaved\n');
  await row('unsaved').waitFor();
  await checkTabHover(activeTab, true, { dirty: true });
  await button('另存草稿', fileTools).waitFor();
  await button('更多文件操作', fileTools).click();
  await page.getByRole('menuitem', { name: '复制相对路径' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: '在此调试' }).count(), 0);
  await page.keyboard.press('Escape');
  await button('关闭 ' + file, tabs).click();
  const close = page.getByRole('dialog', { name: '关闭未保存的文件' });
  await button('取消', close).click();
  await close.waitFor({ state: 'hidden' });
  await edit(file, '// external\n' + lines);
  await button('保存文件', fileTools).click();
  await button('并排比较', source).click();
  const compare = page.locator('.dev-draft-compare');
  await compare.waitFor();
  assert.match(await compare.innerText(), /external/);
  assert.match(await compare.innerText(), /unsaved/);
  await capture('conflict');
  await button('采用磁盘版本', compare).click();
  await button('放弃草稿', page.locator('.dev-draft-dialog')).click();
  await row('external').waitFor();
  assert.equal(await readFile(path.join(cwd, file), 'utf8'), '// external\n' + lines);
  await row('external').click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await page.keyboard.insertText('// saved\n');
  await button('保存文件', fileTools).click();
  await page.waitForFunction(() => document.querySelector('.dev-crumb button[aria-label="保存文件"]')?.disabled);
  assert.equal(await readFile(path.join(cwd, file), 'utf8'), '// saved\n// external\n' + lines);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await capture('saved-dark');
  const search = page.getByRole('searchbox', { name: '搜索工作区文件' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
  await page.waitForFunction(() => document.activeElement?.matches('.dev-tree input[type="search"]'));
  await search.fill('main.ts');
  await files.locator('.explorer-results .explorer-path').first().click();
  await selected(caller).waitFor();
  // The primary rail and the workbench file tree have independent visibility.
  const railToggle = page.locator('.studio-sidebar-toggle');
  await railToggle.click();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  assert.ok(await files.isVisible(), 'collapsing the global rail keeps the file tree open');
  await railToggle.click();
  await page.locator('.studio-sidebar[data-closed=false]').waitFor();
  await button('更多开发操作').click();
  await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitemcheckbox', { name: '断点和变量' }).click();
  await studio.locator('.ds-inspector').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setSize(win.getMinimumSize()[0], 720);
  });
  await files.waitFor({ state: 'hidden' });
  await button('开发', page.locator('.project-nav')).click();
  await studio.locator('.ds-files[data-floating=true] .dev-tree').waitFor();
  await button('收起项目文件', footer).click();
  await files.waitFor({ state: 'hidden' });
  await button('展开项目文件', footer).click();
  await search.press('Escape');
  await files.waitFor({ state: 'hidden' });
  assert.ok(await button('展开项目文件', footer).evaluate(el => el === document.activeElement));
  await button('展开项目文件', footer).click();
  await search.fill('total.ts');
  await files.locator('.explorer-results .explorer-path').first().click();
  await files.waitFor({ state: 'hidden' });
  assert.ok(await studio.locator('.ds-inspector').isVisible(), 'selecting from the floating tree keeps the inspector');
  await selected(file).waitFor();
  await row('saved').waitFor();
  await capture('narrow');
  assert.deepEqual(errors, []);
  console.log('PASS editor tree, search, tabs, breakpoint, changed lines beyond the first page, JS/TS navigation, conflict, save, responsive drawer.');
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
