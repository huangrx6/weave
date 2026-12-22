import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkBoardReport(page, output) {
  const original = page.viewportSize();
  const content = [
    '## 多人同时办结',
    '过去两人同时提交时，个人进度显示 2/2，总任务却还在进行中。现在每次提交都会重新计算总进度。',
    '## 录音页改派',
    '改派窗口会列出所有已选成员。比如任务原本交给甲和乙，新增丙后，甲和乙仍在名单里。',
    '## 验证范围',
    '自动化测试通过了 38 项。数据库并发和浏览器操作还没有复测，暂时不能确认能否合并。',
  ].join('\n\n');
  const draft = {
    title: '任务办结与改派复审', layout: 'report', fromAnswer: false,
    nodes: [{ id: 'a', icon: 'group', text: '多人办结', detail: '总任务仍未完成' }],
    columns: ['编号', '问题'], rows: [{ id: 'r', cells: ['P1-1', '总任务仍未完成'] }],
    notes: [{ id: 'n', text: '下一步修复并发问题' }],
  };
  const scene = {
    ...draft, finalized: true, fromAnswer: true,
    points: [
      ['change', '任务进度', '两个人同时点完成，总任务也会变成已完成。', 1],
      ['change', '改派成员', '新增一位负责人时，原来的负责人会保留。', 3],
      ['check', '已验证', '38 项自动化测试通过。', 5],
      ['next', '还需复测', '在真实数据库上同时提交，再用浏览器检查改派名单。', 5],
    ].map(([kind, heading, text, source], i) => ({ id: 'p' + (i + 1), kind, heading, text, quote: content.split('\n\n')[source] })),
    conclusion: { text: '两处问题都已修改，能否合并还要等并发和浏览器复测。', quote: content.split('\n\n')[5] },
  };
  const render = async (boardSketch, preview) => page.evaluate(([boardSketch, preview, text]) =>
    window.execution({ boardDirected: true, readingVersion: 2, boardSketch }, false, preview, text), [boardSketch, preview, content]);
  const board = page.locator('.board-sketch[data-report]');
  await page.evaluate(liveSketch => window.execution({ boardDirected: true, liveSketch }, true), draft);
  await board.getByText('提问摘要').waitFor();
  await board.locator('.sketch-brief').waitFor();
  assert.equal(await board.locator('.board-conclusion-card').count(), 0);
  await render(scene, false);
  await board.locator('.board-conclusion-card').waitFor();
  await board.locator('.sketch-full[open] .answer-panel').last().waitFor();
  assert.equal(await board.locator('.report-point').count(), 3);
  assert.equal(await board.locator('.board-todo-item').count(), 1);
  const shared = {
    ...scene,
    points: [
      ...scene.points.slice(0, 2),
      { ...scene.points[2], status: 'passed' },
      { ...scene.points[2], id: 'p5', heading: '继续复测', text: '准备复测', status: 'running' },
      scene.points[3],
    ],
  };
  await render(shared, false);
  const cards = board.locator('.report-point');
  await cards.nth(3).waitFor();
  const verified = cards.filter({ hasText: '已验证' });
  const running = cards.filter({ hasText: '继续复测' });
  const linked = board.locator('[data-linked]:not([data-passage-id])');
  await running.hover();
  assert.equal(await linked.count(), 1, 'a shared citation must not light up sibling cards, conclusions or todos');
  assert.equal(await running.getAttribute('data-linked'), 'true');
  assert.deepEqual(await cards.locator('summary > strong').allTextContents(), ['任务进度', '改派成员', '已验证', '继续复测']);
  assert.deepEqual(await board.locator('.board-metric-pill span').allTextContents(), ['已改动', '通过', '进行中', '待验证']);
  await verified.hover();
  assert.equal(await linked.count(), 1);
  assert.equal(await verified.getAttribute('data-linked'), 'true');
  await page.mouse.move(0, 0);
  assert.equal(await linked.count(), 0);
  await verified.locator('summary').focus();
  await page.keyboard.press('Tab');
  assert.equal(await running.getAttribute('data-linked'), 'true');
  assert.equal(await linked.count(), 1);
  await page.keyboard.press('Enter');
  await running.locator('.board-cite-jump').click();
  const passage = board.locator('[data-passage-id="6"]');
  await passage.waitFor();
  await verified.hover();
  assert.equal(await passage.getAttribute('data-linked'), 'true');
  assert.equal(await linked.count(), 1);
  await passage.hover();
  assert.equal(await board.locator('.report-point[data-linked]').count(), 2);
  await board.getByText('阅读完整回答', { exact: true }).click();
  await render(scene, false);
  await cards.nth(3).waitFor({ state: 'detached' });
  const point = board.locator('.report-point').filter({ hasText: '任务进度' });
  await point.locator('summary').click();
  assert.match(await point.locator('blockquote').innerText(), /个人进度显示 2\/2/);
  await point.locator('summary').click();
  await board.locator('.board-conclusion-card summary').click();
  await board.locator('.board-conclusion-card blockquote').waitFor();
  await board.locator('.board-conclusion-card summary').click();
  await page.mouse.move(0, 0);
  for (const [theme, width] of [['dark', 948], ['light', 948], ['light', 360]]) {
    await page.setViewportSize({ width, height: 1250 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await render(scene, width === 360);
    await page.waitForFunction(preview => document.querySelector('.board-reading')?.dataset.preview === String(preview), width === 360);
    assert.equal(await board.locator('.sketch-data').isVisible(), false);
    assert.deepEqual(await board.locator('.report-point, .board-conclusion-card, .answer-panel').evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth])), []);
    const name = width === 360 ? 'narrow' : theme;
    await page.locator('.board-reading').screenshot({ path: path.join(output, 'report-' + name + '.png'), animations: 'disabled' });
  }
  await render({ ...scene, layout: 'compare' }, true);
  await board.locator('.board-input-table > summary').click();
  await board.locator('.sketch-data').waitFor();
  await board.locator('.board-input-table > summary').click();
  await render({ ...scene, finalized: false, finalIssue: undefined }, true);
  await board.locator('.sketch-answer-source').waitFor();
  assert.equal(await board.locator('.board-conclusion-card, .report-point').count(), 0);
  await board.locator('.answer-panel').last().waitFor();
  await render({ ...scene, title: '代码审查流程', layout: 'steps', rows: [], columns: undefined }, false);
  await page.locator('.board-sketch:not([data-report]) .board-conclusion-card').waitFor();
  await page.setViewportSize(original);
}
