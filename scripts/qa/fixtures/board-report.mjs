import assert from 'node:assert/strict';
import path from 'node:path';

async function checkQuestionMaps(page, output) {
  const original = page.viewportSize();
  const routes = '为什么 make_picture 只能收到文字，参考图在哪一层被拦住了？';
  const compare = '方案 A 和方案 B 有什么区别？';
  const schedule = '四部短片都要按剪辑、调色、导出的顺序完成。每道工序仅一台设备，不同工序可并行，三台设备的片序必须一致。各片耗时（分钟）为 A(4,8,3)、B(7,2,6)、C(3,5,7)、D(6,4,2)。怎样排能最早全部交付？给出最短用时、排片顺序和简短依据。只在最后给答案，不用工具。';
  const sheet = page.locator('.board-reading');
  async function check(kind, prompt, name, theme = 'light', width = 890) {
    await page.setViewportSize({ width, height: 860 });
    await page.evaluate(([prompt, theme, preview]) => {
      document.documentElement.dataset.theme = theme;
      const liveSketch = {
        opening: true, stage: 'frame', nodes: [], notes: [], fromAnswer: false,
        title: prompt.split(/[。！？]/u)[0],
      };
      window.execution({ boardDirected: true, liveSketch }, true, preview, '', prompt);
    }, [prompt, theme, width === 360]);
    const map = sheet.locator('.board-question-map[data-kind=' + kind + ']');
    await map.waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await sheet.locator('.board-question-map').count(), 1);
    assert.equal(await sheet.locator('.sketch-brief, .board-zone-todos, .board-narration, .reading-answer').count(), 0);
    const text = await map.innerText();
    if (kind === 'routes') {
      for (const label of ['make_picture', '文字', '参考图', '哪一层']) assert.ok(text.includes(label), label);
      const uncertain = map.locator('.question-route[data-uncertain]');
      await uncertain.waitFor();
      assert.equal(await uncertain.count(), 1, 'only the reference image path is unresolved');
    } else if (kind === 'compare') {
      assert.match(text, /方案\s*A/);
      assert.match(text, /方案\s*B/);
    } else {
      assert.match(text, /剪辑/);
      assert.match(text, /调色/);
      assert.match(text, /导出|交付/);
      assert.doesNotMatch(text, /只在最后给答案|不用工具/);
    }
    assert.ok(await map.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name + ' fits the board');
    await sheet.locator('.board-sketch').screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    const full = sheet.locator('.sketch-question-full');
    const expand = full.locator(':scope > summary');
    assert.ok(await expand.evaluate(el => el.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(el).lineHeight) + 10),
      'The disclosure label must stay on a single line');
    await expand.click();
    await full.getByText(prompt, { exact: true }).waitFor();
    await expand.click();
    await sheet.locator('.sketch-question-full[open]').waitFor({ state: 'detached' });
  }
  await check('routes', routes, 'question-routes-light');
  await check('routes', routes, 'question-routes-dark', 'dark');
  await check('routes', routes, 'question-routes-narrow', 'light', 360);
  await check('compare', compare, 'question-compare');
  await check('schedule', schedule, 'question-schedule');
  const plain = '帮我再看一遍这个项目';
  await page.evaluate(prompt => window.execution({}, true, true, '', prompt), plain);
  const disclosure = sheet.locator('.board-conclusion-heading .sketch-question-full');
  await disclosure.locator('summary').waitFor();
  assert.equal(await sheet.locator('.sketch-brief, .board-question-map').count(), 0);
  assert.ok(!(await sheet.innerText()).includes(plain), 'no duplicate title in a plain question');
  await disclosure.locator('summary').click();
  await disclosure.getByText(plain).waitFor();
  await page.setViewportSize(original);
}

async function checkBoardNarration(page, output) {
  const original = page.viewportSize();
  const prompt = '第二轮复验后，**保存时丢字**的问题修好了吗？';
  const frame = { opening: true, stage: 'frame', nodes: [], notes: [], fromAnswer: false, title: '第二轮复验' };
  const steps = [{ kind: 'thinking', id: 't', text: 'PRIVATE_REASONING' }];
  const render = (preview, boardSketch) => page.evaluate(([preview, sketch, prompt, steps, boardSketch]) => {
    const content = steps.filter(step => step.kind === 'text').map(step => step.text).join('\n\n');
    window.execution({
      boardDirected: true, steps,
      ...(boardSketch ? { boardSketch } : { liveSketch: sketch }),
    }, !boardSketch, preview, content, prompt);
  }, [preview, frame, prompt, steps, boardSketch]);
  const sheet = page.locator('.board-reading');
  const remark = sheet.locator('.board-narration');
  await render(true);
  await sheet.locator('.board-question-map[data-kind=verify]').getByText('保存时丢字').waitFor();
  assert.equal(await sheet.locator('.sketch-brief, .sketch-question-full[open]').count(), 0);
  assert.equal(await sheet.locator('.board-zone-todos, .board-narration, .reading-answer').count(), 0);
  steps.push({ kind: 'text', id: 'a', text: '我复现了保存时丢字的情况，正在核对 `handleSave` 的提交快照。' },
    { kind: 'tool', id: 'call', name: 'read', status: 'running', output: 'PRIVATE_OUTPUT' });
  for (const [theme, width, preview] of [['dark', 890, false], ['light', 360, true]]) {
    await page.setViewportSize({ width, height: 780 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await render(preview);
    await remark.locator('code').waitFor();
    assert.equal((await sheet.innerText()).match(/第二轮复验后/g)?.length, 1);
    assert.equal(await sheet.locator('.board-sketch').count(), 1);
    assert.equal(await remark.locator('code').innerText(), 'handleSave');
    assert.doesNotMatch(await sheet.innerText(), /PRIVATE_|画板编排中|待解框架/);
    assert.equal(await sheet.locator('.reading-answer').count(), 0);
    assert.ok(await remark.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await sheet.screenshot({ path: path.join(output, 'narration-' + theme + '.png'), animations: 'disabled' });
  }
  steps.push({ kind: 'text', id: 'b', text: '正在核对编辑记录。' },
    { kind: 'thinking', id: 'c', text: 'PRIVATE_REASONING' },
    { kind: 'text', id: 'd', text: '保存期间的**新增文字**已保留。' });
  await render(false);
  await sheet.locator('.reading-answer strong').waitFor();
  assert.equal(await remark.locator('code').innerText(), 'handleSave', 'a burst does not replace the first note immediately');
  assert.equal((await sheet.innerText()).match(/新增文字/g)?.length, 1);
  await page.setViewportSize({ width: 820, height: 760 });
  const answer = {
    nodes: [], notes: [], fromAnswer: true, stage: 'draft', finishing: true,
  };
  await render(false, answer);
  await sheet.getByText('正在整理图解', { exact: true }).waitFor();
  assert.equal(await remark.count(), 0);
  await render(false, {
    ...answer, stage: 'final', finalized: true, finishing: false, title: '保存期间的编辑', doodle: 'write',
    layout: 'report', points: [{
      id: 'p1', heading: '新增内容已保留', text: '保存时继续输入，新的文字仍在。', doodle: 'idea',
      quote: '保存期间的**新增文字**已保留。', source: 1,
    }],
  });
  await sheet.locator('.report-point .board-doodle[data-subject="idea"]').waitFor();
  await sheet.locator('.board-conclusion-heading .board-doodle[data-subject="write"]').waitFor();
  assert.equal(await sheet.locator('.sketch-brief, .board-narration').count(), 0);
  assert.equal(await sheet.locator('.board-sketch').count(), 1);
  assert.equal(await sheet.locator('.sketch-full[open]').count(), 0);
  await sheet.screenshot({ path: path.join(output, 'narration-result.png'), animations: 'disabled' });
  await sheet.locator('.sketch-full > summary').click();
  await sheet.locator('.reading-answer strong').waitFor();
  assert.doesNotMatch(await sheet.innerText(), /handleSave|PRIVATE_|正在核对编辑记录/);
  await page.setViewportSize(original);
}

export async function checkBoardReport(page, output) {
  await checkQuestionMaps(page, output);
  await checkBoardNarration(page, output);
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
    ].map(([kind, heading, text, source], i) => ({
      id: 'p' + (i + 1), kind, heading, text, quote: content.split('\n\n')[source],
      ...(kind === 'change' && { status: 'passed' }),
    })),
    conclusion: { text: '两处问题都已修改，能否合并还要等并发和浏览器复测。', quote: content.split('\n\n')[5] },
  };
  const render = async (boardSketch, preview) => page.evaluate(([boardSketch, preview, text]) =>
    window.execution({ boardDirected: true, readingVersion: 2, boardSketch }, false, preview, text), [boardSketch, preview, content]);
  const board = page.locator('.board-sketch[data-report]');
  await page.evaluate(liveSketch => window.execution({ boardDirected: true, liveSketch }, true), draft);
  await board.locator('.board-conclusion-heading').getByText(draft.title).waitFor();
  await board.locator('.board-conclusion-heading .board-doodle[data-subject="idea"]').waitFor();
  await board.locator('.sketch-brief').waitFor();
  assert.equal(await board.locator('.board-conclusion-card').count(), 0);
  const prompt = [
    '## 第二轮独立复验结论', '', '**建议暂缓合并。** 已结合 `web-design-guidelines` 完成复验。',
    '', '| 复验项目 | 结果 |', '|---|---|', '| 文稿导入 | 授权正确 |', '| 重复上传 | 保留原授权 |',
  ].join('\n');
  const frame = {
    ...draft, title: '第二轮独立复验', knownConditions: ['## 第二轮独立复验结论', '|---|---|'],
    columns: ['axe 检查项', '原始基线', '首轮修复', '本轮修复'],
    rows: [{ id: 'r', cells: ['对比度告警', '153', '54', '35'] }],
  };
  await page.evaluate(([liveSketch, prompt]) => window.execution({ boardDirected: true, liveSketch }, true, false, '', prompt), [frame, prompt]);
  const brief = board.locator('.sketch-brief');
  await brief.getByRole('heading', { name: '第二轮独立复验结论' }).waitFor();
  assert.equal(await brief.locator('strong').innerText(), '建议暂缓合并。');
  assert.equal(await brief.locator('code').innerText(), 'web-design-guidelines');
  assert.equal(await brief.locator('tbody tr').count(), 2);
  assert.doesNotMatch(await brief.innerText(), /##|\*\*|\|---/);
  for (const [theme, width] of [['dark', 1140], ['light', 360]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const table = await board.locator('.board-zone-evidence').boundingBox();
    const box = await brief.boundingBox();
    assert.ok(table.y - box.y - box.height >= 16, 'separate prompt and evidence');
    assert.ok(await brief.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await board.locator('.sketch-data').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await board.screenshot({ path: path.join(output, 'frame-' + theme + '.png'), animations: 'disabled' });
  }
  const duplicate = {
    ...frame, columns: ['复验项目', '结果'],
    rows: [{ id: 'a', cells: ['文稿导入', '授权正确'] }, { id: 'b', cells: ['重复上传', '保留原授权'] }],
  };
  await page.evaluate(([liveSketch, prompt]) => window.execution({ boardDirected: true, liveSketch }, true, false, '', prompt), [duplicate, prompt]);
  await board.locator('.board-zone-evidence').waitFor({ state: 'detached' });
  assert.equal(await board.locator('table').count(), 1);
  await page.setViewportSize(original);
  const originalAnswer = '收到第二轮复验。先读复审文档精确条目与相关代码段，再逐项修复。\n\n复验条目明确。先读**需修改**的代码段。';
  await page.evaluate(([boardSketch, text]) => window.execution(
    { boardDirected: true, readingVersion: 2, boardSketch }, false, false, text,
  ), [scene, originalAnswer]);
  const paragraphs = board.locator('.sketch-full[open] .reading-paragraph .markdown > p');
  await paragraphs.nth(1).locator('strong').waitFor();
  const [first, second] = await paragraphs.evaluateAll(nodes => nodes.map(node => {
    const { fontWeight, fontSize, lineHeight } = getComputedStyle(node);
    return { fontWeight, fontSize, lineHeight };
  }));
  assert.deepEqual(first, second, 'the first answer paragraph uses the same typography as the next');
  assert.ok(await paragraphs.locator('strong').evaluate(el =>
    Number(getComputedStyle(el).fontWeight) > Number(getComputedStyle(el.parentElement).fontWeight)));
  const sourceHeader = board.locator('.sketch-full > summary');
  const reader = sourceHeader.locator('.board-doodle[data-subject="read"]');
  await reader.waitFor();
  await sourceHeader.click();
  await board.locator('.sketch-full:not([open])').waitFor();
  assert.equal(await reader.evaluate(el => getComputedStyle(el).rotate), 'none');
  await sourceHeader.click();
  await paragraphs.nth(1).waitFor();
  await page.evaluate(() => document.documentElement.dataset.canvasStyle = 'minimal');
  await reader.waitFor({ state: 'detached' });
  assert.equal(await board.locator('.board-doodle').count(), 0);
  await page.evaluate(() => delete document.documentElement.dataset.canvasStyle);
  await reader.waitFor();
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await page.mouse.move(0, 0);
  await board.locator('.sketch-full').screenshot({ path: path.join(output, 'source-reader-dark.png'), animations: 'disabled' });
  await page.evaluate(liveSketch => window.execution({ boardDirected: true, liveSketch }, true, false),
    { ...scene, finalized: false });
  await board.locator('.board-conclusion-heading .board-doodle[data-subject="write"]').waitFor();
  await board.locator('.board-conclusion-top').screenshot({ path: path.join(output, 'progress-writer-dark.png'), animations: 'disabled' });
  await render(scene, false);
  await board.locator('.board-conclusion-heading .board-doodle[data-subject="export"]').waitFor();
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
  await board.locator('.board-input-table > summary').click();
  await board.locator('.sketch-data').waitFor();
  await board.locator('.board-input-table > summary').click();
  await render({ ...scene, layout: 'compare' }, true);
  await page.locator('.board-sketch:not([data-report]) .sketch-data').waitFor();
  await render({ ...scene, finalized: false, finalIssue: undefined }, true);
  await board.locator('.sketch-answer-source').waitFor();
  assert.equal(await board.locator('.board-conclusion-card, .report-point').count(), 0);
  await board.locator('.answer-panel').last().waitFor();
  await render({ ...scene, title: '代码审查流程', layout: 'steps', rows: [], columns: undefined }, false);
  await page.locator('.board-sketch:not([data-report]) .board-conclusion-card').waitFor();
  await page.setViewportSize(original);
}
