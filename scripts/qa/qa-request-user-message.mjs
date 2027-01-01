// Offline replay of user messages in the request inspector. Set WEAVE_QA_SCREEN=1 for screenshots.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('request-user-message', async (page, origin, images) => {
  await page.setViewportSize({ width: 880, height: 760 });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const inspector = page.locator('.request-inspector');
  await inspector.waitFor({ timeout: 30000 });
  const samples = await page.evaluate(() => window.probe.samples);
  assert.equal(samples.legacy.length, 415, 'Use the full 415-character legacy prompt with an anonymous path');
  const entries = inspector.locator('.request-entry');
  const input = inspector.locator('.request-user-input');
  const toggle = inspector.locator('.request-original-toggle');
  const raw = inspector.locator('.request-original-text');
  const search = inspector.getByRole('textbox', { name: '搜索请求内容' });
  const show = async (scene, theme, width) => {
    await page.setViewportSize({ width, height: 760 });
    await page.evaluate(([scene, theme]) => window.probe.show(scene, theme), [scene, theme]);
    await page.locator(`[data-scene="${scene}"] .request-entry`).first().waitFor();
  };
  const checkLayout = async name => {
    const overflow = await inspector.locator('.request-inspector-list, .request-entry, .request-user-input, .request-original-text')
      .evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
    assert.deepEqual(overflow, [], name);
    if (process.env.WEAVE_QA_SCREEN) {
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      const box = await inspector.boundingBox();
      const last = await entries.last().boundingBox();
      const clip = { ...box, height: Math.min(box.height, Math.ceil(last.y + last.height + 8 - box.y)) };
      images.set(name, await page.screenshot({ clip, animations: 'disabled', scale: 'css' }));
    }
  };
  const checkCopy = async (name, expected) => {
    await inspector.getByRole('button', { name, exact: true }).click();
    assert.equal(await page.evaluate(() => window.probe.copied), expected, name);
  };

  for (const [scene, theme, width, question] of [
    ['legacy', 'dark', 880, '你好啊'],
    ['current', 'light', 360, '核对一下菜单。\n\n保留原来的快捷键。'],
    ['replay', 'dark', 360, '再试一次'],
  ]) {
    await show(scene, theme, width);
    assert.equal(await input.textContent(), question);
    assert.match(await entries.locator('.request-entry-title').innerText(), new RegExp(question.length + ' 字'));
    if (scene !== 'current') assert.match(await entries.innerText(), /不带历史/);
    assert.equal(await entries.locator('.request-original-branch').innerText(), 'pi-team/t9-thread');
    assert.equal(await raw.isVisible(), false);
    assert.doesNotMatch(await entries.innerText(), /team_ask_human|\/worktrees\/|pi-decision/);
    assert.match(await toggle.innerText(), /消息原文/);
    assert.ok((await toggle.innerText()).includes(String(samples[scene].length)));
    await checkLayout(scene);
    await toggle.press('Enter');
    await raw.waitFor();
    assert.equal(await raw.textContent(), samples[scene]);
    await checkLayout(scene + '-expanded');
    await checkCopy('复制消息原文', samples[scene]);
    await toggle.click();
    await raw.waitFor({ state: 'hidden' });
    await checkCopy('复制提问', question);
  }

  await show('history', 'light', 460);
  assert.equal(await entries.count(), 3);
  const previews = await entries.locator('.request-entry-preview').allTextContents();
  assert.deepEqual(previews, ['你好啊', '你好，需要我帮你做什么？', '核对一下菜单。 保留原来的快捷键。']);
  await entries.first().locator('.request-entry-toggle').click();
  assert.equal(await input.textContent(), '你好啊');
  await checkLayout('history');
  await search.fill('Standalone');
  await raw.waitFor();
  assert.equal(await raw.textContent(), samples.legacy);
  await search.fill('快捷键');
  await raw.waitFor({ state: 'hidden' });
  assert.match(await input.innerText(), /保留原来的快捷键/);

  for (const scene of ['pasted', 'marker']) {
    await show(scene, 'dark', 360);
    assert.equal(await toggle.count(), 0);
    assert.equal(await entries.locator('.request-block.is-text').textContent(), samples[scene]);
    await checkCopy('复制用户消息', samples[scene]);
  }
  console.log('PASS 请求快照 · 旧版与新版提问、原文搜索和复制、历史预览、粘贴保真、深浅主题与窄屏');
});
