import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('project-bot-settings', async (page, origin) => {
  await page.goto(origin, { timeout: 45000 });
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const room = dialog('新建工作空间');
  const name = room.getByLabel('工作空间名称');
  const search = room.getByLabel('搜索 Bot');
  const add = room.getByRole('button', { name: '新建 Bot' });
  const member = label => room.getByRole('checkbox', { name: label, exact: true });
  const editor = dialog('新建 Bot');
  const trigger = page.getByRole('button', { name: '新建工作空间', exact: true });
  await trigger.click();
  await name.fill('项目讨论');
  await member('读者').click();
  await search.fill('读者');
  await add.click();
  await page.getByText('资源暂不可用').waitFor();
  assert.equal(await room.count(), 0);
  assert.equal(await page.evaluate(() => window.probe.cwd), '/source');
  await page.evaluate(() => { window.probe.fail = false; });
  await page.getByRole('button', { name: '重试' }).click();
  await editor.waitFor();
  assert.equal(await page.locator('.agents-roles-toolbar [role=tab]').filter({ hasText: /^Bot$/ }).getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  await add.and(page.locator(':focus')).waitFor();
  assert.equal(await name.inputValue(), '项目讨论');
  assert.equal(await search.inputValue(), '读者');
  assert.equal(await member('读者').getAttribute('aria-checked'), 'true');
  await add.click();
  await editor.locator('input[name=roleName]').fill('编辑');
  await editor.locator('textarea[name=description]').fill('编辑文案');
  // Simulate a window losing compositor frames mid-dismiss after a successful save.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await editor.evaluate(async node => {
    document.documentElement.dataset.reducedMotion = 'false';
    await Promise.allSettled(node.getAnimations({ subtree: true }).map(animation => animation.finished));
    const observer = new MutationObserver(() => {
      if (!node.hasAttribute('data-modal-closing')) return;
      observer.disconnect();
      for (const animation of node.getAnimations({ subtree: true })) {
        if (animation instanceof CSSTransition && animation.transitionProperty === 'opacity') {
          animation.pause();
          window.probe.paused = true;
        }
      }
    });
    observer.observe(node, { attributes: true, attributeFilter: ['data-modal-closing'] });
  });
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await member('编辑').and(page.locator(':focus')).waitFor();
  assert.equal(await page.evaluate(() => window.probe.paused), true);
  assert.equal(await page.evaluate(() => window.probe.saves), 1);
  assert.equal(await name.inputValue(), '项目讨论');
  assert.equal(await search.inputValue(), '');
  for (const label of ['读者', '编辑']) assert.equal(await member(label).getAttribute('aria-checked'), 'true');
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
  console.log('Project Bot settings, workspace selection, retry, cancellation, save and return passed.');
});
