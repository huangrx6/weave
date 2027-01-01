/** Exercise the real desktop forms with an isolated, offline workspace. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { composerValue } from './fixtures/composer-editor.mjs';
import { assertRoomEntry, enterNewRoom } from './fixtures/room-launch.mjs';

const capture = !process.argv.includes('--no-capture');
const development = process.argv.includes('--dev');
const output = fileURLToPath(new URL(capture ? '../../.qa/composer-motion/' : '../../.qa/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(output + 'composer-motion-');
const cwd = profile + '/studio';
await mkdir(cwd);
let app, page;
const errors = [];
try {
  ({ app, page } = await launchTestDesktop(cwd, profile, 1396, 872, { development, extraArgs: ['--weave-qa-hidden'] }));
  page.setDefaultTimeout(development ? 35000 : 10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: development ? 240000 : 20000 });
  const db = new DatabaseSync(profile + '/studio.sqlite');
  db.prepare('INSERT OR REPLACE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(cwd, 'studio', Date.now(), Date.now());
  db.prepare("INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'standalone',?,?)")
    .run('sample', cwd, 1, '演示', '', 'settled', 'archived', Date.now(), Date.now());
  db.close();
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  await page.reload();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.spatial-folder-open').first().click();

  // Moving focus inside the manager's composer must not displace its toolbar
  // or remount the editor during IME composition.
  async function sample(box, reduced, focus) {
    await box.evaluate((root, reduced) => {
      document.documentElement.dataset.reducedMotion = String(reduced);
      const editor = root.querySelector('[contenteditable]');
      const row = root.querySelector('.weave-composer-footer');
      const shell = root.querySelector('.weave-composer-editor');
      const frames = [];
      let id;
      const tick = () => {
        const { width, height } = shell.getBoundingClientRect();
        frames.push({
          formWidth: root.offsetWidth, formHeight: root.offsetHeight, editorWidth: editor.offsetWidth,
          rowTop: row.offsetTop, y: row.getBoundingClientRect().y, width, height,
          stable: editor === root.querySelector('[contenteditable]'), focused: document.activeElement === editor,
        });
        id = requestAnimationFrame(tick);
      };
      tick();
      window.stopTrace = () => { cancelAnimationFrame(id); return frames; };
    }, reduced);
    if (focus) await box.locator('[contenteditable]').click();
    else await tools.focus();
    await page.waitForTimeout(380);
    const frames = await page.evaluate(() => window.stopTrace());
    const label = ['workspace', reduced ? 'reduced' : 'normal', focus ? 'focus' : 'blur'].join('-');
    if (capture) await writeFile(output + label + '.json', JSON.stringify(frames));
    const count = key => new Set(frames.map(frame => frame[key])).size;
    for (const key of ['formWidth', 'formHeight', 'editorWidth', 'rowTop', 'width', 'height', 'y']) {
      assert.equal(count(key), 1, label + ' unexpected layout shift ' + key);
    }
    assert.ok(frames.every(f => f.stable));
    assert.equal(frames.at(-1).focused, focus);
    console.log(label, count('editorWidth'), 'editor widths,', count('height'), 'surface heights');
  }

  const addButton = form => form.getByRole('button', { name: '添加与更多', exact: true });
  const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: /^添加附件/ }) });
  const files = menu.getByRole('menuitem', { name: /^引用项目文件/ });
  async function checkComposerTools(form, workspace = false) {
    assert.equal(await form.getByText('图解设置', { exact: true }).count(), 0);
    assert.equal(await form.locator('.weave-composer-tools button:visible').count(), 1);
    assert.equal(await form.getByRole('button', { name: /添加附件|引用项目文件|引用技能|跳过项目经验|自动交付/ }).count(), 0);
    assert.equal(await form.locator('.weave-composer-actions .thread-model-trigger').count(), 1);
    const add = addButton(form);
    await add.click();
    await menu.waitFor();
    assert.equal(await files.count(), 1);
    assert.equal(await menu.getByRole('menuitem', { name: /^引用技能、MCP 或插件/ }).count(), 1);
    assert.equal(await menu.getByRole('menuitem', { name: /^自动交付/ }).count(), workspace ? 1 : 0);
    const skip = menu.getByRole('menuitemcheckbox', { name: /^本次跳过记忆/ });
    assert.equal(await skip.count(), workspace ? 1 : 0);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await add.and(page.locator(':focus')).waitFor();
    if (workspace) {
      await add.click();
      await skip.click();
      await menu.waitFor({ state: 'hidden' });
      const cancel = form.getByRole('button', { name: /^取消本次跳过/ });
      await cancel.click();
      await cancel.waitFor({ state: 'hidden' });
      await add.click();
      await skip.waitFor();
      assert.equal(await skip.getAttribute('aria-checked'), 'false');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    }
  }
  const editor = await enterNewRoom(page, '输入与焦点');
  const box = page.locator('.weave-composer--chat:visible');
  const tools = addButton(box);
  await editor.focus();
  await page.waitForTimeout(500);
  assert.ok(await box.locator('[contenteditable]').evaluate(node => document.activeElement === node));
  for (const reduced of [false, true]) {
    await sample(box, reduced, false);
    await sample(box, reduced, true);
  }
  await page.evaluate(() => document.documentElement.dataset.reducedMotion = 'false');
  await editor.focus();
  await page.waitForTimeout(60);
  await tools.focus();
  await page.waitForTimeout(45);
  await editor.focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'caogao', selectionStart: 6, selectionEnd: 6 });
  await cdp.send('Input.insertText', { text: '草稿' });
  await cdp.detach();
  await page.waitForTimeout(270);
  await tools.focus();
  assert.ok(await box.locator('.weave-composer-footer').isVisible());
  assert.match(await editor.innerText(), /草稿/);
  assert.equal(await box.locator('.weave-composer-editor').evaluate(el => getComputedStyle(el).transform), 'none');
  const original = await editor.elementHandle();
  await checkComposerTools(box, true);
  assert.equal(await editor.evaluate((node, previous) => node === previous, original), true, 'opening tools remounted the editor');
  assert.match(await editor.innerText(), /草稿/);
  if (capture) await box.screenshot({ path: output + 'workspace.png', scale: 'css' });

  // The shared board belongs to a workspace. Returning to chat restores its draft.
  await page.getByRole('tab', { name: '画板', exact: true }).click();
  await page.locator('.t2-thread-body[data-view="board"]').waitFor();
  await page.locator('.collab-leader[data-thread-id]').click();
  await page.locator('.t2-thread-body[data-view="chat"]').waitFor();
  await editor.waitFor();
  assert.match(await editor.innerText(), /草稿/);
  assert.equal(await box.count(), 1);
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.locator('.spatial-boards-switch').click();
  await page.getByRole('button', { name: '返回项目', exact: true }).click();
  await assertRoomEntry(page);

  // Historical standalone conversations omit workspace-specific tools.
  await page.getByRole('button', { name: '打开对话 演示', exact: true }).click();
  await page.locator('.t2-thread-body[data-view="chat"]').waitFor();
  const composer = page.locator('.weave-composer--chat:visible');
  const draft = composer.locator('[contenteditable]');
  await draft.fill('草稿');
  await checkComposerTools(composer);
  assert.match(await draft.innerText(), /草稿/);
  assert.equal(await composer.count(), 1);

  // A bare @ browses one level. Only a confirmed reference may replace draft text.
  const choices = composer.getByRole('listbox', { name: '引用建议' });
  const folder = name => choices.getByRole('option', { name: '进入文件夹 ' + name, exact: true });
  const picker = composer.locator('.composer-picker');
  await mkdir(cwd + '/src/测试 资料', { recursive: true });
  await writeFile(cwd + '/src/duration.cjs', '');
  await writeFile(cwd + '/src/duration.test.cjs', '');
  await draft.fill('检查 @');
  await folder('src').waitFor();
  assert.equal(await choices.getByText('duration.cjs').count(), 0);
  await folder('src').click();
  const nested = folder('src/测试 资料');
  await nested.waitFor();
  assert.equal(await choices.getByRole('option').count(), 3);
  assert.equal(await composerValue(draft), '检查 @');
  if (capture) {
    const theme = await page.locator('html').getAttribute('data-theme');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await picker.screenshot({ path: output + 'folder.png', scale: 'css', animations: 'disabled' });
    await page.evaluate(original => {
      if (original === null) document.documentElement.removeAttribute('data-theme');
      else document.documentElement.dataset.theme = original;
    }, theme);
  }
  await draft.press('ArrowRight');
  await picker.getByText('此目录下没有可引用的文件').waitFor();
  await draft.press('Enter');
  assert.equal(await composerValue(draft), '检查 @');
  await draft.press('ArrowLeft');
  await nested.waitFor();
  await draft.press('Enter');
  await picker.getByText('此目录下没有可引用的文件').waitFor();
  await draft.press('Backspace');
  await nested.waitFor();
  await draft.press('Tab');
  await choices.waitFor({ state: 'hidden' });
  assert.equal((await composerValue(draft)).trim(), '检查 @"src/测试 资料/"');
  await draft.fill('@');
  await folder('src').waitFor();
  assert.equal(await choices.getByRole('button', { name: /引用文件夹/ }).count(), 0);
  await folder('src').hover();
  await draft.press('Tab');
  assert.equal((await composerValue(draft)).trim(), '@src/');
  await draft.fill('@src');
  await folder('src').waitFor();
  await draft.press('Enter');
  await nested.waitFor();
  await picker.getByRole('button', { name: '返回搜索结果' }).click();
  await folder('src').waitFor();
  assert.equal(await composerValue(draft), '@src');
  await draft.fill('@duration');
  await choices.getByText('duration.test.cjs', { exact: true }).click();
  assert.equal((await composerValue(draft)).trim(), '@src/duration.test.cjs');

  // Use the desktop file search, including its asynchronous initial result.
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeFile(`${cwd}/reference-${i}.md`, '')));
  await draft.fill('检查 后文');
  await draft.press('End');
  await draft.press('ArrowLeft');
  await draft.press('ArrowLeft');
  await addButton(composer).click();
  await files.click();
  assert.equal(await composerValue(draft), '检查 @后文', 'reference should be inserted at the caret');
  await draft.press('Escape');
  await draft.fill('');
  await addButton(composer).click();
  await files.click();
  await choices.getByRole('option').nth(19).waitFor();
  assert.equal(await draft.getAttribute('aria-controls'), await choices.getAttribute('id'));
  await draft.press('ArrowUp');
  const current = choices.getByRole('option', { selected: true });
  assert.equal(await draft.getAttribute('aria-activedescendant'), await current.getAttribute('id'));
  assert.ok(await current.evaluate(option => {
    const list = option.closest('[role="listbox"]');
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    return list.scrollTop > 0 && row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
  }), 'wrapping to the last reference must scroll it into view');
  await draft.press('Escape');
  await choices.waitFor({ state: 'detached' });
  await addButton(composer).click();
  await files.click();
  await choices.getByRole('option').first().waitFor();
  await addButton(composer).click();
  await choices.waitFor({ state: 'detached' });
  await files.click();
  await choices.getByRole('option').first().waitFor();
  assert.equal(await composerValue(draft), '@', 'reopening a reference does not append a duplicate marker');
  await draft.press('Shift+Enter');
  assert.equal(await composerValue(draft), '@\n', 'newline must not select a reference');
  assert.equal(await draft.getAttribute('aria-activedescendant'), null);
  await draft.fill('');
  assert.deepEqual(errors, []);
  console.log('Workspace composer, IME, history and file picker checks passed');
} finally {
  // The hidden window cannot answer a quit prompt after an assertion failure.
  await app?.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  }).catch(() => {});
  try { await app?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
}
