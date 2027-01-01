// The standalone renderer keeps both the directory and room draft in memory.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('chat-group-picker', async (page, origin, images) => {
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const settings = page.locator('.agent-roles-settings');
  const library = settings.getByRole('region', { name: 'Bot 列表', exact: true });
  const room = dialog('新建房间');
  const editor = dialog('新建 Bot');
  const tab = name => editor.getByRole('tab', { name, exact: true });
  const name = editor.getByLabel('名称', { exact: true });
  const description = editor.getByLabel('职责描述');
  const instructions = editor.getByRole('textbox', { name: '工作方式', exact: true });
  const wide = { width: 1220, height: 820 };
  const choose = async (field, label) => {
    await editor.getByRole('button', { name: new RegExp('^' + field + '，') }).click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  async function checkEditor(action) {
    await settings.waitFor();
    await editor.locator('.role-profile-layout').waitFor();
    assert.deepEqual(await editor.getByRole('tab').allTextContents(), ['Bot 资料', 'Bot 头像', '性格与偏好', '聊天', '项目执行', '项目权限']);
    assert.equal(await tab('Bot 资料').getAttribute('aria-selected'), 'true');
    await button(action, editor).waitFor();
    await editor.locator('input[name="roleName"]:focus').waitFor();
  }
  async function checkResources(width, height, theme) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await editor.locator('[role="tablist"][aria-orientation="' + (width < 760 ? 'horizontal' : 'vertical') + '"]').waitFor();
    const fields = editor.locator('[data-editor-tab=chat] .role-resources');
    await fields.getByRole('button', { name: /^技能范围，/ }).waitFor();
    const layout = await fields.evaluate(area => {
      const body = area.closest('.dialog-body');
      const widths = [body, area, body.querySelector('.role-profile-nav')].map(node => node.scrollWidth - node.clientWidth);
      const rows = [...area.querySelectorAll('.role-editor-row')].map(row => {
        const title = row.querySelector('h3');
        const text = document.createRange();
        text.selectNodeContents(title);
        const box = title.getBoundingClientRect();
        const control = row.querySelector('.pi-select-trigger').getBoundingClientRect();
        return { title: title.textContent, lines: text.getClientRects().length, left: control.left, right: control.right,
          apart: box.right <= control.left || box.bottom <= control.top };
      });
      return { widths, rows };
    });
    const note = JSON.stringify({ width, height, theme, layout });
    assert.deepEqual(layout.rows.map(row => row.title).sort(), ['聊天提示词方案', '工具方案', '权限方案', 'MCP 服务', '技能'].sort(), note);
    assert.ok(layout.widths.every(value => value <= 1), note);
    for (const row of layout.rows) {
      assert.equal(row.lines, 1, note);
      assert.ok(row.apart, note);
      assert.ok(Math.abs(row.left - layout.rows[0].left) <= 1 && Math.abs(row.right - layout.rows[0].right) <= 1, note);
    }
    if (process.env.WEAVE_QA_SCREEN) images.set('bot-access-' + width, await page.screenshot({ scale: 'css' }));
  }
  const discard = async () => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^放弃/ }).click();
    await editor.waitFor({ state: 'hidden' });
  };

  await page.setViewportSize(wide);
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await button('我的 Bot').click();
  await library.waitFor();
  await settings.getByRole('tab', { name: 'Bot', exact: true, selected: true }).waitFor();
  assert.equal(await dialog('我的 Bot').count(), 0);
  await button('新建 Bot', settings).click();
  await checkEditor('创建并聊天');
  const longName = '这是一个要截断显示的 Bot 名称'.repeat(5);
  await name.fill(longName);
  assert.ok(await editor.locator('.role-profile-summary strong').evaluate(node =>
    node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis'));
  await description.fill('把调研材料整理成周报。');
  await tab('Bot 资料').press('ArrowDown');
  assert.equal(await tab('Bot 头像').getAttribute('aria-selected'), 'true');
  await editor.getByRole('radio', { name: '猫耳', exact: true }).check();
  await page.keyboard.press('Escape');
  await name.waitFor();
  assert.equal(await name.inputValue(), longName);
  await tab('性格与偏好').click();
  await instructions.fill('先检查事实。');
  await tab('聊天').click();
  await checkResources(wide.width, wide.height, 'light');
  await checkResources(720, 640, 'dark');
  await checkResources(360, 650, 'light');
  await tab('聊天').press('ArrowLeft');
  assert.equal(await instructions.inputValue(), '先检查事实。');
  await page.keyboard.press('Escape');
  await button('取消', page.getByRole('alertdialog')).click();
  await tab('Bot 资料').click();
  assert.equal(await name.inputValue(), longName);
  assert.equal(await description.inputValue(), '把调研材料整理成周报。');
  await discard();
  await page.setViewportSize(wide);
  await library.waitFor();
  // Every identity has separate chat and project controls.
  const profile = dialog('编辑 Bot');
  for (const role of ['作者', '校对', '远程']) {
    await button('编辑 ' + role, library).click();
    await profile.locator('.role-profile-layout').waitFor();
    assert.equal(await profile.getByLabel('名称', { exact: true }).isEditable(), true);
    await profile.getByRole('tab', { name: '聊天', exact: true }).waitFor();
    await profile.getByRole('tab', { name: '项目执行' }).waitFor();
    await button('取消', profile).click();
    await library.waitFor();
  }
  await button('关闭设置').click();
  await settings.waitFor({ state: 'hidden' });
  await button('我的 Bot').click();
  await settings.getByLabel('搜索 Bot 或工作空间', { exact: true }).fill('作者');
  assert.equal(await button('编辑 校对', library).count(), 0);
  await button('继续聊天 · 作者', library).click();
  await settings.waitFor({ state: 'hidden' });
  await button('作者的对话').waitFor();

  // Both cancelling and completing a settings visit preserve the room draft.
  await button('新建房间').click();
  const roomName = room.getByLabel('房间名称');
  await roomName.fill('编辑碰头会');
  await button('添加 作者', room).click();
  await button('新建 Bot', room).click();
  await checkEditor('创建并选中');
  assert.equal(await page.locator('dialog.chat-group-picker').count(), 0);
  await name.fill('临时名称');
  await discard();
  await settings.waitFor({ state: 'hidden' });
  assert.equal(await roomName.inputValue(), '编辑碰头会');
  await button('移除 作者', room).waitFor();
  assert.ok(await button('创建房间', room).isDisabled());
  await button('新建 Bot', room).click();
  await checkEditor('创建并选中');
  assert.equal(await name.inputValue(), '');
  await name.fill('周报校稿');
  await description.fill('检查周报中的错别字。');
  await tab('聊天').click();
  await choose('工具方案', '写作工具');
  await choose('权限方案', '操作前确认');
  await choose('技能范围', '仅使用所选');
  await editor.getByRole('checkbox', { name: '整理要点' }).check();
  await choose('MCP 服务范围', '不使用');
  await button('创建并选中', editor).click();
  await settings.waitFor({ state: 'hidden' });
  await button('移除 周报校稿', room).waitFor();
  assert.equal(await roomName.inputValue(), '编辑碰头会');
  await button('创建房间', room).click();
  await room.waitFor({ state: 'hidden' });
  const saved = await page.evaluate(() => {
    const { history, bots } = window.probe;
    const { toolProfileId, permissionProfileId, skills, mcpServers } = bots[0];
    return { members: history[0].group.members.map(row => row.name), title: history[0].title,
      created: bots.filter(row => row.id === 'new-bot').length, toolProfileId, permissionProfileId, skills, mcpServers };
  });
  assert.deepEqual(saved, { members: ['作者', '周报校稿'], title: '编辑碰头会', created: 1,
    toolProfileId: 'writing', permissionProfileId: 'review', skills: ['digest'], mcpServers: [] });
  console.log('Chat Bot editor, resource alignment, keyboard navigation, discard and room draft checks passed.');
});
