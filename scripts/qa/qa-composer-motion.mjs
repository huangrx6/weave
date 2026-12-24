/** Exercise the real desktop forms with an isolated, offline workspace. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { composerValue } from './fixtures/composer-editor.mjs';

const output = fileURLToPath(new URL('../../.qa/composer-motion/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(output + 'profile-');
const cwd = profile + '/studio';
await mkdir(cwd);
const { app, page } = await launchTestDesktop(cwd, profile, 1396, 872);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.locator('.spatial-shell').waitFor({ timeout: 20000 });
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

  async function sample(box, reduced, opening) {
    await box.evaluate((root, reduced) => {
      document.documentElement.dataset.reducedMotion = String(reduced);
      const editor = root.querySelector('[contenteditable]');
      const row = document.querySelector('.spatial-board-card');
      const shell = root.querySelector('.weave-composer-shell');
      const frames = [];
      let id;
      const tick = () => {
        const { width, height } = shell.getBoundingClientRect();
        frames.push({
          formWidth: root.offsetWidth, formHeight: root.offsetHeight, editorWidth: editor.offsetWidth,
          rowTop: row?.offsetTop, y: row?.getBoundingClientRect().y, width, height,
          stable: editor === root.querySelector('[contenteditable]'), focused: document.activeElement === editor,
        });
        id = requestAnimationFrame(tick);
      };
      tick();
      window.stopTrace = () => { cancelAnimationFrame(id); return frames; };
    }, reduced);
    if (opening) await box.locator('[contenteditable]').click();
    else await page.mouse.click(650, 30);
    await page.waitForTimeout(380);
    const frames = await page.evaluate(() => window.stopTrace());
    const label = ['launch', reduced ? 'reduced' : 'normal', opening ? 'open' : 'close'].join('-');
    await writeFile(output + label + '.json', JSON.stringify(frames));
    const count = key => new Set(frames.map(frame => frame[key])).size;
    for (const key of ['formWidth', 'formHeight', 'editorWidth', 'rowTop']) {
      assert.ok(count(key) <= 2, label + ' intermediate layout ' + key);
    }
    for (const key of ['width', 'height', 'y']) {
      if (reduced) assert.ok(count(key) <= 2, label + ' reduced ' + key);
      if (frames[0][key] === undefined) continue;
      for (let i = 1; i < frames.length; i++) {
        const delta = frames[i][key] - frames[i - 1][key];
        assert.ok(opening ? delta >= -1 : delta <= 1, label + ' reversed ' + key + ' at frame ' + i);
      }
    }
    assert.ok(frames.every(f => f.stable));
    assert.equal(frames.at(-1).focused, opening);
    assert.equal(count('formHeight'), 2);
    if (!reduced) assert.ok(count('height') > 2, label + ' missing motion');
    console.log(label, count('editorWidth'), 'editor widths,', count('height'), 'surface heights');
  }

  async function checkComposerTools(form) {
    assert.equal(await form.getByText('图解设置', { exact: true }).count(), 0);
    assert.equal(await form.locator('.weave-composer-shortcuts button').count(), 2);
    assert.equal(await form.locator('.weave-composer-actions .thread-model-trigger').count(), 1);
  }
  const box = page.locator('.weave-composer--launch');
  await box.waitFor();
  await page.waitForTimeout(500);
  for (const reduced of [false, true]) {
    await sample(box, reduced, true);
    await sample(box, reduced, false);
  }
  await page.evaluate(() => document.documentElement.dataset.reducedMotion = 'false');
  const editor = box.locator('[contenteditable]');
  await editor.focus();
  await page.waitForTimeout(60);
  await page.mouse.click(650, 30);
  await page.waitForTimeout(45);
  await editor.focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'caogao', selectionStart: 6, selectionEnd: 6 });
  await cdp.send('Input.insertText', { text: '草稿' });
  await cdp.detach();
  await page.waitForTimeout(270);
  await page.mouse.click(650, 30);
  assert.equal(await box.getAttribute('data-expanded'), 'true');
  assert.match(await editor.innerText(), /草稿/);
  assert.equal(await box.locator('.weave-composer-shell').evaluate(el => getComputedStyle(el).transform), 'none');
  await checkComposerTools(box);
  await box.screenshot({ path: output + 'launch.png', scale: 'css' });
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');

  // Both views keep the same editor and draft when switching during a conversation.
  await page.locator('.spatial-board-card').first().click();
  await page.locator('.t2-thread-body[data-view="chat"]').waitFor();
  const composer = page.locator('.weave-composer--chat');
  const draft = composer.locator('[contenteditable]');
  await draft.fill('草稿');
  const original = await draft.elementHandle();
  for (const [tab, view] of [['画板', 'board'], ['对话', 'chat']]) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await page.locator('.t2-thread-body[data-view="' + view + '"]').waitFor();
    assert.equal(await draft.evaluate((node, previous) => node === previous, original), true, 'switching views remounted the editor');
    assert.match(await draft.innerText(), /草稿/);
    await checkComposerTools(composer);
    assert.equal(await composer.locator('.weave-composer-tools > *').count(), 1);
    assert.equal(await composer.locator('.weave-composer-shortcuts').evaluate(el => getComputedStyle(el, '::after').content), 'none');
    assert.equal(await composer.count(), 1);
    assert.equal(await composer.getAttribute('data-expanded'), 'true');
  }

  // Use the desktop file search, including its asynchronous initial result.
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeFile(`${cwd}/reference-${i}.md`, '')));
  await draft.fill('');
  const files = composer.getByRole('button', { name: '引用项目文件' });
  const choices = composer.getByRole('listbox', { name: '引用建议' });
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
  await files.click();
  await choices.getByRole('option').first().waitFor();
  assert.equal(await composerValue(draft), '@', 'reopening a reference does not append a duplicate marker');
  await draft.press('Shift+Enter');
  assert.equal(await composerValue(draft), '@\n', 'newline must not select a reference');
  assert.equal(await draft.getAttribute('aria-activedescendant'), null);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
  await rm(profile, { recursive: true, force: true });
}
