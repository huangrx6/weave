import assert from 'node:assert/strict';

export async function checkBoardFlow(page, parse, shot) {
  const nodes = [
    ['api', 'Harness 门面', '继承 SessionImpl，对外开放会话与任务接口。', '对外 API', 'accent'],
    ['registry', 'Registry', '装配 extensions、tools 与模型。', '装配层', 'neutral'],
    ['scheduler', 'TaskScheduler', '维护任务状态、所有权与等待队列。', '调度层', 'success'],
    ['task', '内置 Tasks', '执行 pi.generation 和 pi.tool，产生事件。', '任务层', 'accent'],
    ['session', 'SessionImpl', '在单个事务内更新缓存并提交写入。', '内核层', 'warning'],
    ['db', 'Storage 适配', '按配置持久化到 SQLite、JSONL 或内存。', '存储层', 'neutral'],
  ];
  const edges = [
    ['api', 'scheduler', 'commit / submit'],
    ['registry', 'scheduler', '每个 phase 解析能力'],
    ['scheduler', 'task', '创建 phase 并调度任务'],
    ['task', 'session', 'runtime.commit'],
    ['session', 'db', 'commit(batch)'],
  ];
  const source = 'root = Card([hdr, flow])\nhdr = CardHeader("Pi Durable 的执行链路")\nflow = ArchitectureFlow("从入口到持久化", [' +
    nodes.map(n => 'FlowNode(' + JSON.stringify(n).slice(1, -1) + ')').join(',') + '], [' +
    edges.map(e => 'FlowEdge(' + JSON.stringify(e).slice(1, -1) + ')').join(',') + '], "LR")';
  const scene = parse(source);
  assert.ok(scene);
  const paths = ['electron/main/domains/team/index.cjs','electron/main/domains/team/manifest.cjs',
    'electron/main/core/studio-paths.cjs','electron/main/domains/models/index.cjs',
    'README.md','web/src/shell/spatial/SpatialStudioShell.tsx',
    'sdk/extensions/schemas/pi-studio.extension.configuration.schema.json','package.json'];
  const tools = paths.map((path, i) => ({ kind: 'tool', name: 'read', id: String(i), status: 'completed',
    summary: path, arguments: { path: '/project/' + path } }));
  const old = { steps: tools, boardSketch: { nodes: [], notes: [], title: '旧草图' }, boardPresentation: { scene, outcome: 'applied', kind: 'diagram' } };
  await page.setViewportSize({ width: 1080, height: 1170 });
  await page.evaluate(payload => window.execution(payload, false, false, '公开回答'), old);
  const flow = page.locator('.answer-flow-canvas');
  await flow.waitFor();
  const verify = async () => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(220);
    const errors = await flow.evaluate(el => {
      const items = [...el.querySelectorAll('[data-flow-node], [data-flow-label]')];
      return items.flatMap((item, i) => {
        const a = item.getBoundingClientRect();
        const hit = items.slice(i + 1).find(other => {
          const b = other.getBoundingClientRect();
          return a.left < b.right && a.top < b.bottom && b.left < a.right && b.top < a.bottom;
        });
        return hit || item.scrollHeight > item.clientHeight + 4 || item.scrollWidth > item.clientWidth + 4
          ? [[item.innerText, hit?.innerText]] : [];
      });
    });
    assert.deepEqual(errors, []);
  };
  await verify();
  assert.equal(await page.getByText('旧草图').count(), 0);
  assert.equal(await flow.getAttribute('data-dir'), 'TB');
  for (const n of nodes) assert.ok((await flow.innerText()).includes(n[2]));
  for (const e of edges) assert.ok((await flow.innerText()).includes(e[2]));
  await shot('flow-light');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await verify();
  await shot('flow-dark');
  await page.getByRole('button', { name: '查看文件 ' + paths[3] }).click();
  assert.equal(await page.evaluate(() => window.actions.pop()), paths[3]);
  await page.getByRole('button', { name: /^(横向|纵向)$/ }).click();
  await verify();
  assert.equal(await flow.getAttribute('data-dir'), 'LR');
  await page.setViewportSize({ width: 1900, height: 672 });
  await shot('flow-horizontal');
  await flow.locator('[data-flow-node=scheduler]').press('Enter');
  await page.getByText('上游：Harness 门面、Registry').waitFor();
  await page.getByRole('button', { name: /^(横向|纵向)$/ }).click();
  await page.setViewportSize({ width: 370, height: 1120 });
  await verify();
  assert.ok(await flow.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'two branches fit a phone-width viewport');
  assert.ok(await page.locator('.answer-file-grid').evaluate(el =>
    [...el.querySelectorAll('button, button span')].every(span => span.scrollWidth <= span.clientWidth + 1 ||
      (span.matches('.studio-filename > span') && getComputedStyle(span).textOverflow === 'ellipsis' &&
        getComputedStyle(span).overflowX === 'hidden'))));
  const boardSketch = { nodes: [], notes: [], title: '谁来调度任务？', finalized: true,
    flow: { nodes: nodes.slice(0, 3).map(([id, label, role, group, tone]) => ({ id, label, role, group, tone })),
      edges: edges.slice(0, 2).map(([from, to, label]) => ({ from, to, label })) },
    conclusion: { text: 'TaskScheduler 负责调度，Registry 提供可用能力。', quote: '调用关系' } };
  await page.setViewportSize({ width: 930, height: 790 });
  await page.evaluate(payload => window.execution(payload, false, false, '公开回答'),
    { ...old, boardDirected: true, boardSketch });
  await page.locator('.board-sketch .answer-flow').waitFor();
  assert.equal(await page.locator('.studio-openui').count(), 0);
  await verify();
  await shot('flow-artist-dark');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await shot('flow-artist-light');
}
