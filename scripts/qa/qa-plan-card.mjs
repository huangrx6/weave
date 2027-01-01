// WEAVE_QA_SCREEN=1 saves the component comparisons under .qa/.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

async function dragHeight(page, field, delta) {
  const box = await field.boundingBox();
  const x = box.x + box.width - 4;
  const y = box.y + box.height - 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.equal(await field.getAttribute('data-resizing'), '');
  await page.mouse.move(x, y + delta, { steps: 4 });
  await page.mouse.up();
}

async function checkResize(page, card) {
  const left = card.getByLabel('任务说明');
  const right = card.getByLabel('验收条件');
  const a = await left.boundingBox();
  const b = await right.boundingBox();
  assert.equal(a.y, b.y, 'inputs should start at the same height');
  await dragHeight(page, left, 48);
  const taller = await left.boundingBox();
  assert.ok(taller.height > a.height);
  assert.deepEqual(await right.boundingBox(), b, 'the other column moved while dragging the left grip');
  await dragHeight(page, right, 28);
  assert.ok((await right.boundingBox()).height > b.height);
  assert.deepEqual(await left.boundingBox(), taller);
  await dragHeight(page, left, -160);
  assert.deepEqual(await left.boundingBox(), a, 'left input shrank below its initial height');
  await dragHeight(page, right, -160);
  assert.deepEqual(await right.boundingBox(), b, 'right input shrank below its initial height');
  assert.deepEqual(await left.boundingBox(), a);
}

await withConversationRenderer('plan-card', async (page, origin, images) => {
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const single = page.locator('#turn-single');
  const multi = page.locator('#turn-multi');
  await single.waitFor({ timeout: 30000 });
  assert.match(await single.getByRole('group', { name: '批准后加入' }).innerText(), /资料分析员/);
  assert.equal(await multi.locator('.plan-task-line').count(), 2);
  const edit = single.getByRole('button', { name: /^编辑分工/ });
  for (const [theme, width, size] of [['dark', 760, 14], ['light', 340, 14], ['dark', 280, 20]]) {
    await page.setViewportSize({ width: width + 96, height: 2200 });
    await page.evaluate(async ({ theme, width, size }) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.setProperty('--chat-font-size', size + 'px');
      document.querySelector('.t2-chat-feed-inner').style.width = width + 'px';
      await document.fonts.ready;
    }, { theme, width, size });
    async function check(card, mode) {
      await page.mouse.move(0, 0);
      const overflow = await card.evaluate(root => [root, ...root.querySelectorAll(
        '.reply-card-header, .reply-card-footer, .plan-task-line, .plan-task-brief, .plan-task-form, .plan-recruits',
      )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], theme + ' ' + mode + ' overflow: ' + overflow);
      assert.equal((await card.boundingBox()).width, width);
      const reply = page.locator('.conversation-reply').filter({ has: card });
      const text = await reply.locator('.t2-msg-markdown').boundingBox();
      const plan = await card.boundingBox();
      const actions = await reply.locator('.message-actions').boundingBox();
      assert.ok(text.y + text.height <= plan.y && plan.y + plan.height <= actions.y,
        'the plan should sit between the answer and its actions');
      assert.equal(await reply.locator('.message-actions .reply-metrics').count(), 1);
      assert.ok(await card.getByRole('button', { name: '批准并派发' }).isEnabled());
      if (process.env.WEAVE_QA_SCREEN && size === 14) images.set(theme + '-' + mode,
        await reply.screenshot({ scale: 'css', animations: 'disabled' }));
    }
    await single.locator('.plan-task-brief').waitFor();
    assert.match(await single.innerText(), /只读分析/);
    await check(single, 'single');
    await check(multi, 'multi');
    await edit.click();
    await single.locator('.plan-task-form').waitFor();
    assert.ok(await single.locator('.plan-task-title').isEditable());
    await check(single, 'expanded');
    if (width === 760) await checkResize(page, single);
    await edit.click();
  }

  const hint = page.locator('.title-hint:popover-open');
  await multi.getByRole('button', { name: /· 执行者，跨平台/ }).hover();
  await hint.waitFor();
  assert.equal(await hint.textContent(), '跨平台交互验收与代码审查员');
  const title = single.locator('.plan-task-title');
  const longName = '复核桌面控制、会话许可、执行结果与错误恢复路径在不同平台的实现';
  await single.locator('.plan-task-preview').click();
  assert.equal(await edit.getAttribute('aria-expanded'), 'true');
  assert.match(await single.getByLabel('验收条件').inputValue(), /允许列表/);
  await title.fill(longName);
  await edit.click();
  await title.hover();
  await hint.waitFor();
  assert.equal(await hint.textContent(), longName);

  await single.getByRole('button', { name: /· 执行者/ }).click();
  await page.getByRole('option', { name: /^跨平台/ }).click();
  assert.match(await single.getByRole('group', { name: '批准后加入' }).innerText(), /跨平台/);
  await single.getByRole('button', { name: '添加任务' }).click();
  assert.ok(await single.getByLabel('任务 2 名称').evaluate(el => document.activeElement === el));
  assert.ok(await single.getByRole('button', { name: '批准并派发' }).isDisabled());
  assert.ok(await single.locator('.plan-editor-actions').evaluate(footer => footer.scrollWidth <= footer.clientWidth));
  await single.getByRole('button', { name: '撤销方案' }).click();
  await single.getByRole('button', { name: '继续编辑' }).click();
  const reset = single.getByRole('button', { name: '恢复原方案' });
  await reset.click();
  await page.keyboard.press('Escape');
  await reset.waitFor();
  assert.equal(await single.locator('.plan-task').count(), 2);
  await reset.click();
  await single.getByRole('button', { name: '确认恢复' }).click();
  assert.equal(await single.locator('.plan-task').count(), 1);
  assert.equal(await title.inputValue(), '梳理当前项目 Computer Use 实现');

  // Narrow layout with enough initial text to hit the automatic height limit.
  const description = single.getByLabel('任务说明');
  await edit.click();
  await description.fill('核对各平台的执行路径。\n'.repeat(20));
  await edit.click();
  await description.waitFor({ state: 'detached' });
  await edit.click();
  const initial = await description.boundingBox();
  assert.ok(await description.evaluate(el => el.scrollHeight > el.clientHeight));
  await dragHeight(page, description, 42);
  assert.ok((await description.boundingBox()).height > initial.height);
  await dragHeight(page, description, -140);
  assert.deepEqual(await description.boundingBox(), initial);
});
