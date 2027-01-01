// Exercise the sidebar independently of any menu or previously opened picker.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('chat-group-picker', async (page, origin) => {
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const sidebar = page.locator('.studio-sidebar');
  const room = button('房间', sidebar);
  const add = button('新建房间', sidebar);
  const picker = page.getByRole('dialog', { name: '新建房间', exact: true });
  const title = picker.getByLabel('房间名称', { exact: true });
  const emptyPicker = async () => {
    await picker.waitFor();
    assert.equal(await title.inputValue(), '');
    assert.equal(await picker.getByRole('button', { name: /^移除 / }).count(), 0);
    assert.ok(await button('创建房间', picker).isDisabled());
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    assert.ok(await add.evaluate(element => element === document.activeElement));
  };
  await page.goto(origin, { timeout: 30000 });
  await page.evaluate(() => {
    window.probe.history.push(
      { id: 'short', title: '短时间', updatedAt: Date.now() - 8 * 3600000 },
      { id: 'long', title: '长标题'.repeat(20), updatedAt: Date.now() - 35 * 60000 },
    );
  });
  await add.click();
  await emptyPicker();
  await title.fill('小组讨论');
  await button('添加 校对', picker).click();
  await button('添加 作者', picker).click();
  await button('创建房间', picker).click();
  await picker.waitFor({ state: 'hidden' });
  const current = sidebar.locator('[aria-current="page"]').filter({ hasText: '小组讨论' });
  await current.waitFor();
  await button('作者', sidebar).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '与此 Bot 新建房间' }).click();
  await button('移除 作者', picker).waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  const measure = () => add.evaluate(element => {
    const section = element.closest('section');
    const heading = section.getBoundingClientRect();
    const glyph = element.querySelector('svg').getBoundingClientRect();
    const meta = section.querySelector('.session-meta').getBoundingClientRect();
    const x = glyph.x + glyph.width / 2;
    const y = glyph.y + glyph.height / 2;
    return {
      x, y, right: heading.right, center: meta.x + meta.width / 2,
      visible: element.contains(document.elementFromPoint(x, y)),
    };
  });
  const background = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
  const headers = sidebar.locator('.chat-nav-header');
  await sidebar.getByText('8h', { exact: true }).waitFor();
  for (const [width, theme, collapsed] of [[340, 'light', false], [192, 'dark', true]]) {
    await sidebar.evaluate((node, width) => { node.style.width = width + 'px'; }, width);
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const edges = await sidebar.evaluate(node => {
      const text = document.createRange();
      text.selectNodeContents(node.querySelector('.chat-nav-header .chat-space-manage'));
      const icons = [...node.querySelectorAll('.chat-nav-header > button svg')];
      const times = [...node.querySelectorAll('.session-time')];
      return [text.getBoundingClientRect().right, ...[...icons, ...times].map(el => el.getBoundingClientRect().right)];
    });
    assert.equal(edges.length, 5);
    assert.ok(Math.max(...edges) - Math.min(...edges) <= 0.5, 'Align management, icons and times: ' + edges);
    const toggles = collapsed ? await headers.locator('.chat-nav-toggle').all() : [];
    for (const toggle of toggles) await toggle.click();
    for (const name of ['我的 Bot', '新建房间', '新聊天']) {
      const action = button(name, sidebar);
      const header = headers.filter({ has: button(name) });
      const toggle = header.locator('.chat-nav-toggle');
      assert.equal(await toggle.getAttribute('aria-expanded'), String(!collapsed));
      await toggle.hover();
      const fill = await background(header);
      assert.notEqual(fill, 'rgba(0, 0, 0, 0)', name + ' should highlight the whole heading');
      await action.hover();
      assert.equal(await background(header), fill, name + ' should keep the same row highlight');
      for (const target of [toggle, action]) {
        assert.equal(await background(target), 'rgba(0, 0, 0, 0)', name + ' must not paint a second background');
      }
    }
    for (const toggle of toggles) await toggle.click();
    await add.scrollIntoViewIfNeeded();
    const metrics = await measure();
    assert.ok(metrics.visible);
    assert.equal(metrics.x, metrics.center, 'Align the plus with the room count');
    assert.ok(metrics.right - metrics.x <= 15, 'Keep the action at the trailing edge');
    await page.mouse.click(metrics.x, metrics.y);
    await emptyPicker();
    await close();
    await current.waitFor();
    await room.click();
    assert.equal(await room.getAttribute('aria-expanded'), 'false');
    await add.scrollIntoViewIfNeeded();
    const box = await add.boundingBox();
    await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
    await emptyPicker();
    await close();
    assert.equal(await room.getAttribute('aria-expanded'), 'false');
    await room.click();
  }
  // With a long contact list the room heading can be at the very bottom of
  // the visible rail. The new room still needs to be visible after creation.
  await page.evaluate(() => {
    const { bots, disableBot } = window.probe;
    for (let i = 0; i < 28; i++) {
      bots.push({ ...bots[1], id: 'bot-' + i, name: '作者 ' + i });
    }
    disableBot('6');
  });
  await button('作者 27', sidebar).waitFor();
  await room.click();
  await room.press('Tab');
  assert.ok(await add.evaluate(node => document.activeElement === node));
  await page.keyboard.press('Enter');
  await emptyPicker();
  await title.fill('收起时新建');
  await button('添加 作者', picker).click();
  await button('添加 读者', picker).click();
  await button('创建房间', picker).click();
  const created = sidebar.locator('[aria-current="page"]').filter({ hasText: '收起时新建' });
  await created.waitFor();
  assert.equal(await room.getAttribute('aria-expanded'), 'true');
  assert.ok(await created.evaluate(node => {
    const box = node.getBoundingClientRect();
    const viewport = node.closest('.chat-nav-list').getBoundingClientRect();
    return box.top >= viewport.top && box.bottom <= viewport.bottom;
  }), 'The new room must be visible even with a long contact list');
  console.log('Sidebar room creation, active room, cancellation and collapsed section passed.');
});
