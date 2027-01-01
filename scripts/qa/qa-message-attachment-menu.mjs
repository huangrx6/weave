// Exercise the real sent-message cards and menus with isolated, in-memory IPC.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('conversation-prompts', async (page, origin, images) => {
  await page.setViewportSize({ width: 960, height: 1800 });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('.conversation-image-tile.is-ready').nth(9).waitFor({ timeout: 30000 });
  await page.evaluate(() => {
    const calls = window.probe.calls = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { async writeText(text) { calls.push(['copy', text]); } },
    });
    Object.assign(window.piApi, {
      platform: 'darwin',
      async fileActions(target) {
        calls.push(['apps', target]);
        return { apps: [{ name: '示例应用', path: '/Applications/Example.app' }] };
      },
      async openWith(target) { calls.push(['open', target]); },
      async revealFile(target) { calls.push(['reveal', target]); },
      async saveFileAs(target) {
        calls.push(['save', target.source === 'image' ? target.src.slice(0, 22) : target]);
        return { canceled: true };
      },
      async copyImage(target) { calls.push(['copyImage', target.src.slice(0, 22)]); },
      async filePreview(cwd, path) {
        calls.push(['file', cwd, path]);
        return { kind: 'text', text: 'export default 42;', truncated: window.probe.truncate };
      },
      async attachmentFile(target) {
        calls.push(['attachment', target]);
        if (target.path.endsWith('.docx')) return {
          kind: 'archive', archive: { format: 'docx', parts: {
            'word/document.xml': '<body><p><r><t>标题</t></r></p><p><r><t>正文</t></r></p></body>',
          } },
        };
        const parts = {
          'xl/sharedStrings.xml': '<sst><si><t>项目</t></si></sst>',
          'xl/worksheets/sheet1.xml': '<sheet><row><c t="s"><v>0</v></c><c><v>3</v></c></row></sheet>',
        };
        return { kind: 'archive', archive: { format: 'xlsx', parts, clipped: window.probe.truncate },
          path: target.path, name: '项目进度.xlsx', size: 512, mimeType: '' };
      },
    });
  });
  const calls = () => page.evaluate(() => window.probe.calls.splice(0));
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const select = async (element, name) => {
    await element.click({ button: 'right' });
    await item(name).click();
  };
  const assertDismissed = async element => {
    assert.equal(await page.getByRole('menu').count(), 0);
    assert.equal(await element.evaluate(node => node === document.activeElement), true);
  };
  const target = { source: 'attachment', path: '/uploads/项目进度.xlsx' };
  for (const chat of ['project', 'member', 'temporary']) {
    const mixed = page.locator('[data-chat="' + chat + '"] [data-case="mixed"]');
    const files = mixed.locator('.attachment-card');
    const sheet = files.nth(1);
    await sheet.focus();
    await page.keyboard.press('Shift+F10');
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), [
      '打开文件', '用默认应用打开', '打开方式', '另存为…', '复制路径', '复制文件内容', '在 Finder 中显示',
    ]);
    if (chat === 'project' && process.env.WEAVE_QA_SCREEN) {
      const box = await mixed.locator('.user-attachments').boundingBox();
      const popup = await page.getByRole('menu').boundingBox();
      const x = Math.max(0, Math.min(box.x, popup.x) - 12);
      const y = Math.max(0, Math.min(box.y, popup.y) - 12);
      const clip = { x, y, width: Math.max(box.x + box.width, popup.x + popup.width) - x + 12,
        height: Math.max(box.y + box.height, popup.y + popup.height) - y + 12 };
      images.set('attachment-menu', await page.screenshot({ clip, animations: 'disabled' }));
    }
    await page.keyboard.press('Escape');
    await assertDismissed(sheet);
    assert.deepEqual(await calls(), [], 'opening the menu must not read files');
    await select(sheet, '用默认应用打开');
    assert.deepEqual(await calls(), [['open', { ...target, appPath: undefined }]]);
    await select(sheet, '打开方式');
    await item('示例应用').click();
    await assertDismissed(sheet);
    assert.deepEqual(await calls(), [['apps', target], ['open', { ...target, appPath: '/Applications/Example.app' }]]);
    await select(sheet, '复制路径');
    await select(sheet, '另存为…');
    await assertDismissed(sheet);
    await select(sheet, '在 Finder 中显示');
    await select(sheet, '复制文件内容');
    await page.waitForFunction(() => window.probe.calls.some(call => call[1] === '项目\t3'));
    assert.deepEqual(await calls(), [['copy', target.path], ['save', { ...target, name: '项目进度.xlsx' }],
      ['reveal', target], ['attachment', { path: target.path }], ['copy', '项目\t3']]);
    await files.first().click({ button: 'right' });
    assert.equal(await item('复制文件内容').count(), 0, 'no text action on binary PDF');
    await page.keyboard.press('Escape');
    const image = mixed.locator('.conversation-image-tile').first();
    await image.focus();
    await page.keyboard.press('Shift+F10');
    await item('查看图片').waitFor();
    assert.equal(await image.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await assertDismissed(image);
    assert.equal(await image.getAttribute('aria-expanded'), 'false');
    await select(image, '另存为…');
    await assertDismissed(image);
    await select(image, '复制图片');
    assert.deepEqual(await calls(), [['save', 'data:image/png;base64,'], ['copyImage', 'data:image/png;base64,']]);
    await select(sheet, '打开文件');
    if (chat === 'temporary') {
      assert.deepEqual(await page.evaluate(() => window.probe.opened.splice(0)), ['preview:' + target.path]);
    } else {
      const close = page.getByRole('button', { name: '关闭详情', exact: true });
      await close.waitFor();
      assert.deepEqual(await calls(), [['attachment', { path: target.path }]]);
      await close.click();
      await close.waitFor({ state: 'hidden' });
      await assertDismissed(sheet);
    }
  }
  const project = page.locator('[data-chat="project"] [data-case="mixed"] .attachment-card');
  await page.setViewportSize({ width: 360, height: 1800 });
  await project.last().focus();
  await page.keyboard.press('Shift+F10');
  const fullName = await page.evaluate(() => window.probe.files.at(-1).name);
  const hint = page.locator('.attachment-actions-menu .action-menu-hint');
  assert.equal(await hint.innerText(), fullName);
  assert.ok(await hint.evaluate(el => el.scrollHeight <= el.clientHeight + 1 &&
    el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth));
  if (process.env.WEAVE_QA_SCREEN) images.set('long-document-menu', await page.getByRole('menu').screenshot({ animations:'disabled' }));
  await page.keyboard.press('Escape');
  await assertDismissed(project.last());
  assert.deepEqual(await calls(), [], 'checking a long name must not read its contents');
  await page.setViewportSize({ width: 960, height: 1800 });
  await select(project.last(), '复制文件内容');
  const longPath = await page.evaluate(() => window.probe.files.at(-1).path);
  await page.waitForFunction(() => window.probe.calls.some(call => call[1] === '标题\n正文'));
  assert.deepEqual(await calls(), [['attachment', { path: longPath }], ['copy', '标题\n正文']]);
  await select(project.last(), '打开方式');
  await item('示例应用').waitFor();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await item('打开方式').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  await assertDismissed(project.last());
  assert.deepEqual(await calls(), [['apps', { source: 'attachment', path: longPath }]]);
  const workspace = page.locator('[data-chat="member"] [data-case="only"] .attachment-card');
  await select(workspace.first(), '复制路径');
  await select(workspace.first(), '复制文件内容');
  await page.waitForFunction(() => window.probe.calls.some(call => call[1] === 'export default 42;'));
  await workspace.last().click({ button: 'right' });
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['复制路径', '在 Finder 中显示']);
  await item('在 Finder 中显示').click();
  assert.deepEqual(await calls(), [
    ['copy', '/sample/src/App.tsx'], ['file', '/sample', 'src/App.tsx'], ['copy', 'export default 42;'],
    ['reveal', { source: 'workspace', cwd: '/sample', path: 'docs' }],
  ]);
  await page.evaluate(() => { window.probe.truncate = true; });
  await select(workspace.first(), '复制文件内容');
  await page.getByText('文件内容超出预览范围，请用系统应用打开后复制').first().waitFor();
  assert.deepEqual(await calls(), [['file', '/sample', 'src/App.tsx']], 'never copy a truncated preview');
  console.log('已验证项目经理、成员、聊天空间的附件操作和文件访问范围');
});
