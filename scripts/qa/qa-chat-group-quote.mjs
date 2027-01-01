import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('chat-group-quote', async (page, origin, images) => {
  const source = page.getByRole('button', { name: '查看原文', exact: true });
  const remove = page.getByRole('button', { name: '取消引用', exact: true });
  const output = page.locator('output');
  for (const [theme, width] of [['light', 900], ['dark', 320]]) {
    await page.setViewportSize({ width, height: 660 });
    await page.goto(origin);
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await remove.waitFor();
    assert.equal(await source.count(), 3);
    assert.equal(await page.locator('[data-chat-request="missing"] button').count(), 0);
    assert.equal(await page.locator('.chat-group-quote-name').first().textContent(), '你');
    assert.equal(await page.locator('[data-chat-request="missing"] .chat-group-quote-name').textContent(), '房间成员');
    assert.match(await source.nth(1).ariaSnapshot(), /周报编辑/);
    assert.ok(await remove.evaluate(button => {
      const quote = button.closest('.chat-group-quote');
      const source = quote.querySelector('.chat-group-quote-source');
      const text = quote.querySelector('.chat-group-quote-text');
      const clear = getComputedStyle(button).backgroundColor;
      return getComputedStyle(quote).backgroundColor !== clear && getComputedStyle(source).backgroundColor === clear &&
        source.getBoundingClientRect().right <= button.getBoundingClientRect().left &&
        text.clientHeight <= parseFloat(getComputedStyle(text).lineHeight) + 1;
    }), 'The draft has one compact preview and a separate close target on the same surface');
    const sizes = await page.locator('.chat-group-quote').evaluateAll(rows => rows.map(box => {
      const preview = box.querySelector('.chat-group-quote-text');
      const line = parseFloat(getComputedStyle(preview).lineHeight);
      return { width: box.clientWidth, scroll: box.scrollWidth, right: box.getBoundingClientRect().right,
        height: preview.clientHeight, line };
    }));
    for (const row of sizes) {
      assert.ok(row.scroll <= row.width && row.right <= width, JSON.stringify(row));
      assert.ok(row.height > 0 && row.height <= 2 * row.line + 1, JSON.stringify(row));
    }
    await page.keyboard.press('Tab');
    assert.ok(await source.first().evaluate(node => node.matches(':focus-visible')));
    await page.keyboard.press('Enter');
    assert.equal(await output.textContent(), 'first');
    await source.nth(1).click();
    assert.equal(await output.textContent(), 'second');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    assert.equal(await output.textContent(), 'draft');
    await page.keyboard.press('Tab');
    assert.ok(await remove.evaluate(node => node.matches(':focus-visible')));
    if (process.env.WEAVE_QA_SCREEN) images.set(theme, await page.screenshot({ scale: 'css' }));
    await page.keyboard.press('Enter');
    await remove.waitFor({ state: 'hidden' });
    assert.equal(await source.count(), 2);
    assert.equal(await page.locator('.composer-editor').textContent(), '请进一步说明。');
  }
  console.log('Group quote preview, targeting, keyboard controls, removal and narrow layout passed.');
});
