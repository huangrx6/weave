import assert from 'node:assert/strict';

// Exercise both older Steps answers and the current director with no network.
export async function checkBoardMarks(page, project, shot) {
  const steps = [
    ['估计均值 μ', '在同一语料库上统计均值。查询向量和文档向量共用同一个 μ。'],
    ['去均值  x₍c₎ = x − μ', '每个向量都减去均值，让整组向量的中心回到原点。'],
    ['分解协方差  C = UΛUᵀ', '特征向量给出主要方向，特征值表示数据沿各方向的分散程度。'],
    ['按 Λ⁻¹ᐟ² 缩放', '沿各主轴除以对应的标准差。保留的方向上，变换后的方差为 1。'],
    ['正则化后上线', '加上 ε 抑制噪声放大。对查询和文档做同样的变换，再归一化并计算余弦。'],
  ];
  const src = 'root = Card([Steps([' + steps.map(([title, body]) =>
    'StepsItem(' + JSON.stringify(title) + ',' + JSON.stringify(body) + ')').join(',') + '])])';
  await page.setViewportSize({ width: 860, height: 598 });
  await project(src);
  const shell = page.locator('.board-reading').first();
  assert.equal(await shell.locator('.answer-panel .ink-badge').count(), 5);
  assert.equal(await shell.locator('.step-trail').count(), 4);
  assert.equal(await shell.locator('.answer-panel > .ink-outline').count(), 0);
  await shell.locator('.notebook-title .ink-mark path').first().waitFor({ state: 'attached' });
  const paper = await shell.evaluate(el => getComputedStyle(el).backgroundImage);
  assert.equal(paper, 'none', 'The viewport owns the dot grid');
  assert.equal(await shell.locator('.notebook-title .ink-outline').count(), 0);
  await shot('components-notebook');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await shot('components-notebook-dark');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await page.setViewportSize({ width: 360, height: 850 });
  await shot('components-notebook-narrow');
  await page.evaluate(() => document.documentElement.dataset.canvasStyle = 'minimal');
  await shell.locator('.ink-badge,.ink-mark,.step-trail,.notebook-title,.ink-outline').first().waitFor({ state: 'detached' });
  assert.equal(await shell.evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  await page.evaluate(() => delete document.documentElement.dataset.canvasStyle);
  await page.setViewportSize({ width: 860, height: 615 });
  const sketch = {
    layout: 'steps', title: '高维空间里的方向', notes: [], finalized: true, fromAnswer: true,
    nodes: [
      { id: 'a', text: '随机取向', icon: 'vector', detail: '独立且均匀', link: '比较' },
      { id: 'b', text: '夹角余弦', icon: 'angle', detail: '只看方向', link: '统计' },
      { id: 'c', text: '分布收窄', icon: 'bell', detail: '维度越高越集中' },
    ],
    focus: 'c',
    checks: [16, 64, 256, 4096].map(dimension => ({
      id: String(dimension), dimension, kind: 'spread', label: dimension + ' 维',
      result: 'σ ≈ ' + 1 / Math.sqrt(dimension), detail: '标准差是维度平方根的倒数。',
    })),
    points: [
      { id: 'p1', heading: '固定一个方向', text: '旋转坐标轴，把第一个单位向量对齐到第一根轴。', quote: '旋转不改变夹角。' },
      { id: 'p2', heading: '看另一个向量的投影', text: '余弦正好是第二个向量的第一坐标。对称性让它的均值为零。', quote: '均匀分布关于原点对称。' },
      { id: 'p3', heading: '把平方和分到各维', text: '每个坐标的平方平均是 1/d，标准差就是 1/√d。', quote: '所有坐标的平方和为 1。' },
    ],
    conclusion: { text: '维度越高，两个独立、均匀的随机方向就越可能接近垂直。', quote: '方差随维度降低。' },
  };
  const render = () => page.evaluate(boardSketch => window.execution({ boardSketch, boardDirected: true }, false, true, boardSketch.conclusion.text), sketch);
  await render();
  await page.locator('.board-sketch[data-finalized]').waitFor();
  await page.getByRole('button', { name: '64 维', exact: true }).click();
  await shell.locator('.sketch-result .ink-mark[data-mark=box] path').first().waitFor({ state: 'attached' });
  assert.equal(await shell.locator('.sketch-experiment .notebook-tape').count(), 1);
  assert.equal(await shell.locator('.sketch-choices [aria-pressed=true] .ink-outline path').count(), 1, 'outline only, no hatching');
  await shot('marks-story');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  const lead = await shell.locator('.sketch-conclusion').boundingBox();
  const subjects = await shell.locator('.sketch-subjects').boundingBox();
  assert.ok(lead.y + lead.height <= subjects.y);
  assert.equal(await shell.locator('.sketch-full').getAttribute('open'), null, 'Only an identical one-line answer is redundant');
  assert.equal(await shell.locator('.sketch-story .ink-mark[data-mark=highlight]').count(), 0);
  assert.equal(await shell.locator('.sketch-experiment .notebook-tape').isVisible(), false);
  await shot('marks-story-dark');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await shell.evaluate(el => { el.style.transform = 'scale(.68)'; el.style.transformOrigin = 'top left'; });
  await page.setViewportSize({ width: 362, height: 900 });
  await page.waitForTimeout(250);
  await shot('marks-story-zoom');
  const lines = await page.locator('.sketch-conclusion .ink-mark[data-mark=highlight]').evaluate(el => {
    const rects = [...el.querySelector('span').getClientRects()];
    const paths = [...el.querySelectorAll('path')];
    return rects.map((r, i) => Math.abs(r.width - (paths[i]?.getBoundingClientRect().width || 0)));
  });
  assert.ok(lines.length > 1 && lines.every(error => error < 6), JSON.stringify(lines));
  await shell.evaluate(el => el.style.removeProperty('transform'));
  await page.setViewportSize({ width: 360, height: 1150 });
  await shell.locator('.sketch-story summary').first().click();
  await shell.locator('.sketch-story details[open] .ink-mark[data-mark=bracket] path').first().waitFor({ state: 'visible' });
  assert.ok(await shell.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shell.locator('.sketch-story summary').first().click();
  await shot('marks-narrow');
  await page.setViewportSize({ width: 860, height: 697 });
  const changed = {
    ...sketch, crossed: ['向量越长，余弦越大'],
    notes: [{ id: 'n1', before: '看向量长度', text: '只看方向。对任一向量乘以正数，夹角不变。' }],
  };
  await page.evaluate(boardSketch => window.execution({ boardSketch, boardDirected: true }, false, true, boardSketch.conclusion.text), changed);
  await shell.locator('.sketch-story summary').first().click();
  await shell.locator('.sketch-aside .ink-mark[data-mark=crossed-off] path').first().waitFor({ state: 'visible' });
  const marked = await shell.locator('.ink-mark:visible').evaluateAll(items =>
    [...new Set(items.filter(el => el.querySelector('path')).map(el => el.dataset.mark))].sort());
  assert.deepEqual(marked, ['box', 'bracket', 'circle', 'crossed-off', 'highlight', 'strike-through', 'underline']);
  await shot('marks-revision');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await shot('marks-revision-dark');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await page.evaluate(() => document.documentElement.dataset.canvasStyle = 'minimal');
  await shell.locator('.notebook-paper,.ink-mark,.ink-badge,.ink-outline').first().waitFor({ state: 'detached' });
  assert.equal(await shell.locator('.sketch-choices [aria-pressed=true]').textContent(), '64 维');
  assert.equal(await shell.locator('.sketch-story details[open]').count(), 1);
  await page.evaluate(() => delete document.documentElement.dataset.canvasStyle);
  await page.setViewportSize({ width: 360, height: 1000 });
  const pending = { ...changed, finalized: false, finishing: true,
    title: '两个随机高维向量的夹角为什么集中在九十度附近？',
    points: [{ ...sketch.points[0], quote: '旋转不改变夹角。'.repeat(8) }],
  };
  await page.evaluate(boardSketch => window.execution({ boardSketch, boardDirected: true }, false, true, boardSketch.conclusion.text), pending);
  await shell.locator('.notebook-loader').waitFor();
  await shell.locator('.sketch-point[open] .ink-mark[data-mark=bracket] path').first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const mark = document.querySelector('.sketch-point[open] .ink-mark[data-mark=bracket]');
    // Each of the three strokes is its own path. Measure their union.
    const ink = mark?.querySelector('svg')?.getBBox();
    return ink && mark.clientHeight > 30 && Math.abs(ink.height - mark.clientHeight) < 12;
  }, null, { timeout: 2500 });
  assert.ok(await shell.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({ width: 1280, height: 720 });
}
