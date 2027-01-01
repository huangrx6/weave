// WEAVE_QA_SCREEN=1 saves light/dark and narrow/wide comparison views under .qa/.
import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

async function checkLayout(page, mode) {
  // A toggle under the pointer has a deliberate hover border.
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const feed = page.locator('.temporary-scroll');
  const cards = await feed.locator('.reply-card').evaluateAll(nodes => nodes.map(card => {
    const bar = card.querySelector('.reply-card-bar');
    const title = bar.querySelector('.reply-card-title');
    const mark = bar.querySelector('.reply-card-icon');
    const icon = mark.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const style = getComputedStyle(card);
    // The same card can fill a bubble, an indented assistant lane or the
    // project reply. Check the content edges of its actual container.
    const lane = card.closest('.assistant-response, .conversation-reply-body');
    const rect = lane.getBoundingClientRect();
    const inset = getComputedStyle(lane);
    const start = rect.left + parseFloat(inset.paddingLeft) + parseFloat(inset.borderLeftWidth);
    const end = rect.right - parseFloat(inset.paddingRight) - parseFloat(inset.borderRightWidth);
    const parts = card.querySelectorAll('.file-change-item, .reply-card-meta, ' +
      '.reply-card-actions, .reply-card-action, .reply-card-footer');
    const clipped = [card, bar, title, ...parts]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    const actions = bar.querySelector('.reply-card-actions')?.getBoundingClientRect();
    const label = title.getBoundingClientRect();
    const overlaps = actions && label.bottom > actions.top && label.top < actions.bottom && label.right > actions.left;
    return {
      title: title.innerText, clipped, overlaps, left: box.left, right: box.right, start, end,
      decoration: [style.backgroundImage, style.boxShadow, getComputedStyle(bar, '::before').content,
        getComputedStyle(mark, '::before').content],
      height: bar.getBoundingClientRect().height, x: label.left - box.left, icon: [icon.left - box.left, icon.width, icon.height],
      surface: [style.backgroundColor, style.borderRadius, style.borderColor], color: getComputedStyle(title).color,
    };
  }));
  const evidence = mode + ' ' + JSON.stringify(cards);
  assert.equal(cards.length, 5, evidence);
  assert.equal(await feed.getByText(/已更新任务计划/).count(), 0);
  assert.deepEqual(cards.slice(0, 2).map(card => card.title.trim()), ['交接数据', '任务已完成']);
  assert.equal(cards[0].height, cards[1].height, evidence);
  for (const card of cards) {
    assert.deepEqual(card.decoration, ['none', 'none', 'none', 'none'], evidence);
    assert.ok(card.left >= 0 && card.right <= page.viewportSize().width && card.height >= 56, evidence);
    assert.ok(!card.clipped.length && !card.overlaps, evidence);
    assert.deepEqual(card.icon, cards[0].icon, evidence);
    assert.deepEqual(card.surface, cards[0].surface, evidence);
    assert.equal(card.x, cards[0].x, evidence);
    assert.ok(Math.abs(card.left - card.start) < 1, evidence);
    assert.ok(Math.abs(card.right - card.end) < 1, evidence);
  }
  assert.equal(await feed.evaluate(el => el.scrollWidth > el.clientWidth + 1), false, evidence);
  return [cards[0].surface[0], cards[0].color];
}

async function capture(page, images, name, first, last = first) {
  const top = await page.locator(first).boundingBox();
  const bottom = await page.locator(last).boundingBox();
  assert.ok(top.y >= 0 && bottom.y + bottom.height <= page.viewportSize().height, name + ' extends beyond the viewport');
  if (!process.env.WEAVE_QA_SCREEN) return;
  images.set(name, await page.screenshot({ scale: 'css', animations: 'disabled',
    clip: { x: top.x - 16, y: top.y - 8, width: top.width + 32, height: bottom.y + bottom.height - top.y + 16 } }));
}

async function checkBatchWidth(card, mode) {
  const overflow = await card.evaluate(root => {
    const cells = root.querySelectorAll('.reply-card-header, .thread-batch-task, .thread-batch-merge, ' +
      '.thread-batch-proposal, .thread-batch-review-log, .thread-reports, .thread-report-row, .thread-review, .reply-card-footer');
    return [root, ...cells].filter(el => {
      const box = el.getBoundingClientRect();
      return box.width && (box.left < 0 || box.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1);
    }).map(el => ({ className: el.className, content: el.scrollWidth, available: el.clientWidth }));
  });
  assert.deepEqual(overflow, [], mode + ' batch overflow');
}

async function checkProjectBatch(page, images, mode, state) {
  const merged = state === 'merged';
  const pending = state === 'pending' || state === 'rework';
  const rework = state === 'rework' || merged;
  const card = page.locator('.thread-batch-card');
  await card.waitFor();
  const entries = page.locator('.t2-chat-feed-inner > *');
  assert.deepEqual(await entries.evaluateAll(nodes => nodes.map(node => node.id)),
    ['turn-dispatch', 'turn-summary'], mode + ' one card before final summary');
  const gaps = await entries.evaluateAll(nodes => nodes.slice(1).map((node, i) =>
    node.getBoundingClientRect().top - nodes[i].getBoundingClientRect().bottom));
  assert.ok(gaps.every(gap => gap > 0 && gap <= 36), mode + ' unexpected gaps ' + gaps);
  const authors = page.locator('.t2-msg-agent-head:visible strong');
  const current = [merged ? '项目经理 · 第 2 批合并前汇总' : '项目经理 · 第 2 批汇总'];
  assert.deepEqual(await authors.allInnerTexts(), current);
  assert.equal(await page.locator('#turn-summary .t2-msg-markdown p').first().innerText(),
    merged ? '运费已从优惠门槛中排除，边界测试通过。' : '两份反例均成立，需要修复后再上线。');
  assert.equal(await card.locator('.reply-card').count(), 0);
  const content = await card.innerText();
  assert.match(content, /团队协作 · 第 2 批/);
  assert.equal(content.split(merged ? '已合入' : pending ? '待验收' : '已验收通过').length, 2, mode + ' one batch status');
  assert.doesNotMatch(content, /历史任务|分工计划已提交|两份反例/);
  assert.deepEqual(await card.locator('.thread-batch-owner').allInnerTexts(), ['DevCheck', 'SpecCheck']);
  assert.deepEqual(await card.locator('.thread-batch-title').allInnerTexts(), merged
    ? ['修复运费误计入优惠门槛', '复核门槛与运费的边界测试'] : ['独立构造误减反例（限一行）', '独立构造漏减反例（限一行）']);
  const merge = card.locator('.thread-batch-merge');
  assert.equal(await merge.count(), merged ? 1 : 0);
  if (merged) {
    const bubble = page.locator('#turn-summary .t2-msg-agent-body > .t2-msg-markdown');
    const toggle = bubble.locator('.user-text-toggle');
    await toggle.waitFor();
    const preview = bubble.locator('.user-text-viewport');
    assert.ok(await preview.evaluate(el => Math.abs(el.clientHeight - el.querySelector('p').getBoundingClientRect().height) <= 1));
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(await merge.isVisible());
    assert.equal(await merge.getAttribute('id'), 'turn-merge');
    assert.match(await merge.innerText(), /已合入\s*release\/checkout-shipping-discount/);
    assert.equal(await card.locator('.thread-batch-task[data-state="done"]').count(), 2);
    assert.equal(await card.locator('.thread-batch-task').last().getAttribute('data-linked'), 'true');
  }
  const review = card.locator('.thread-review[data-review-state="pending"]');
  assert.equal(await page.locator('.thread-review').count(), pending ? 1 : 0);
  if (pending) {
    assert.equal(await review.getAttribute('data-review-event'), 'summary');
    assert.deepEqual(await review.locator('button').allInnerTexts(), ['结束任务', '退回修改', '验收通过']);
  }
  const reports = card.locator('.thread-report-row');
  assert.equal(await reports.first().isVisible(), false);
  const name = 'batch-' + state + '-' + mode;
  await checkBatchWidth(card, name);
  await capture(page, images, name, '#turn-dispatch', '#turn-summary');
  await card.locator('.thread-batch-task').first().click();
  const toggle = card.locator('.thread-reports > summary');
  await toggle.press('Enter');
  await reports.first().waitFor();
  await toggle.blur();
  assert.equal(await card.locator('.thread-report-row:not([data-history])').count(), 2);
  assert.equal(await card.locator('.thread-report-row[data-history=true]').count(), merged ? 2 : rework ? 1 : 0);
  const proposal = card.locator('.thread-batch-proposal #turn-proposal .t2-msg-markdown');
  assert.equal(await proposal.isVisible(), false);
  await card.locator('.thread-batch-proposal > summary').click();
  assert.ok(await proposal.isVisible());
  assert.equal(await proposal.innerText(), '分工计划已提交审批，等你批准后再派发。');
  const assignments = card.locator('.t2-plan-nodes');
  assert.equal(await assignments.locator(':scope > li').count(), 2);
  assert.match(await assignments.innerText(), /DevCheck[\s\S]*SpecCheck/);
  assert.doesNotMatch(await assignments.textContent(), /opaque-preset-id/);
  await checkBatchWidth(card, name + '-expanded');
  await capture(page, images, name + '-expanded', '#turn-dispatch', '#turn-summary');
  await card.locator('#turn-receipt-SpecCheck .thread-report-row').click();
  const opened = ['task-DevCheck', 'SpecCheck/answer-SpecCheck'];
  if (rework) {
    await card.locator('.thread-batch-review-log > summary').click();
    assert.deepEqual(await authors.allInnerTexts(), ['项目经理', '项目经理 · 第 2 批汇总（已退回）', ...current]);
    const returned = card.locator('.thread-batch-review-log');
    assert.equal(await returned.locator('#turn-first-summary .t2-msg-markdown').innerText(), '误减案例还需要补充明细。');
    const history = await returned.innerText();
    assert.match(history, /退回原因与原汇总/);
    assert.match(history, /缺少运费金额。/);
    assert.match(history, /请在一行内列出明细。/);
    if (merged) {
      assert.match(history, /请重新验证上游修改。/);
      assert.equal(await card.locator('.thread-batch-delivery').innerText(), '已验收通过 · 变更 2 个文件');
      assert.deepEqual(await card.locator('.thread-report-row:not([data-history]) .thread-report-name').allInnerTexts(),
        ['已排除运费。', '边界测试通过。']);
      await card.locator('#turn-receipt-old-SpecCheck .thread-report-row[data-history=true]').click();
      opened.push('SpecCheck/old-SpecCheck');
    }
    await card.locator('#turn-receipt-old-DevCheck .thread-report-row[data-history=true]').click();
    await card.locator('#turn-receipt-DevCheck .thread-report-row').click();
    opened.push('DevCheck/old-DevCheck', 'DevCheck/answer-DevCheck');
  }
  assert.deepEqual(await page.evaluate(() => window.probe.reviews), opened);
  await toggle.press('Enter');
  await reports.first().waitFor({ state: 'hidden' });
  assert.deepEqual(await authors.allInnerTexts(), current);
  if (pending) {
    await review.getByRole('button', { name: '退回修改' }).click();
    await review.getByRole('button', { name: '取消' }).click();
    assert.ok(await review.getByRole('button', { name: '验收通过' }).isEnabled());
  }
}

async function checkRoomCards(page, images, mode) {
  const plan = '.thread-decision';
  const review = '.thread-review[data-review-state="pending"]';
  const receipt = '.thread-reports';
  for (const selector of [plan, receipt]) {
    const card = page.locator(selector);
    assert.equal(await card.evaluate(el => el.open), false, mode + ' ' + selector);
    const header = await card.locator(':scope > summary').innerText();
    assert.match(header, /核对启动顺序/, mode + ' ' + selector);
    assert.doesNotMatch(header, /检查历史配置/, mode + ' ' + selector);
  }
  const pending = page.locator(review);
  assert.match(await pending.innerText(), /核对启动顺序/, mode + ' review');
  assert.doesNotMatch(await pending.innerText(), /检查历史配置/, mode + ' review');
  const surface = await pending.evaluate(card => {
    const body = getComputedStyle(card.querySelector('.reply-card-body'));
    const footer = getComputedStyle(card.querySelector('.reply-card-footer'));
    return [body.borderBlockStartWidth, footer.borderBlockStartWidth, footer.backgroundColor, footer.backgroundImage];
  });
  assert.deepEqual(surface, ['0px', '0px', 'rgba(0, 0, 0, 0)', 'none'], mode + ' review separators');
  const layout = await page.locator('.t2-chat-feed').evaluate(feed => {
    const items = feed.querySelectorAll('.reply-card, .reply-card-bar, .reply-card-footer, .reply-card-action');
    return [feed, ...items].filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.left < 0 || rect.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1;
    }).map(el => el.className);
  });
  assert.deepEqual(layout, [], mode + ' room overflow');
  const actions = pending.locator('.reply-card-footer button');
  assert.deepEqual(await actions.allInnerTexts(), ['结束任务', '退回修改', '验收通过']);
  if (page.viewportSize().width === 360) {
    const [end, edit, accept] = await actions.evaluateAll(buttons => buttons.map(el => el.getBoundingClientRect().toJSON()));
    assert.ok(end.right <= edit.left && edit.right <= accept.left && end.top === accept.top, mode + ' review actions');
  }
  for (const selector of [plan, receipt]) {
    const header = page.locator(selector + ' > summary');
    assert.match(await header.innerText(), /第 2 批/);
    const icon = await header.locator('.team-bot-avatar, .reply-card-icon > svg').first().boundingBox();
    assert.ok(icon.x + icon.width <= (await header.locator('.thread-task-name').boundingBox()).x);
  }
  assert.match(await page.locator(receipt + ' > summary').innerText(), /资料分析员已回报.*待验收/);
  await capture(page, images, 'room-' + mode, plan, review);
  const toggle = page.locator(receipt + ' > summary');
  await toggle.press('Enter');
  await page.locator('.thread-report-row').waitFor();
  assert.equal(await page.locator('.thread-report-note').innerText(), '已核对窗口和预加载脚本。');
  await toggle.press('Enter');
  await pending.getByRole('button', { name: '退回修改' }).click();
  await pending.getByRole('textbox', { name: '修改要求' }).press('Escape');
  await pending.getByRole('button', { name: '验收通过' }).waitFor();
  if (!mode.startsWith('dark')) return;
  await page.goto(new URL('?room=many', page.url()).href);
  await page.locator(review).waitFor();
  const state = page.locator(receipt + ' .thread-report-stats');
  assert.match(await state.innerText(), /1 项受阻/);
  assert.match(await state.innerText(), /1 项待验收/);
  const hidden = await page.locator('.thread-task-state, .thread-task-state > span, .thread-report-stats, .thread-task-heading, .thread-review-layout')
    .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
  assert.deepEqual(hidden, [], mode + ' clipped task statuses');
}

async function checkMotion(page) {
  for (const [system, app] of [['no-preference', false], ['no-preference', true], ['reduce', false]]) {
    await page.emulateMedia({ reducedMotion: system });
    await page.evaluate(value => { document.documentElement.dataset.reducedMotion = String(value); }, app);
    const animate = system === 'no-preference' && !app;
    for (const selector of ['.markdown-code', '.turn-todo-card']) {
      const card = page.locator('#handoff ' + selector);
      const result = await card.evaluate(async root => {
        const toggle = root.querySelector('.reply-card-toggle');
        const fold = document.getElementById(toggle.getAttribute('aria-controls'));
        const arrow = toggle.querySelector('.reply-card-chevron');
        const title = toggle.querySelector('.reply-card-title');
        const geometry = () => {
          const box = arrow.getBoundingClientRect();
          const bar = root.querySelector('.reply-card-bar').getBoundingClientRect();
          return [bar.height, title.getBoundingClientRect().left - bar.left,
            box.x + box.width / 2 - bar.x, box.y + box.height / 2 - bar.y].map(x => Math.round(x * 2) / 2);
        };
        const initial = geometry();
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const settle = async () => {
          await frame();
          await Promise.allSettled(root.getAnimations({ subtree: true }).map(a => a.finished));
          await frame();
          await frame();
        };
        const closed = root.offsetHeight;
        toggle.click();
        await Promise.resolve();
        const unfolding = fold.getAnimations().find(a => ['height', 'block-size'].includes(a.transitionProperty));
        const turning = arrow.getAnimations().find(a => a.transitionProperty === 'transform');
        const durations = [unfolding, turning].map(a => a?.effect.getTiming().duration ?? 0);
        const replayed = [...fold.querySelectorAll('.task-status-icon[data-status=completed]')]
          .some(el => el.getAnimations().length > 0);
        if (unfolding) {
          for (const a of [unfolding, turning]) if (a) a.currentTime = durations[0] / 3;
          void fold.offsetHeight;
          toggle.click();
          await Promise.resolve();
          void fold.offsetHeight;
          toggle.click();
          await Promise.resolve();
        }
        await settle();
        const expanded = geometry();
        const open = toggle.getAttribute('aria-expanded') === 'true' && fold.offsetHeight > 0;
        toggle.click();
        await Promise.resolve();
        await settle();
        const restored = root.offsetHeight === closed && fold.offsetHeight === 0 &&
          toggle.getAttribute('aria-expanded') === 'false' && !fold.childElementCount;
        return { durations, replayed, initial, expanded, open, restored, height: root.offsetHeight, closed, fold: fold.offsetHeight, retained: fold.childElementCount };
      });
      const evidence = JSON.stringify({ selector, system, app, result });
      assert.equal(result.replayed, false, 'Opening an existing list should not replay completion for every row. ' + evidence);
      assert.equal(result.durations[0] > 0, animate, evidence);
      assert.equal(result.durations[0], result.durations[1], evidence);
      assert.deepEqual(result.initial, result.expanded, evidence);
      assert.ok(result.open && result.restored, evidence);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
}

async function checkActions(page, mode) {
  const data = page.locator('#handoff .markdown-code');
  const toggle = data.getByRole('button', { name: '查看交接数据' });
  assert.equal(await data.locator('.markdown-code-copy').count(), 0);
  await toggle.press('Enter');
  await data.getByRole('button', { name: '复制交接数据' }).click();
  assert.equal(JSON.parse(await page.evaluate(() => window.probe.copied)).status, 'ready');
  await data.getByRole('button', { name: '代码自动换行' }).click();
  assert.equal(await data.getAttribute('data-wrap'), 'true');
  const tasks = page.locator('#handoff .turn-todo-card');
  await tasks.locator('.turn-todo-toggle').press('Space');
  await tasks.locator('.turn-todo-list').waitFor();
  assert.equal(await tasks.locator('.turn-todo-item').count(), 3);
  const error = page.locator('#failure .reply-card');
  assert.match(await error.locator('.reply-card-title').innerText(), /Harness/);
  await error.locator('summary').click();
  await error.getByText(/原配置已被移除/).waitFor();
  assert.equal(await page.evaluate(() => window.probe.retries), 0);
  await error.getByRole('button', { name: '重试本步' }).click();
  assert.equal(await page.evaluate(() => window.probe.retries), 1);
  const saved = page.locator('#snapshot .file-change-summary');
  const patches = page.locator('.thread-turn-changes');
  for (const card of [saved, patches]) {
    assert.equal(await card.locator('.file-change-item').count(), 3);
    await card.getByRole('button', { name: '展开其余 1 个文件' }).click();
    await card.locator('.file-change-item').nth(3).waitFor();
  }
  await checkLayout(page, mode + '/expanded');
  await saved.getByRole('button', { name: '查看变更' }).click();
  await saved.locator('.file-change-item').nth(3).click();
  await saved.getByRole('button', { name: '撤销', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(await page.evaluate(() => window.probe.undos), []);
  await patches.locator('.turn-file-main').first().click();
  await patches.locator('.turn-file-patches').waitFor();
  await patches.getByRole('button', { name: '查看当前差异 main/index.cjs' }).click();
  await patches.getByRole('button', { name: '打开文件 main/index.cjs' }).click();
  assert.deepEqual(await page.evaluate(() => window.probe.reviews),
    ['all', 'tests/window.test.mjs', '/sample/main/index.cjs', 'main/index.cjs']);
  await tasks.locator('.turn-todo-toggle').press('Escape');
  await tasks.locator('.turn-todo-list').waitFor({ state: 'hidden' });
  await data.getByRole('button', { name: '收起交接数据' }).click();
  await toggle.waitFor();
  assert.equal(await data.locator('.markdown-code-copy').count(), 0);
}

await withConversationRenderer('reply-cards', async (page, origin, images) => {
  page.setDefaultNavigationTimeout(60000);
  for (const width of [960, 360]) {
    await page.setViewportSize({ width, height: 1240 });
    let light;
    for (const theme of ['light', 'dark']) {
      const mode = theme + '-' + width;
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.locator('.thread-turn-changes').waitFor({ timeout: 30000 });
      await page.locator('#handoff .markdown-code.reply-card').waitFor({ timeout: 30000 });
      await page.evaluate(async theme => { document.documentElement.dataset.theme = theme; await document.fonts.ready; }, theme);
      const palette = await checkLayout(page, mode);
      if (theme === 'light') light = palette;
      else assert.ok(palette.every((color, index) => color !== light[index]), mode + ' did not change both surface and title');
      await capture(page, images, mode, '.messages');
      await capture(page, images, 'summary-' + mode, '#handoff .markdown-code.reply-card', '#handoff .turn-todo-card');
      if (theme === 'dark') await checkMotion(page);
      await checkActions(page, mode);
      await page.goto(origin + '?room', { waitUntil: 'domcontentloaded' });
      await page.locator('.thread-review').waitFor();
      await page.evaluate(async theme => { document.documentElement.dataset.theme = theme; await document.fonts.ready; }, theme);
      await checkRoomCards(page, images, mode);
      for (const state of ['accepted', 'pending', 'rework', 'merged']) {
        await page.goto(origin + '?batch=' + state, { waitUntil: 'domcontentloaded' });
        await page.evaluate(async theme => { document.documentElement.dataset.theme = theme; await document.fonts.ready; }, theme);
        await checkProjectBatch(page, images, mode, state);
      }
      await page.goto(origin + '?room=disputed', { waitUntil: 'domcontentloaded' });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const disputed = page.locator('.thread-review');
      await disputed.getByText(/独立判断有分歧/).waitFor();
      assert.ok(await disputed.evaluate(el => el.scrollWidth <= el.clientWidth), mode);
      assert.ok(await disputed.getByRole('button', { name: '验收通过' }).isEnabled());
      await page.goto(origin + '?room=discussion', { waitUntil: 'domcontentloaded' });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const note = page.locator('.thread-reports[open] .thread-report-note');
      await note.waitFor();
      assert.equal(await note.innerText(), '已核对窗口和预加载脚本。');
      assert.ok(await note.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
      await page.locator('.thread-reports > summary').press('Enter');
      await note.waitFor({ state: 'hidden' });
    }
  }
});
console.log('PASS · 亮暗主题与宽窄布局、团队协作单卡、审批和回报回看、退回后的依赖重做和合入记录、验收卡底色与操作、反向展开与减少动效、交接复制、任务清单、重试与文件变更');
