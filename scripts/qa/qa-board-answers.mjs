// Exercise the actual board with synthetic public events in an isolated Electron profile.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { resizeToolHost } from './fixtures/tool-panel.mjs';
import { boardTopics } from './fixtures/board-tabs.mjs';
import { reportExample, metricExample, searchExample } from './fixtures/board-components.mjs';
import { readDeepSeekResponse } from './fixtures/board-deepseek.mjs';
import { checkCallSummary, longCallHistory } from './fixtures/board-progress.mjs';

const replayDeepSeek = process.argv.includes('--deepseek');
const out = path.resolve('.qa/board-answers');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'Studio');
await mkdir(workspace);
const errors = [];
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1410, 940, { development: process.argv.includes('--dev') }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(workspace, 'Studio', now, now);
  const board = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const event = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,?,?)');
  function turn(thread, i, question, answer, parent, data = {}) {
    const id = thread + i;
    const from = { parentAnswerEventId: parent ? thread + parent + 'a' : null };
    event.run(id, thread, i * 2, 'user_message', question, JSON.stringify(from), 1, now + 2 * i);
    event.run(id + 'a', thread, i * 2 + 1, 'agent_turn', answer,
      JSON.stringify({ ...from, userEventId: id, ...data }), data.streaming ? 0 : 1, now + 2 * i + 1);
  }
  const question = '让搜索结果优先显示最近编辑的笔记';
  const add = (key, i, name, live = false) => board.run(key, workspace, i, name, name,
    live ? 'running' : 'ready', live ? 'running' : 'answered', 'standalone', now, now);
  const tool = (name, summary, id, status = 'done') => ({ kind: 'tool', id, name, summary, status });
  const steps = [tool('read', 'index.ts', '1'), tool('edit', 'search.ts', '2'), tool('bash', 'pnpm test', '3')];
  const block = '```openui\n' + searchExample + '\n```';
  add('demo', 1, '笔记搜索与索引');
  turn('demo', 1, '如何组织笔记搜索？', '优先匹配标题。', 0, { steps: [tool('edit', 'src/index.ts', '1')] });
  turn('demo', 2, '按创建时间排序呢？', '按创建时间降序。', 1);
  turn('demo', 3, question, '排序规则已更新。\n\n' + block, 1, { steps: [tool('read', 'README.md', '1'), tool('edit', 'src/search.ts', '2'), steps[2]] });
  add('live', 2, '执行进度', true);
  const todos = ['检查排序逻辑', '加入编辑时间', '核对精确匹配', '验证离线模式'];
  turn('live', 1, question, '', 0, { streaming: true, steps: [...steps, tool('bash', 'pnpm run build', '4', 'failed')], todos: todos.map((title, i) =>
    ({ title, status: i < 2 ? 'done' : i === 2 ? 'in_progress' : 'pending' })) });
  add('md', 3, '普通回答');
  turn('md', 1, question, '同等相关度下，最近编辑的笔记优先。\n\n## 排序规则\n- 先匹配标题\n- 再按编辑时间排序\n\n## 例外情况\n没有编辑记录时，保留原有顺序。\n\n## 验证结果\n同名笔记测试通过。离线场景还未验证。\n\n## 相关文件\n- `search.ts` 排序逻辑\n- `index.ts` 索引入口', 0, { steps });
  add('final', 30, '定稿详情');
  turn('final', 1, '## 笔记搜索复审 **修复同步与排序**',
    '搜索排序与离线同步已更新。\n\n## 排序规则\n- 标题完全匹配的笔记排在前面。\n- 相关度相同时，优先显示最近编辑的笔记。\n\n## 离线同步\n- 离线编辑保留本地时间。\n- 恢复连接后，重新合并索引。\n\n## 验证结果\n同名笔记和离线编辑回归测试通过。多设备冲突待验证。', 0,
    { steps, boardDirected: true, readingVersion: 2, boardSketch: {
      title: '笔记搜索复审', nodes: [], notes: [], finalized: true,
      conclusion: { text: '两项回归通过，多设备冲突待验证。', quote: '同名笔记和离线编辑回归测试通过。多设备冲突待验证。' },
    } });
  add('review', 31, '分区复审');
  const facts = [
    ['同步检查', '离线编辑在恢复连接后保留原来的编辑时间。', 'passed'],
    ['多设备同时编辑同一条笔记时的冲突处理与回归复测', '两台设备同时保存时，较早的内容覆盖了新版本。', 'failed'],
    ['历史索引', '升级后旧笔记的索引需要单独验证。', 'pending'],
    ['搜索排序', '标题完全匹配的笔记已优先展示。', 'passed'],
    ['低速网络恢复后重新同步', '需要在设备上复测。', 'pending'],
  ];
  const conclusion = '搜索排序已修好，两台设备同时保存时仍可能丢失新内容。';
  const points = facts.map(([heading, text, status], index) => ({
    id: 'p' + (index + 1), kind: index === 4 ? 'next' : 'check', heading, text, status, source: index + 2, quote: text,
  }));
  turn('review', 1, '检查离线同步与搜索排序', [conclusion, ...points.map(p => p.text)].join('\n\n'), 0, {
    steps, boardDirected: true, readingVersion: 2,
    boardSketch: {
      layout: 'report', title: '搜索复审', nodes: [], notes: [], finalized: true, points,
      conclusion: { text: conclusion, quote: conclusion, source: 1 },
      evidenceRows: points.slice(0, 3).map((p, i) => ({
        id: p.id, scenario: p.heading, status: p.status, source: p.source,
        detail: [p.text, '两台设备同时保存，连续 3 次复现。', '尚未导入升级前的索引样本。'][i],
      })),
      flow: { nodes: ['本地编辑', '保存新版本', '更新索引'].map((label, i) => ({ id: 's' + i, label, quote: points[i].text, source: i + 2 })),
        edges: [{ from: 's0', to: 's1', label: '' }, { from: 's1', to: 's2', label: '' }] },
    },
  });
  add('flow', 4, '检索流程');
  turn('flow', 1, '从输入关键词到返回结果会经过哪些步骤？',
    '```openui\nroot = Card([hdr, flow])\nhdr = CardHeader("检索流程")\nflow = Steps([StepsItem("提取关键词", "按空格分隔输入。"), StepsItem("匹配笔记", "查找标题和正文。"), StepsItem("按时间排序", "同分时优先显示最近编辑的笔记。")])\n```', 0);
  add('tools', 5, '无计划执行', true);
  turn('tools', 1, question, '', 0, { streaming: true, steps: [
    tool('read', 'old.ts', '0', 'failed'), ...steps, tool('read', 'index.ts', '4'),
    tool('edit', 'index.ts', '5'), tool('bash', 'pnpm run build', '6', 'running'),
  ] });
  add('changes', 6, '排序对照');
  turn('changes', 1, '调整排序后有什么变化？', '## 修改前\n相关度相同的笔记按创建时间排序。\n\n## 修改后\n相关度相同的笔记按最近编辑时间排序。', 0);
  add('trend', 7, '延迟变化');
  const line = replayDeepSeek
    ? await readDeepSeekResponse('trends')
    : 'root = Card([CardHeader("延迟变化"), LineChart(["周一","周二","周三"],[Series("优化前",[128,102,120]),Series("优化后",[91,80,83])],"linear","日期","延迟（毫秒）")])';
  turn('trend', 1, '比较三天的延迟变化', '```openui\n' + line + '\n```', 0);
  add('pair', 8, '备份方式');
  const pair = replayDeepSeek
    ? await readDeepSeekResponse('compare')
    : 'root = Card([CardHeader("备份方式"), PairCompare("手动备份","自动备份",[CompareRow("触发方式","点击","每天"),CompareRow("导出 ZIP","支持","支持")])])';
  turn('pair', 1, '比较两种备份方式', '```openui\n' + pair + '\n```', 0);
  if (replayDeepSeek) {
    add('pipeline', 9, '日志处理');
    const pipeline = await readDeepSeekResponse('pipeline');
    turn('pipeline', 1, '说明日志处理流程', '```openui\n' + pipeline + '\n```', 0);
  }
  add('tabs', 10, '能力分类');
  turn('tabs', 1, '你都会什么', '```openui\n' + boardTopics + '\n```', 0);
  add('history', 13, '批量检查记录', true);
  turn('history', 1, '核对本次修改和测试结果', '', 0, { streaming: true, steps: longCallHistory() });
  for (const [key, number, title, sample] of [
    ['verification', 11, '离线验收', reportExample],
    ['metrics', 12, '版本指标', metricExample],
  ]) {
    const response = replayDeepSeek ? await readDeepSeekResponse(key) : sample;
    add(key, number, title);
    turn(key, 1, title, '```openui\n' + response + '\n```', 0);
  }
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('pi:team-thread-diff');
    ipcMain.handle('pi:team-thread-diff', (_event, threadId) => {
      const files = threadId === 'demo' ? ['src/index.ts', 'src/search.ts', 'search.test.ts', 'README.md']
        .map((path, i) => ({ path, status: i === 2 ? 'added' : 'modified', added: 2, removed: 0, binary: false })) : [];
      return { threadId, changed: !!files.length, files, totalAdded: files.length * 2, totalRemoved: 0, changedFiles: files.length, patch: '' };
    });
  });
  db.exec('COMMIT');
  db.close();
  const open = async (name, theme) => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'Studio' }).click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).click();
    await page.locator('.turn-card').first().waitFor();
  };
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
    const bad = await page.locator('.progress-diagram,.answer-panels,.answer-panel-text,.answer-file-grid,.board-reading,.answer-insight,.answer-insight article').evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(bad, []);
  };
  for (const theme of ['dark', 'light']) {
    await open('分区复审', theme);
    const card = page.locator('.turn-card');
    const report = card.locator('.board-sketch');
    await report.locator('.report-point').first().waitFor();
    assert.equal(await report.locator('[data-zone]').count(), 6);
    assert.equal(await report.locator('.report-point').first().getAttribute('data-status'), 'failed');
    await card.screenshot({ path: path.join(out, theme + '-review.png'), scale: 'css', animations: 'disabled' });
    await card.locator('.turn-heading').click();
    const modal = page.locator('.board-detail-modal .board-sketch');
    await modal.locator('.board-todo-item').waitFor();
    await modal.screenshot({ path: path.join(out, theme + '-zones.png'), scale: 'css', animations: 'disabled' });
    for (const width of [760, 472, 340]) {
      await modal.evaluate((el, w) => { el.style.width = w + 'px'; }, width);
      const overflow = await modal.locator('.board-zone,summary,.board-status-pill,.board-point-actions').evaluateAll(els =>
        els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth]));
      assert.deepEqual(overflow, []);
    }
    await modal.screenshot({ path: path.join(out, theme + '-narrow.png'), scale: 'css', animations: 'disabled' });
    const first = modal.locator('.report-point').first();
    await first.locator('summary').click();
    await first.locator('.board-cite-jump').click();
    const passage = modal.locator('[data-passage-id="3"]');
    await passage.waitFor();
    await page.waitForFunction(() => {
      const rect = document.querySelector('.wb-viewport [data-passage-id="3"]').getBoundingClientRect();
      const area = document.querySelector('.wb-viewport').getBoundingClientRect();
      return rect.top >= area.top && rect.bottom <= area.bottom;
    });
    await page.locator('.wb-viewport').screenshot({ path: path.join(out, theme + '-source.png'), scale: 'css' });
    await modal.getByText('阅读完整回答').click();
    assert.equal(await modal.locator('.board-passages-index').count(), 0);
    await page.locator('.board-detail-close').click();
  }
  await open('能力分类', 'dark');
  const node = page.locator('.turn-card[data-node-id=tabs1]');
  await node.getByRole('tab', { name: '文档与知识' }).click();
  await node.getByText('知识库沉淀').waitFor();
  assert.equal(await page.locator('.board-detail-modal').count(), 0);
  await shot('tabs-node');
  await open('离线验收', 'dark');
  const reportNode = page.locator('.turn-card .answer-checks');
  await reportNode.getByRole('button', { name: /^失败/ }).click();
  await reportNode.getByText(/503/).waitFor();
  assert.equal(await reportNode.locator('article').count(), 1);
  await shot('checks-filtered');
  await reportNode.getByRole('button', { name: /追问/ }).click();
  await page.waitForFunction(() => document.querySelector('.weave-composer-editor')?.textContent?.includes('同步'));
  assert.equal(await page.locator('.turn-card').count(), 1);
  await open('版本指标', 'dark');
  const metricNode = page.locator('.turn-card .answer-metrics');
  await metricNode.getByRole('button', { name: '变化率' }).click();
  await metricNode.getByText('基准为零').waitFor();
  await metricNode.getByText('缺测').waitFor();
  await shot('metrics-node');
  await open('笔记搜索与索引', 'dark');
  const current = page.locator('.turn-card[data-node-id=demo3]');
  await current.locator('.answer-panel').nth(3).waitFor();
  await current.locator('.answer-file-grid').waitFor();
  assert.equal(await page.locator('.turn-card').count(), 3);
  assert.equal(await page.locator('.turn-link').count(), 2);
  const summary = current.locator('.progress-diagram');
  assert.equal(await summary.locator('.progress-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await current.locator('.answer-panel').count(), 4);
  assert.doesNotMatch(await current.innerText(), /root =|SectionItem|pnpm test/);
  await shot('node');
  assert.equal(await summary.locator('.progress-drawer').count(), 0);
  assert.ok(await current.locator('.turn-content-scroll').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await summary.locator('.progress-toggle').click();
  assert.equal(await summary.locator('.progress-bucket').count(), 3);
  assert.match(await summary.locator('.progress-buckets').innerText(), /search.ts/);
  await summary.locator('.progress-toggle').click();
  await current.locator('.answer-focus').first().click();
  assert.equal(await current.locator('.answer-panel:visible').count(), 1);
  await current.locator('.answer-focus').first().click();
  assert.equal(await current.locator('.answer-panel:visible').count(), 4);
  await current.locator('.answer-file-grid button').filter({ hasText: 'src' }).click();
  await current.locator('.answer-file-grid').getByText('search.ts', { exact: true }).waitFor();
  await current.getByRole('button', { name: '全部文件' }).click();
  assert.equal(await page.locator('.board-detail-modal').count(), 0);
  await current.locator('.turn-heading').click();
  const detail = page.locator('.board-detail-modal');
  await detail.locator('.progress-toggle').waitFor();
  await detail.locator('.answer-panel').nth(3).waitFor();
  await detail.locator('.answer-file-grid button').filter({ hasText: 'src' }).click();
  await detail.locator('.answer-file-grid').getByText('search.ts', { exact: true }).waitFor();
  assert.doesNotMatch(await detail.locator('.answer-file-grid').innerText(), /index.ts/);
  await shot('detail');
  await detail.getByRole('button', { name: '全部文件' }).click();
  await detail.locator('.answer-file-grid').getByRole('button', { name: '查看文件 README.md' }).waitFor();
  assert.doesNotMatch(await detail.locator('.answer-file-grid').innerText(), /search.test.ts/);
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  await shot('fullscreen');
  await detail.getByRole('button', { name: '退出全屏' }).click();
  await detail.getByRole('tab', { name: '对话原文' }).click();
  await detail.locator('.board-detail-answer').getByText(/排序规则已更新/).first().waitFor();
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'detached' });
  await open('执行进度', 'dark');
  const progress = page.locator('.turn-card .progress-diagram');
  const toggle = progress.locator('.progress-toggle');
  await progress.getByText('1 次失败', { exact: true }).waitFor();
  await shot('active');
  await toggle.click();
  await progress.locator('.progress-task-list li[data-state=running]').waitFor();
  assert.equal(await progress.locator('.progress-task-list li[data-state=idle]').count(), 1);
  assert.equal(await progress.locator('.progress-log li[data-state=failed]').count(), 1);
  assert.match(await progress.locator('.progress-buckets strong[title*=失败]').getAttribute('title'), /1 次失败/);
  assert.doesNotMatch(await progress.innerText(), /pnpm/);
  await shot('calls');
  // Use the real renderer subscription. A late packet must not extinguish the third checkmark.
  const wire = async (seq, complete, patch = {}) => {
    const payload = { streaming: true, boardSeq: seq, steps, todos: todos.map((title, i) => ({
      title, status: i < complete ? 'completed' : i === complete ? 'in_progress' : 'pending',
    })), ...patch };
    const streamEvent = { id: 'live1a', content: patch.liveSketch ? '已核对排序逻辑。' : '', payload };
    await app.evaluate(({ BrowserWindow }, streamEvent) => BrowserWindow.getAllWindows()[0].webContents.send(
      'pi:team-state-changed', { kind: 'thread', id: 'live', streaming: true, streamEvent },
    ), streamEvent);
  };
  await wire(4, 3);
  await progress.locator('.progress-task-list li[data-state=done]').nth(2).waitFor();
  await wire(3, 1);
  await page.waitForTimeout(180);
  assert.equal(await progress.locator('.progress-task-list li[data-state=done]').count(), 3);
  await shot('live-transition');
  await wire(5, 4);
  await progress.locator('.progress-task-list li[data-state=done]').nth(3).waitFor();
  await toggle.click();
  // Both phases must stay visible while new drawing blocks arrive and while reading back.
  const activity = page.locator('.turn-card .turn-activity');
  const scroll = page.locator('.turn-content-scroll');
  const draw = (seq, count, step) => wire(seq, 4, {
    steps: [...steps, tool('edit', 'notes.ts', 'failed-edit', 'failed'), step],
    todos: [...todos, '校验离线缓存', '核对空搜索结果', '复查历史笔记', '同步索引文档', '运行搜索回归测试']
      .map((title, i) => ({ title, status: i < 8 ? 'completed' : 'in_progress' })),
    boardDirected: true, readingVersion: 2,
    liveSketch: { title: '笔记搜索 · 同名笔记按编辑时间排序', fromAnswer: true, nodes: [], notes: [], layout: 'steps',
      points: Array.from({ length: count }, (_, i) => ({
        id: 'p' + i, heading: '第 ' + (i + 1) + ' 组 · 搜索「项目周报」',
        text: `标题匹配度相同。周报 ${i + 1} 在 ${i + 1} 分钟前更新，排在昨天的周报之前。`, quote: '已核对排序逻辑。',
      })) },
  });
  await draw(6, 12, { kind: 'thinking', text: 'PRIVATE_REASONING' });
  await activity.getByText('正在分析').waitFor();
  await activity.getByText('画板编排中').waitFor();
  assert.doesNotMatch(await page.locator('.turn-card').innerText(), /PRIVATE_REASONING/);
  assert.equal(await scroll.locator('.progress-diagram, .notebook-status').count(), 0);
  const atEnd = () => page.waitForFunction(() => {
    const el = document.querySelector('.turn-content-scroll');
    return el.scrollTop > 50 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
  });
  await atEnd();
  const bar = await activity.boundingBox();
  const body = await scroll.boundingBox();
  assert.ok(bar.y >= body.y + body.height - 1 && bar.height < 48);
  await scroll.evaluate(el => { el.scrollTop = 30; });
  const latest = activity.getByRole('button', { name: '回到最新' });
  await latest.waitFor();
  await draw(7, 14, tool('read', 'search.ts', 'next', 'running'));
  await activity.getByText('search.ts', { exact: true }).waitFor();
  await toggle.click();
  await activity.getByRole('list', { name: '最近操作' }).waitFor();
  assert.equal(await scroll.evaluate(el => el.scrollTop), 30);
  const expanded = await activity.boundingBox();
  assert.ok(Math.abs(expanded.y + expanded.height - bar.y - bar.height) < 1);
  const reduced = await scroll.boundingBox();
  assert.ok(reduced.y + reduced.height <= expanded.y + 1 && reduced.height < body.height);
  assert.ok(await activity.locator('.progress-task-list').evaluate(el =>
    el.querySelector('[data-state=running]').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1));
  const captureProgress = name => page.locator('.turn-card').screenshot({
    path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled',
  });
  await page.mouse.move(0, 0);
  await captureProgress('progress-scrolled');
  const log = activity.locator('.progress-log');
  assert.equal(await log.locator('li[data-state=running]').count(), 0);
  assert.equal(await log.locator('li').count(), 4);
  assert.equal(await log.locator('li').first().locator('code').innerText(), 'notes.ts');
  assert.match(await activity.locator('.progress-buckets').innerText(), /改动 1 个文件/);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await activity.screenshot({ path: path.join(out, 'execution-' + theme + '.png'), scale: 'css', animations: 'disabled' });
  }
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  const turnContent = page.locator('.turn-card .turn-content');
  await turnContent.evaluate(el => el.style.width = '390px');
  await activity.screenshot({ path: path.join(out, 'execution-narrow.png'), scale: 'css', animations: 'disabled' });
  const singleLine = rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1 && row.clientHeight === 30);
  assert.ok(await activity.locator('.progress-task-list li').evaluateAll(singleLine));
  assert.ok(await activity.locator('.progress-task-list li[data-state=running]').evaluate(row =>
    row.getBoundingClientRect().bottom <= row.parentElement.getBoundingClientRect().bottom + 1));
  await activity.getByRole('button', { name: '操作记录' }).click();
  await log.waitFor();
  assert.ok(await log.locator('li').evaluateAll(singleLine));
  await page.mouse.move(0, 0);
  await activity.screenshot({ path: path.join(out, 'execution-narrow-log.png'), scale: 'css', animations: 'disabled' });
  await activity.getByRole('button', { name: /任务进度/ }).click();
  assert.equal(await log.isVisible(), false);
  const filter = activity.locator('.progress-filter');
  await filter.click();
  assert.equal(await log.locator('li').count(), 1);
  assert.equal(await log.locator('code').innerText(), 'notes.ts');
  await filter.click();
  assert.equal(await log.locator('li').count(), 4);
  assert.equal(await scroll.evaluate(el => el.scrollTop), 30);
  await page.keyboard.press('Escape');
  await activity.locator('.progress-drawer').waitFor({ state: 'detached' });
  await turnContent.evaluate(el => el.style.removeProperty('width'));
  const overflow = await activity.evaluate(el => {
    const content = el.closest('.turn-content');
    content.style.width = '390px';
    const excess = Math.max(...[el, el.querySelector('.progress-root')].map(box => box.scrollWidth - box.clientWidth));
    content.style.removeProperty('width');
    return excess;
  });
  assert.ok(overflow <= 1, 'the activity row should fit a narrow viewport');
  await latest.click();
  await atEnd();
  await latest.waitFor({ state: 'detached' });
  await captureProgress('progress-latest');
  await page.locator('.turn-card .turn-heading').click();
  const dock = detail.locator('.turn-activity');
  await dock.getByText('画板编排中').waitFor();
  assert.equal(await detail.locator('.wb-viewport .progress-diagram, .wb-viewport .notebook-status').count(), 0);
  await dock.locator('.progress-toggle').click();
  for (const full of [false, true]) {
    if (full) await detail.locator('.board-detail-fullscreen').click();
    await dock.locator('.progress-drawer').waitFor();
    const view = await detail.locator('.wb-viewport').boundingBox();
    const footer = await dock.boundingBox();
    const panel = await detail.locator('.board-detail-body[data-view=diagram]').boundingBox();
    assert.ok(Math.abs(view.y + view.height - footer.y) < 1);
    assert.ok(Math.abs(footer.y + footer.height - panel.y - panel.height) < 1);
    assert.ok(footer.height < panel.height / 2);
    await shot(full ? 'progress-fullscreen' : 'progress-detail');
  }
  await page.keyboard.press('Escape');
  await dock.locator('.progress-drawer').waitFor({ state: 'detached' });
  await detail.locator('.board-detail-close').click();
  await open('无计划执行', 'dark');
  await progress.locator('.progress-chip.is-danger').waitFor();
  await shot('tools');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  assert.equal(await progress.locator('.progress-task-list').count(), 0);
  assert.equal(await progress.locator('.progress-log li[data-state=failed] code').innerText(), 'old.ts');
  assert.match(await progress.locator('.progress-buckets').innerText(), /查阅与检索 3 次/);
  await toggle.click();
  assert.equal(await progress.locator('.progress-drawer').count(), 0);
  await open('批量检查记录', 'dark');
  await page.locator('.turn-card .turn-heading').click();
  const history = detail.locator('.progress-diagram');
  await history.locator('.progress-toggle').click();
  await checkCallSummary(history);
  await shot('calls-expanded');
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  await checkCallSummary(history);
  await shot('calls-expanded-fullscreen');
  await page.keyboard.press('Escape');
  await open('定稿详情', 'dark');
  const final = page.locator('.turn-card');
  await final.locator('.board-conclusion-card summary').waitFor();
  await final.locator('.sketch-full[open] .answer-panel').nth(2).waitFor();
  assert.doesNotMatch(await final.locator('.turn-heading').innerText(), /##|\*\*/);
  await final.screenshot({ path: path.join(out, 'answer-expanded.png'), scale: 'css', animations: 'disabled' });
  await final.locator('.turn-heading').click();
  await detail.locator('.board-conclusion-card summary').click();
  await detail.locator('.board-conclusion-card blockquote').waitFor();
  await detail.locator('.sketch-full[open] .answer-panel').nth(2).waitFor();
  assert.equal(await detail.locator('.turn-activity, .sketch-excerpt').count(), 0);
  await detail.locator('.board-detail-close').click();
  await open('普通回答', 'dark');
  await page.locator('.answer-panel').nth(3).waitFor();
  await shot('markdown');
  await open('延迟变化', 'dark');
  const plot = page.locator('.turn-card .answer-trend-plot');
  const firstDot = plot.locator('circle[class$="-line-chart-dot"]').first();
  await firstDot.waitFor();
  await shot('trend');
  const visible = await page.locator('.turn-content-scroll').boundingBox();
  const values = await page.locator('.turn-card .answer-interval').boundingBox();
  assert.ok(values.y + values.height <= visible.y + visible.height, 'the full comparison should fit in the node');
  // The SDK listens on a transparent overlay over the actual SVG points.
  const dot = await firstDot.boundingBox();
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  const changes = page.locator('.turn-card .answer-trend-readings b');
  assert.deepEqual((await changes.allTextContents()).sort(), ['−11', '−26']);
  assert.equal(await detail.count(), 0);
  await page.locator('.turn-heading').click();
  const previous = detail.getByRole('button', { name: '上一区间' });
  await previous.click();
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  const fullChanges = detail.locator('.answer-trend-readings b');
  assert.deepEqual((await fullChanges.allTextContents()).sort(), ['−11', '−26']);
  await previous.press('ArrowRight');
  assert.deepEqual((await fullChanges.allTextContents()).sort(), ['+18', '+3']);
  await shot('trend-fullscreen');
  await resizeToolHost(app, page, 1060, 740);
  await open('检索流程', 'light');
  await page.locator('.answer-panels[data-layout=steps] .answer-panel').nth(2).waitFor();
  await shot('flow');
  await open('排序对照', 'light');
  await page.locator('.answer-panels[data-layout=compare] .answer-next').waitFor();
  await shot('compare');
  if (replayDeepSeek) {
    await open('日志处理', 'dark');
    await page.locator('.turn-card').getByRole('button', { name: '逐步查看' }).click();
    const nav = page.locator('.turn-card .answer-path button');
    await nav.nth(2).click();
    await nav.nth(2).press('ArrowRight');
    await page.locator('.turn-card .answer-panel[data-focused]').filter({ hasText: /重复/ }).waitFor();
    await shot('pipeline');
    await page.locator('.turn-card .turn-heading').click();
    await detail.getByRole('button', { name: '全屏', exact: true }).click();
    await detail.getByRole('button', { name: '逐步查看' }).waitFor();
    assert.equal(await detail.locator('.answer-panel:visible').count(), 6);
    await detail.getByText('逐步查看', { exact: true }).click();
    await detail.locator('.answer-path button').last().click();
    await detail.locator('.answer-panel[data-focused]').filter({ hasText: /报表/ }).waitFor();
    await shot('pipeline-fullscreen');
  }
  await open('备份方式', 'dark');
  const cmp = page.locator('.turn-card .answer-compare');
  await cmp.getByRole('button', { name: '交换左右两栏' }).click();
  assert.match(await cmp.locator('thead th').first().innerText(), /自动/);
  await cmp.getByText('隐藏相同项 · 1').click();
  await shot('differences');
  await cmp.locator('tbody button').first().click();
  await page.waitForFunction(() => document.querySelector('.weave-composer-editor')?.textContent?.includes('进一步比较'));
  assert.equal(await page.locator('.turn-card').count(), 1);
  await shot('compare-draft');
  assert.deepEqual(errors, []);
  console.log('Board node, branches, progress with and without tasks, comparison draft, answer panels, changes, detail and steps passed.');
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
