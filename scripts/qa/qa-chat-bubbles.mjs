import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

await withConversationRenderer('temporary-chat', async (page, origin, images) => {
  // Keep clipboard checks inside this isolated renderer.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('.temporary-question').waitFor();
  const feed = page.locator('.temporary-scroll');
  const dock = page.locator('.temporary-composer-dock');
  const answer = feed.locator('.assistant-response').first();
  const user = feed.locator('.user-bubble').first();
  const actions = feed.locator('.assistant-turn .message-actions').first();
  const actionVisible = visible => actions.evaluate(async (el, expected) => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    return getComputedStyle(el).opacity === (expected ? '1' : '0');
  }, visible);
  const capture = async name => {
    if (process.env.WEAVE_QA_SCREEN) images.set(name, await feed.screenshot({ scale: 'css' }));
  };
  const bounds = bubble => bubble.evaluate(el => {
    const bar = el.closest('.message.user, .assistant-turn').querySelector('.message-actions');
    const box = el.getBoundingClientRect();
    const tools = bar.getBoundingClientRect();
    return {
      inline: tools.bottom === box.bottom && (tools.left >= box.right || tools.right <= box.left),
      below: tools.top >= box.bottom,
      width: box.width,
      icon: bar.querySelector('button svg').getBoundingClientRect().width,
      button: bar.querySelector('button').getBoundingClientRect().width,
    };
  });
  for (const [theme, id] of [['dark', 'group-0'], ['light', 'rich-replies']]) {
    await page.setViewportSize({ width: 960, height: 910 });
    await page.evaluate(({ theme, id }) => {
      document.documentElement.dataset.theme = theme;
      window.probe.open(id);
    }, { theme, id });
    const rich = id === 'rich-replies';
    await feed.locator(rich ? '.markdown-code' : '.group-speaker').first().waitFor();
    const thought = feed.getByRole('button', { name: '思考过程' });
    await thought.click();
    await feed.getByText(rich ? '核对建议的数量。' : '模型未提供思考正文。').waitFor();
    await thought.click();
    assert.equal(await feed.locator('.chat-reply-thought:visible').count(), 0);
    if (!rich) {
      const roster = page.locator('.chat-space-header .room-roster');
      await roster.waitFor();
      assert.equal(await roster.locator('.room-member:visible').count(), 2);
      if (process.env.WEAVE_QA_SCREEN) images.set('header', await page.locator('.spatial-header').screenshot({ scale: 'css' }));
      assert.equal(await user.locator('.is-mention').count(), 2);
      assert.equal(await user.locator('.user-text').innerText(), '核对本周建议');
      const single = feed.locator('.user-bubble').last();
      assert.equal(await single.locator('.is-mention').innerText(), '@周报编辑');
      const offsets = await single.evaluate(node => {
        const textTop = selector => {
          const range = document.createRange();
          range.selectNodeContents(node.querySelector(selector));
          return range.getBoundingClientRect().top;
        };
        const root = document.documentElement.style;
        const original = root.getPropertyValue('--chat-font-size');
        const measurements = [13, 14, 16, 18].map(size => {
          root.setProperty('--chat-font-size', size + 'px');
          return { size: parseFloat(getComputedStyle(node).fontSize), delta: textTop('.ref-chip-label') - textTop('.user-text') };
        });
        root.setProperty('--chat-font-size', original);
        return measurements;
      });
      assert.deepEqual(offsets.map(item => item.size), [13, 14, 16, 18]);
      assert.ok(offsets.every(item => Math.abs(item.delta) < 1), JSON.stringify(offsets));
      const more = actions.getByRole('button', { name: '更多回答操作' });
      const choose = name => page.getByRole('menuitem', { name, exact: true }).click();
      await answer.hover();
      assert.deepEqual(await actions.locator('button').evaluateAll(nodes => nodes.map(node => node.ariaLabel)),
        ['复制回答', '引用回复', '更多回答操作']);
      await more.click();
      await choose('复制为 Markdown');
      assert.match(await page.evaluate(() => window.copied), /\*\*12\*\*.*hidden-note/);
      await answer.hover();
      await more.click();
      await choose('复制为纯文本');
      assert.equal(await page.evaluate(() => window.copied), '本周收到 12 条建议，见详情。待定 2 条。');
      await user.hover();
      const userMore = feed.getByRole('button', { name: '更多消息操作' }).first();
      await userMore.click();
      assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['引用到新聊天', '在项目中继续']);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.ariaLabel === '更多消息操作');
      await userMore.click();
      await choose('在项目中继续');
      assert.deepEqual(await page.evaluate(() => window.probe.excerpt), { target: 'project', text: '核对本周建议' });
    } else {
      assert.equal(await feed.locator('.is-mention').count(), 0);
      assert.equal(await page.locator('.room-roster').count(), 0);
      await user.hover();
      const tools = feed.locator('.message.user .message-actions').first();
      assert.deepEqual(await tools.locator('button').evaluateAll(nodes => nodes.map(node => node.ariaLabel)),
        ['复制消息', '更多消息操作']);
      await tools.getByRole('button', { name: '更多消息操作' }).click();
      await page.getByRole('menuitem', { name: '引用到新聊天' }).waitFor();
      assert.equal(await page.getByRole('menuitem', { name: '记住这条消息' }).count(), 0);
      await page.keyboard.press('Escape');
    }
    await user.hover();
    await capture(theme + '-question');
    assert.ok(await actionVisible(false));
    const before = await answer.boundingBox();
    await answer.hover();
    assert.ok(await actionVisible(true));
    assert.deepEqual(await answer.boundingBox(), before);
    await capture(theme);
    await user.hover();
    await actions.getByRole('button').first().focus();
    await page.keyboard.press('Tab');
    assert.ok(await actionVisible(true));
    assert.ok(await actions.locator(':focus-visible').count());
    await page.keyboard.press('Escape');
    for (const bubble of [answer, user]) {
      const layout = await bounds(bubble);
      assert.ok(layout.inline && layout.button >= 24 && layout.icon < 14, JSON.stringify(layout));
    }
    if (rich) {
      const richBubble = feed.locator('.assistant-response').last();
      assert.ok((await bounds(richBubble)).below);
      const style = node => {
        const css = getComputedStyle(node);
        return [css.backgroundColor, css.borderTopWidth, css.borderTopLeftRadius, css.paddingLeft];
      };
      await user.hover();
      assert.deepEqual(await richBubble.evaluate(style), await answer.evaluate(style));
      assert.equal((await richBubble.evaluate(style))[1], '1px');
    }
    for (const width of [640, 480, 320]) {
      await page.setViewportSize({ width, height: 820 });
      assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth + 1), theme + ' ' + width);
      if (width < 640) {
        assert.ok((await bounds(answer)).below);
        assert.ok((await bounds(user)).below);
      }
    }
    if (!rich) {
      assert.ok(await page.locator('.room-manage').isVisible());
      await answer.hover();
      await actions.getByRole('button', { name: '更多回答操作' }).click();
      const menu = page.getByRole('menu');
      const rect = await menu.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= 320 && rect.y >= 0 && rect.y + rect.height <= 820);
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('.chat-space-header').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    }
    await capture(theme + '-narrow');
    if (!rich) {
      await page.setViewportSize({ width: 960, height: 820 });
      const composer = page.locator('.temporary-composer');
      const editor = composer.getByRole('textbox', { name: '聊天消息' });
      const initialHeight = (await composer.boundingBox()).height;
      await editor.fill('@周报编辑 你好');
      const person = composer.getByRole('button', { name: '取消点名 周报编辑' });
      await person.waitFor();
      assert.equal(await editor.innerText(), '你好');
      const chip = await person.boundingBox();
      assert.equal((await composer.boundingBox()).height, initialHeight);
      const input = await editor.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const { x, y, height } = range.getBoundingClientRect();
        return { x, y, height };
      });
      assert.ok(Math.abs(chip.y + chip.height / 2 - input.y - input.height / 2) < 3 && chip.x + chip.width <= input.x, JSON.stringify({ chip, input }));
      const sent = feed.locator('.user-bubble').last();
      const colors = el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor];
      for (const mode of ['dark', 'light']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, mode);
        assert.deepEqual(await person.evaluate(colors), await sent.locator('.is-mention').evaluate(colors));
        if (process.env.WEAVE_QA_SCREEN) {
          images.set(mode + '-mention', await sent.screenshot({ scale: 'css' }));
          images.set(mode + '-composer', await composer.screenshot({ scale: 'css' }));
        }
      }
      await person.click();
      assert.equal(await editor.innerText(), '你好');
      const tasks = page.locator('.room-roster .room-work');
      assert.equal(await tasks.count(), 0);
      await page.evaluate(() => window.probe.roomProgress());
      await tasks.press('Enter');
      await page.getByRole('menuitem').filter({ hasText: '核对复现步骤' }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('menu', { name: '本轮任务' }).waitFor({ state: 'hidden' });
      const progress = dock.locator('.room-progress-trigger');
      await progress.waitFor();
      await feed.locator('.markdown button.is-mention').last().waitFor();
      assert.equal(await feed.locator('.room-reply-model').first().innerText(), '示例模型');
      assert.match(await progress.innerText(), /2\/3/);
      if (process.env.WEAVE_QA_SCREEN) {
        await page.locator('.pi-toast').first().waitFor({ state: 'hidden', timeout: 10000 });
      }
      await progress.click();
      const steps = dock.locator('.room-progress-details');
      assert.deepEqual(await steps.locator('.room-progress-name + span').allTextContents(), ['已回复', '正在回复', '等待发言']);
      const source = steps.getByRole('button', { name: /^查看第 1 条回复/ });
      assert.equal(await steps.getByRole('button').count(), 1);
      await progress.press('Tab');
      assert.ok(await source.evaluate(node => document.activeElement === node));
      await source.press('Escape');
      assert.ok(await progress.evaluate(node => document.activeElement === node && node.ariaExpanded === 'false'));
      await progress.press('Enter');
      await source.hover();
      await page.mouse.move(0, 0);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        if (process.env.WEAVE_QA_SCREEN) {
          images.set('room-' + theme, await page.locator('.temporary-chat').screenshot({ scale: 'css' }));
        }
      }
      assert.equal(await feed.locator('.markdown button.is-mention').count(), 2);
      await editor.fill('你好');
      await source.click();
      await feed.locator('.guide-highlight').filter({ hasText: '本周收到' }).waitFor();
      assert.equal(await editor.innerText(), '你好');
      assert.equal(await progress.getAttribute('aria-expanded'), 'false');
      await feed.locator('.markdown button.is-mention').first().press('Enter');
      await composer.getByRole('button', { name: '取消点名 资料研究' }).waitFor();
      assert.equal(await editor.innerText(), '你好');
      assert.ok(await editor.evaluate(node => document.activeElement === node));
      await page.evaluate(() => window.probe.replyPhase('done'));
    }
  }
  await page.setViewportSize({ width: 960, height: 820 });
  await page.evaluate(async () => {
    window.probe.prepareReplyNotes();
    await window.piApi.teamSaveBot({ name: '周报助手' });
    window.probe.open('weekly');
  });
  const heading = feed.locator('.assistant-turn-head');
  const receipt = heading.getByRole('button', { name: '本次提供了 1 条记忆' });
  const pending = heading.getByRole('button', { name: '1 条记忆建议待确认' });
  const thought = heading.getByRole('button', { name: '思考过程' });
  await receipt.waitFor();
  await pending.waitFor();
  assert.doesNotMatch(await feed.innerText(), /Review the weekly notes/);
  const centers = await heading.locator(':is(.chat-reply-author,.chat-reply-note)').evaluateAll(items =>
    items.map(el => { const { y, height } = el.getBoundingClientRect(); return y + height / 2; }));
  assert.equal(centers.length, 4);
  assert.ok(Math.max(...centers) - Math.min(...centers) < 1);
  await capture('notes');
  const before = await answer.boundingBox();
  await thought.focus();
  await page.keyboard.press('Enter');
  await feed.getByText('Review the weekly notes.').waitFor();
  await capture('notes-open');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !document.querySelector('.chat-reply-thought .narrative-thought-md'));
  assert.deepEqual(await answer.boundingBox(), before);
  await page.keyboard.press('Tab');
  assert.ok(await receipt.evaluate(el => el === document.activeElement));
  await receipt.click();
  await page.getByText('周报先列本周小结。', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.chat-memory-body').waitFor({ state: 'hidden' });
  await pending.click();
  await page.getByText('同时列出下周计划。', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.chat-memory-body').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 320, height: 820 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await user.hover();
  assert.equal(await receipt.innerText(), '1');
  assert.equal(await pending.innerText(), '1');
  assert.ok(await heading.evaluate(el => el.clientHeight === el.querySelector('.chat-reply-note').offsetHeight));
  assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await capture('notes-narrow');
  const status = dock.locator('.narrative-live-status');
  let sharedStyle;
  const composer = page.locator('.temporary-composer');
  const phase = async name => {
    await page.evaluate(phase => window.probe.replyPhase(phase), name);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await feed.locator('.narrative-live-status').count(), 0);
    assert.equal(await status.count(), name === 'done' ? 0 : 1);
    if (name !== 'done') {
      assert.ok(await status.isVisible());
      // The room's avatar and label share a single control aligned to the composer.
      const bar = await dock.locator('.room-progress-trigger, .composer-reply-progress > .narrative-live-status').boundingBox();
      const input = await composer.boundingBox();
      const gap = input.y - bar.y - bar.height;
      assert.ok(Math.abs(bar.x - input.x) < 1 && gap >= 0 && gap <= 8, JSON.stringify({ bar, input }));
      assert.ok(await dock.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
  };
  for (const [id, width, theme] of [['weekly', 960, 'dark'], ['group-0', 320, 'light'], ['rich-replies', 680, 'dark']]) {
    await page.setViewportSize({ width, height: 620 });
    await page.evaluate(({ id, theme }) => {
      document.documentElement.dataset.theme = theme;
      if (id !== window.probe.activeId) window.probe.open(id);
    }, { id, theme });
    await page.waitForFunction(id => window.probe.activeId === id, id);
    await phase('wait');
    const room = id === 'group-0';
    const row = dock.locator('.composer-reply-progress:has(+ .temporary-composer)');
    assert.equal(await row.count(), 1);
    const indicator = await status.elementHandle();
    const style = await status.evaluate(el => {
      const css = getComputedStyle(el);
      return [css.fontSize, css.fontWeight, css.gap, el.offsetHeight,
        getComputedStyle(el.querySelector('.narrative-live-duration')).fontSize];
    });
    sharedStyle ??= style;
    assert.deepEqual(style, sharedStyle, 'Shared progress typography, spacing and height');
    assert.match(await status.innerText(), /正在思考/);
    const y = (await composer.boundingBox()).y;
    const fixedY = (await status.boundingBox()).y;
    await phase('thinking');
    assert.match(await status.innerText(), /正在思考/);
    assert.equal(await feed.getByRole('button', { name: '思考过程' }).count(), 1);
    assert.equal(await feed.locator('.assistant-turn.is-live').count(), 1);
    if (room) {
      const trigger = dock.locator('.room-progress-trigger');
      await trigger.press('Enter');
      await dock.locator('.room-progress-details').getByText('正在思考', { exact: true }).waitFor();
      assert.ok(await feed.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    await phase('text');
    assert.ok(await status.evaluate((el, original) => el === original, indicator), 'Keep the same timer during the reply');
    assert.ok(await feed.locator('.assistant-turn.is-live .assistant-response').isVisible());
    assert.equal((await status.boundingBox()).y, fixedY, 'Expanding room details keeps the trigger in place');
    assert.equal((await composer.boundingBox()).y, y);
    if (process.env.WEAVE_QA_SCREEN) images.set('live-' + id, await page.screenshot({ scale: 'css' }));
    if (room) {
      await dock.locator('.room-progress-details').getByText('正在回复', { exact: true }).waitFor();
      await dock.locator('.room-progress-trigger').press('Escape');
      assert.equal(await dock.locator('.room-progress-trigger').getAttribute('aria-expanded'), 'false');
    }
    assert.match(await status.innerText(), /正在回复/);
    await phase('long');
    await page.waitForFunction(() => {
      const el = document.querySelector('.temporary-scroll');
      return el.scrollHeight > el.clientHeight && el.scrollTop > 0;
    });
    await feed.evaluate(el => { el.scrollTop = 0; });
    await page.waitForFunction(() => document.querySelector('.temporary-scroll').scrollTop === 0);
    assert.equal((await status.boundingBox()).y, fixedY, 'Progress stays above the input while reading older messages');
    if (room) {
      await phase('next');
      assert.match(await status.innerText(), /正在查看是否需要补充/);
      assert.ok(await status.evaluate((el, original) => el === original, indicator));
      assert.equal(await feed.locator('.assistant-turn.is-live').count(), 0);
      await phase('review');
      assert.match(await status.innerText(), /正在独立核对/);
      const trigger = dock.locator('.room-progress-trigger');
      await trigger.press('Enter');
      assert.equal(await dock.locator('.room-progress-details').getByText('正在独立核对', { exact: true }).count(), 2);
      await trigger.press('Escape');
      await phase('summary');
      assert.match(await status.innerText(), /正在汇总结论/);
      assert.equal(await feed.getByText('本轮结论', { exact: true }).count(), 1);
      await phase('disputed');
      const conflict = feed.getByText('本轮结论 · 成员判断有分歧', { exact: true });
      assert.ok(await conflict.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
      assert.ok(await status.evaluate((el, original) => el === original, indicator));
    }
    await phase('done');
    assert.equal((await composer.boundingBox()).y, y);
  }
  console.log('Chat bubbles, reply status placement, thought disclosure, memory receipts, suggestions and actions passed.');
});
