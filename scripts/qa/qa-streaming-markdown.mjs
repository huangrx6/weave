import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('streaming-markdown', async (page, origin) => {
  await page.goto(origin, { timeout: 60000 });
  await page.waitForFunction(() => window.renderReply);
  const code = '```js\nconst total = 42;\n```\n\n';
  const paragraph = '逐项核对退款金额，记录测试结果。'.repeat(4) + '\n\n';
  const update = (text, live) => page.evaluate(([value, streaming]) => window.renderReply(value, streaming), [text, live]);
  await update(code + '开始核对', true);
  const wrap = page.getByRole('button', { name: '代码自动换行' });
  await wrap.click();
  const initial = await wrap.elementHandle();
  assert.equal(await page.locator('code.hljs').count(), 0, 'a warmed highlighter must not process unfinished code');
  const handoff = '```pi-result\n{"done":true}\n```\n\n';
  const text = code + paragraph.repeat(95) + handoff + '核对完成';
  await update(text, true);
  await page.getByText('核对完成', { exact: true }).waitFor();
  await page.getByRole('button', { name: '查看交接数据' }).click();
  const expanded = page.getByRole('button', { name: '收起交接数据' });
  await expanded.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)));
  const sample = () => page.locator('main').evaluate(node => ({
    height: node.offsetHeight,
    roots: node.querySelectorAll('.markdown').length,
    highlighted: !!node.querySelector('code.hljs'),
    wrap: !!node.querySelector('.markdown-code[data-wrap]'),
  }));
  const live = await sample();
  const copied = await page.locator('.markdown').first().evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    node.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
    selection.removeAllRanges();
    return clipboardData.getData('text/plain');
  });
  await update(text, false);
  await page.locator('code.hljs').first().waitFor();
  const settled = await sample();
  console.log({ live, settled });
  assert.equal(await expanded.count(), 1, 'a handoff opened mid-stream should stay open on completion');
  assert.equal(live.highlighted, false, 'defer syntax highlighting throughout streaming');
  assert.equal(live.height, settled.height, 'settling should keep paragraph spacing unchanged');
  assert.equal(live.roots, 1, 'one source selection should span the whole reply');
  assert.equal(copied, text);
  assert.ok(live.wrap && settled.wrap, 'a toggled wrap must survive a long response');
  assert.ok(await initial.evaluate(node => node.isConnected), 'the original code block stays mounted');
  await expanded.click();
  await page.getByRole('button', { name: '查看交接数据' }).waitFor();
});
