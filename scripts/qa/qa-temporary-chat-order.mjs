/** Exercise the current desktop space switcher and the real temporary chat history. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/temporary-chat-order');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const pageErrors = [];
let app, page, db;

async function checkArchiveMotion(toggle) {
  const { opening, closing } = await toggle.evaluate(async button => {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const sample = async () => {
      const heights = [panel.getBoundingClientRect().height];
      button.click();
      const until = performance.now() + 320;
      do {
        await frame();
        heights.push(panel.getBoundingClientRect().height);
      } while (performance.now() < until);
      return heights;
    };
    return { opening: await sample(), closing: await sample() };
  });
  assert.equal(opening[0], 0);
  assert.equal(opening.at(-1), closing[0]);
  assert.equal(closing.at(-1), 0);
  for (const frames of [opening, closing.toReversed()]) {
    assert.ok(new Set(frames.map(Math.round)).size >= 3, 'Expected intermediate archive heights: ' + frames);
    assert.ok(frames.slice(1).every((h, i) => h >= frames[i] - 0.5), 'Archive changed direction: ' + frames);
  }
}

try {
  const workspace = path.join(profile, 'workspace');
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1280, 800));
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.spatial-shell').waitFor();
  async function switchSpace(name) {
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  }

  const temporarySidebar = page.locator('.studio-sidebar[data-rail=scratch]');
  const temporaryRow = title => temporarySidebar.locator('.temp-history-row').filter({ hasText: title });
  const activeTitles = temporarySidebar.getByRole('list', { name: '普通聊天', exact: true }).locator('.session-title');
  const archivedTitles = temporarySidebar.getByRole('region', { name: '已归档聊天' }).locator('.session-title');
  const archiveToggle = temporarySidebar.getByRole('button', { name: /^已归档/ });
  const review = '整理评审会的问题';
  const release = '核对发布说明';
  const summary = '汇总评审结论';
  const archivedDraft = '归档：旧草稿';
  const archivedOutline = '归档：讨论提纲';

  const newChatButton = temporarySidebar.getByRole('button', { name: '新聊天', exact: true });
  await newChatButton.waitFor();
  await page.locator('.chat-space-title:visible').filter({ hasText: /^普通聊天$/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: '聊天记忆', exact: true }).count(), 0);
  await switchSpace('项目空间');

  db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  const add = db.prepare(`INSERT INTO weave_temporary_chats
    (id,durable_id,title,created_at,updated_at,model_ref,thinking_level,archived)
    VALUES (?,?,?,?,?,'fixture/quick','low',?)`);
  const now = Date.now();
  [review, release, summary, archivedDraft, archivedOutline].forEach((title, i) =>
    add.run('draft-' + i, 10001 + i, title, now - 10000, now - i * 1000, Number(i >= 3)));
  // Only the message contents are a fixture. Order, archive membership and
  // refreshes are read from the desktop's isolated SQLite database.
  await app.evaluate(({ ipcMain }, title) => {
    ipcMain.removeHandler('pi:temporary-read');
    ipcMain.handle('pi:temporary-read', (_, id) => id !== 'draft-0' ? null : {
      id, title, modelRef: 'fixture/quick', thinkingLevel: 'low', messages: [
        { role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: '评审会上有哪些问题值得先讨论？' }] },
      ],
    });
  }, review);
  await switchSpace('聊天空间');
  await temporaryRow(review).waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), [review, release, summary]);
  await checkArchiveMotion(archiveToggle);
  assert.equal(await archivedTitles.count(), 0);
  const reviewTitle = temporaryRow(review).locator('.session-title');
  const titleBox = await reviewTitle.boundingBox();
  await temporaryRow(review).hover();
  await temporarySidebar.getByRole('button', { name: review + ' 更多操作', exact: true }).waitFor();
  assert.deepEqual(await reviewTitle.boundingBox(), titleBox, 'Hover actions must leave the title in place');
  assert.equal(await reviewTitle.evaluate(title => getComputedStyle(title).maskImage), 'none');
  await temporaryRow(summary).dragTo(temporaryRow(review));
  assert.equal(await temporaryRow(summary).getAttribute('aria-current'), null);
  assert.deepEqual(await activeTitles.allTextContents(), [summary, review, release]);
  await temporaryRow(review).dragTo(temporaryRow(release));
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);

  await archiveToggle.click();
  await temporaryRow(archivedOutline).waitFor();
  await archiveToggle.evaluate(button => Promise.allSettled(document.getElementById(button.getAttribute('aria-controls'))
    .getAnimations().map(animation => animation.finished)));
  await temporaryRow(archivedDraft).dragTo(temporaryRow(archivedOutline));
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);
  await temporaryRow(summary).dragTo(temporaryRow(archivedDraft));
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);
  await temporaryRow(review).click();
  await page.getByText('评审会上有哪些问题值得先讨论？', { exact: true }).waitFor();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await switchSpace('聊天空间');
  await temporaryRow(review).waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);
  await archiveToggle.click();
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);
  assert.ok(await archiveToggle.evaluate(button => {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    return panel.clientHeight > 0 && panel.clientHeight === panel.scrollHeight && !panel.getAnimations().length;
  }), 'Reduced motion should reveal the complete archive immediately');

  add.run('draft-new', 10006, '新增聊天记录', now, Date.now(), 0);
  await switchSpace('项目空间');
  await switchSpace('聊天空间');
  await temporaryRow('新增聊天记录').waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), ['新增聊天记录', summary, release, review]);
  assert.deepEqual(pageErrors, []);
  console.log('Temporary chat QA passed: archive motion, drag ordering, grouping, reload and history refresh.');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  db?.close();
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
