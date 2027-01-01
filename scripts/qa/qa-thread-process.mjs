// Exercise the shipped renderer with a local trace. Commands are fixture strings only.
import assert from 'node:assert/strict';
import { runAnswerAction } from './fixtures/room-launch.mjs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { checkTraceMotion } from './thread-disclosure-motion.mjs';
import { checkWorkstreamHover } from './thread-workstream-hover.mjs';

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/thread-process-'));
console.log(output);
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'secondary');
const shell = (command, status = 'completed') => ({
  kind: 'tool', name: 'command_execution', arguments: { command }, status, output: '本地示例结果',
});
const note = text => ({ kind: 'text', text });
const steps = [
  { kind: 'thinking', text: 'PRIVATE' },
  note('我先核对项目入口和工作区改动，看看哪些模块可以并行开发。'),
  shell('ls -la'),
  { ...shell('git status --short'), output: ' M electron/main/domains/team/team-thread-store.cjs' },
  shell('cat README.md'),
  note('工作区里有一处未提交的改动，涉及 `team-thread-store.cjs`。我会对照调用关系，确认它会影响哪些任务。'),
  shell('rg -n teamThreadStore electron/main'),
  shell('cat docs/architecture.md'),
  shell('git diff'),
  { ...shell('pnpm test'), output:'# tests 26\n# pass 26\n# fail 0' },
  { kind: 'tool', name: 'team_propose_plan', arguments: { summary: '按模块依赖拆分开发与验证任务' }, status: 'completed' },
];
const live = [
  note('我会先确认文档里的入口和当前代码是否一致。'),
  shell('ls -la'),
  shell('cat README.md'),
  shell('git status --short'),
  shell('cat missing.md', 'failed'),
  shell('pnpm test'),
  shell('rg -n feature web/src', 'running'),
];
// Dense history with no narration. The two identical Git checks on either
// side of an error are different events and must never be deduplicated.
const thought = text => ({ kind: 'thinking', text });
const mixed = [
  thought('先检查项目入口。'),
  shell('ls -la'),
  { kind: 'tool', name: 'glob', arguments: { pattern: 'pom.xml' }, status: 'completed' },
  thought('核对说明和当前分支。'),
  shell('cat README.md; echo ---; cat .gitignore'),
  shell('git status --short; echo ---; git log --oneline -5'),
  thought('查阅模块目录。'),
  shell('git ls-tree HEAD; echo ---; ls -la modules'),
  thought('定位配置文件。'),
  shell('cat README.md && echo --- && cat pom.xml | head -160'),
  shell('find . -path ./node_modules -prune -o -type f \\( -name "application*.yml" \\)'),
  thought('核对开发配置。'),
  shell('cat server/config/application.yml 2>/dev/null'),
  shell('cat server/config/application-dev.yml 2>/dev/null'),
  shell('cat server/pom.xml && echo --- && cat Dockerfile 2>/dev/null'),
  thought('确认运行要求。'),
  shell('sed -n 160,500p pom.xml'),
  shell('git status --short'),
  shell("python3 - <<'EOF'\nprint('sample')\nEOF", 'failed'),
  shell('git status --short'),
  thought('检查开发环境。'),
  shell('echo "== active profile ==" && grep -n active application.yml 2>/dev/null'),
  shell('echo "== recent log ==" && head -40 logs/console.log'),
  shell('java -version 2>&1; echo ---; mvn -version 2>&1'),
  thought('检查服务进程。'),
  shell('ps -p 1234 -o pid,lstart,command | cut -c1-500', 'failed'),
  shell('tail -60 logs/console.log | cut -c1-230'),
  shell("grep -n 'active' config/application.yml"),
  thought('核对配置来源。'),
  shell('lsof -a -p 1234 -d cwd 2>/dev/null | tail -2'),
  shell("sed -n '300,330p' config/workspace.xml"),
  shell("rg -n 'profiles' server/"),
  thought('查阅服务日志。'),
  shell("awk '/started/{f=1} f' logs/console.log"),
  shell('grep -rn startup src'),
  shell('cat config/database.yml'),
  thought('查阅启动类。'),
  shell("rg -n 'SpringApplication' modules"),
  shell('git check-ignore -v config/local.yml'),
  shell('ls -la server/src/main'),
  shell('cat server/src/main/Application.java'),
  thought('准备给出结论。'),
];
const identify = (step, i) => ({ ...step, id: 'step-' + i });
const issues = [];
let app, page;
try {
  await mkdir(cwd);
  await mkdir(other);
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1320, 980, {
    development: process.argv.includes('--dev'), extraArgs: ['--weave-qa-hidden'],
  }));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  page.on('pageerror', error => issues.push(error.message));
  const database = path.join(profile, 'studio.sqlite');
  const now = await seedSpatialPages(page, database, cwd, other);
  const db = new DatabaseSync(database);
  const answer = '建议先定下线程存储接口，再并行开发工作台和对话视图。现有的 **26 项测试全部通过**。' +
    (process.env.WEAVE_QA_MOTION === '1' ? [
      '', '## 分工建议',
      '### 线程存储',
      '先核对工作区已有的改动，确定线程、消息和执行记录之间的关联方式。',
      '### 工作台',
      '按线程展示最近的任务和当前状态。点击任务后，直接定位到对应的对话。',
      '### 对话视图',
      '按时间展示进展和回复。工具调用默认收起，展开后能查看命令和执行结果。',
      '## 联调检查',
      '从工作台打开同一条线程，检查任务状态和消息顺序是否一致。',
    ].join('\n\n') : '');
  db.exec("UPDATE weave_team_threads SET engine_id='codex' WHERE id='live'");
  db.exec("UPDATE weave_team_threads SET engine_id='pi-studio' WHERE id='map'");
  const update = db.prepare('UPDATE weave_team_thread_events SET content=?,payload_json=? WHERE id=?');
  const mixedAnswer = '已核对项目入口与开发配置，进程状态还需要确认。';
  const longAnswer = '已完成只读调研，未修改任何文件。以下是桌面应用架构与前后端通信的完整梳理。';
  const checks = Array.from({ length: 81 }, (_, i) => shell('cat src/module-' + i + '.ts', i === 50 ? 'failed' : 'completed'));
  const seed = db.prepare(`INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
    VALUES(?,'map',1,?,?,?,1,?)`);
  seed.run('edit-q', 'user_message', '更新文档标题。', '{}', now - 3901000);
  seed.run('edit-a', 'agent_turn', '已更新文档标题。', JSON.stringify({
    finalContent: '已更新文档标题。',
    steps: [{ kind: 'tool', name: 'edit', arguments: { path: 'README.md' },
      patch: '@@ -1 +1 @@\n-# Demo\n+# Weave', status: 'completed' }].map(identify),
  }), now - 3900000);
  seed.run('history-q', 'user_message', '帮我梳理一下前端架构。', '{}', now - 3834000);
  seed.run('history-a', 'agent_turn', longAnswer, JSON.stringify({
    durationMs: 234000, finalContent: longAnswer,
    steps: [
      note('先核对应用入口。'), ...checks.slice(0, 40),
      note('已确认入口，接着核对消息桥接。'), ...checks.slice(40),
    ].map(identify),
  }), now - 3600000);
  update.run('帮我核对当前项目的启动条件。', '{}', 'last-q');
  update.run(mixedAnswer, JSON.stringify({ finalContent: mixedAnswer, steps: mixed.map(identify) }), 'last-a');
  update.run('帮我梳理项目依赖，给一份分工计划。', '{}', 'map-q');
  update.run(answer, JSON.stringify({ durationMs: 84000,
    turnMetrics: { requestCount: 5, totalTokens: 12500, avgTps: 42.8, avgTtftMs: 401, modelDurationMs: 54321 },
    steps: [...steps, note(answer)].map(identify) }), 'map-a');
  const prelude = thought('PRIVATE');
  update.run('', JSON.stringify({ streaming: true, streamSeq: 1, steps: [prelude].map(identify) }), 'live-a');
  db.close();
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  async function open(title) {
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).first().click();
    await page.locator('.spatial-board-card').filter({ hasText: title }).first().click();
    await page.locator('.t2-chat-feed').waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(20, 32);
  }
  const theme = value => page.evaluate(value => { document.documentElement.dataset.theme = value; }, value);
  const chat = page.locator('.t2-chat-shell');
  const reply = chat.locator('#turn-map-a');
  const block = reply.locator('.room-workstream');
  const groups = block.locator('.narrative-group-trigger');
  const rows = block.locator('.narrative-step-list .narrative-step-trigger');
  async function check(name, turn = reply) {
    await page.mouse.move(20, 32);
    await turn.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(240);
    const overflow = await turn.locator('.thread-work-history > summary,.room-workstream,.narrative-branch,.narrative-step-line,.narrative-step-trigger,.narrative-stream-summary').evaluateAll(
      els => els.filter(el => el.scrollWidth > el.clientWidth + 8).map(el => el.className));
    assert.deepEqual(overflow, [], name);
    const box = await turn.boundingBox();
    console.log(name, box.width, box.height);
    if (process.env.WEAVE_QA_SCREEN && name !== 'narrow-details') {
      const clip = { x: box.x - 14, y: box.y - 12, width: box.width + 28, height: box.height + 12 };
      await page.screenshot({ path: path.join(output, name + '.png'), clip });
    }
  }

  await open('了解应用架构');
  await theme('dark');
  const editHistory = chat.locator('#turn-edit-a .thread-work-history');
  assert.equal(await editHistory.evaluate(node => node.open), false);
  const editSummary = editHistory.locator(':scope > summary');
  await editSummary.click();
  const editRow = editHistory.locator('.narrative-flat-list .narrative-step.is-edit');
  const editTrigger = editRow.locator('.narrative-step-trigger');
  assert.equal(await editTrigger.getAttribute('aria-expanded'), 'false');
  await editTrigger.click();
  await editRow.locator('.narrative-step-body').waitFor();
  assert.equal(await editTrigger.getAttribute('aria-expanded'), 'true');
  await editSummary.click();
  await editRow.locator('.narrative-step-body').waitFor({ state: 'detached' });
  const long = chat.locator('#turn-history-a');
  const compact = long.locator('.thread-work-history > summary');
  await check('compact-dark', long);
  assert.match(await compact.getAttribute('aria-label'), /执行过程.*81 次工具调用.*1 次失败.*耗时 3m 54s/);
  assert.doesNotMatch(await compact.innerText(), /工具调用|次失败|耗时/);
  const failureTotal = compact.locator('.thread-disclosure-failure:visible');
  assert.equal(await failureTotal.innerText(), '1');
  const foldedWidth = (await compact.boundingBox()).width;
  console.log('Folded summary width', foldedWidth);
  assert.ok(foldedWidth < 180);
  const answerTop = async () => (await long.locator('.t2-msg-markdown').boundingBox()).y;
  const beforeHover = await answerTop();
  await compact.hover();
  await page.getByRole('tooltip').filter({ hasText: '81 次工具调用 · 1 次失败 · 耗时 3m 54s' }).waitFor();
  assert.equal((await compact.boundingBox()).width, foldedWidth);
  assert.equal(await answerTop(), beforeHover);
  await theme('light');
  await check('compact-light', long);
  await compact.focus();
  await page.keyboard.press('Space');
  await long.locator('.room-workstream').waitFor();
  assert.doesNotMatch(await compact.innerText(), /工具调用|次失败|耗时/);
  assert.match(await compact.innerText(), /用时 3分 54秒/);
  assert.equal(await failureTotal.count(), 0);
  const longGroups = long.locator('.narrative-group-trigger');
  assert.deepEqual(await longGroups.locator(':scope > span:first-of-type').allTextContents(), ['已读取 40 个文件', '已读取 40 个文件']);
  assert.equal(await longGroups.first().locator('.narrative-failure').count(), 0);
  assert.equal(await longGroups.last().locator('.narrative-failure:visible').innerText(), '1 次失败');
  await chat.evaluate(el => { el.style.maxWidth = '360px'; });
  await check('compact-open', long);
  await compact.click();
  assert.equal(await failureTotal.innerText(), '1');
  await chat.evaluate(el => { el.style.maxWidth = ''; });
  await theme('dark');
  const history = reply.locator('.thread-work-history');
  const summary = history.locator('summary').first();
  assert.equal(await history.getAttribute('open'), null);
  assert.match(await summary.getAttribute('aria-label'), /8 次工具调用.*耗时 1m 24s/);
  assert.equal(await summary.locator('.thread-disclosure-failure').count(), 0);
  assert.doesNotMatch(await summary.innerText(), /次工具调用|耗时/);
  assert.match(await summary.innerText(), /用时 1分 24秒/);
  await check('compact-success');
  const author = await reply.locator('.t2-msg-agent-head').boundingBox();
  const duration = await summary.boundingBox();
  assert.ok(author.x + author.width <= duration.x && Math.abs(
    author.y + author.height / 2 - duration.y - duration.height / 2) <= 2,
  'The execution disclosure belongs to the right of the author in the same row');
  if (process.env.WEAVE_QA_SCREEN) {
    for (const mode of ['light', 'dark']) {
      await theme(mode);
      await reply.screenshot({ path: path.join(output, 'reply-metrics-' + mode + '.png'), scale: 'css', animations: 'disabled' });
    }
  }
  await checkTraceMotion({ app, page, reply, long, output });
  assert.equal(await block.isVisible(), false);
  await summary.focus();
  await page.keyboard.press('Enter');
  await block.waitFor();
  assert.doesNotMatch(await summary.innerText(), /工具调用/);
  assert.ok((await block.boundingBox()).width >= (await reply.boundingBox()).width - 2,
    'Expanded execution details span the reading column');
  const plain = await reply.innerText();
  const ordered = ['思考过程', '我先核对', '已检查工作区 2 次，读取 README.md', '工作区里', '已搜索「teamThreadStore」', '建议先'];
  const left = await reply.locator('.narrative-journal-note, .t2-msg-markdown').evaluateAll(els =>
    els.map(el => el.getBoundingClientRect().left));
  assert.equal(new Set(left).size, 1, 'Progress and final answer share one text column');
  let last = -1;
  for (const piece of ordered) {
    const index = plain.indexOf(piece);
    assert.ok(index > last && index === plain.lastIndexOf(piece), 'out of order or missing ' + piece + '\n' + plain);
    last = index;
  }
  assert.doesNotMatch(plain, /PRIVATE|git status|pnpm test/);
  const reasoning = block.getByRole('button', { name: '思考过程', exact: true });
  const reasoningText = block.locator('.narrative-thought-md');
  assert.equal(await reasoning.getAttribute('aria-expanded'), 'false');
  assert.equal(await reasoningText.count(), 0);
  await reasoning.click();
  assert.equal(await reasoningText.innerText(), 'PRIVATE');
  await reasoning.click();
  await reasoningText.waitFor({ state: 'detached' });
  assert.deepEqual(await groups.evaluateAll(els => els.map(el => el.ariaExpanded)), ['false','false']);
  assert.equal(await rows.count(), 0);
  await check('dark');
  await theme('light');
  await check('light');
  await groups.first().focus();
  await page.keyboard.press('Enter');
  assert.equal(await rows.count(), 3);
  assert.equal(await groups.last().getAttribute('aria-expanded'), 'false');
  assert.match(await block.innerText(), /工作区有未提交的改动/);
  await groups.last().click();
  assert.equal(await rows.count(), 8);
  assert.match(await block.innerText(), /26 项测试通过/);
  await check('expanded');
  const gaps = await block.evaluate(stream => {
    const boxes = Array.from(stream.children, el => el.getBoundingClientRect());
    return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
  });
  assert.deepEqual(gaps, [14, 14, 14, 14], 'Default space between thinking, updates and tool groups');
  for (const mode of ['light', 'dark']) {
    await theme(mode);
    await checkWorkstreamHover(groups.first(), mode);
    await checkWorkstreamHover(rows.nth(3), mode, async () => {
      if (process.env.WEAVE_QA_SCREEN) {
        // Locator screenshots can re-center the block and move the hovered row.
        const clip = await block.boundingBox();
        assert.ok(clip);
        await page.screenshot({ path: path.join(output, 'hover-' + mode + '.png'), clip, scale: 'css' });
      }
    });
  }
  await rows.nth(1).click();
  const details = block.locator('.activity-tool-body');
  assert.ok((await details.innerText()).includes('git status --short'));
  assert.match(await details.innerText(), /team-thread-store/);
  await chat.evaluate(el => { el.style.maxWidth = '420px'; });
  await theme('dark');
  await check('narrow-details');
  await rows.nth(1).click();
  await groups.first().click();
  await block.locator('.narrative-group').first().locator('.narrative-branch').waitFor({ state: 'detached' });
  assert.equal(await rows.count(), 5);
  await groups.last().click();
  await check('narrow');
  assert.equal(await rows.count(), 0);
  const toolbar = reply.locator('.message-actions');
  const buttons = toolbar.getByRole('button');
  // The standalone fixture has no workspace reader or canvas navigation.
  assert.deepEqual(await buttons.evaluateAll(els => els.map(el => el.ariaLabel)),
    ['复制回答', '从这里继续', '更多回答操作', '查看本轮用量详情']);
  assert.equal(await page.locator('.studio-status-bar').count(), 0);
  const metrics = toolbar.locator('.reply-metrics');
  assert.match(await metrics.getAttribute('aria-description'), /5 次模型调用.*42.8 tok.s.*12,500 tokens/);
  assert.deepEqual(await metrics.locator('span').allTextContents(), ['平均 42.8 tok/s', '12.5K tokens']);
  assert.equal(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  const checkMetrics = async visible => {
    await toolbar.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    assert.equal(await metrics.evaluate(node => node.checkVisibility({ checkOpacity: true })), visible);
  };
  await page.mouse.move(2, 2);
  await checkMetrics(false);
  await reply.locator('.t2-msg-markdown').hover();
  await checkMetrics(true);
  assert.equal(await buttons.evaluateAll(els => new Set(els.map(el => el.offsetTop)).size), 1);
  if (process.env.WEAVE_QA_SCREEN) {
    await reply.screenshot({ path: path.join(output, 'reply-actions.png'), scale: 'css' });
  }
  await page.mouse.move(2, 2);
  await toolbar.getByRole('button', { name: '更多回答操作' }).press('Tab');
  assert.ok(await metrics.evaluate(el => el.matches(':focus-visible')));
  await checkMetrics(true);
  await metrics.blur();
  await checkMetrics(false);
  await chat.evaluate(el => { el.style.maxWidth = ''; });
  await summary.click();
  await block.waitFor({ state: 'hidden' });
  const dense = chat.locator('#turn-last-a');
  const denseHistory = dense.locator('.thread-work-history');
  assert.equal(await denseHistory.evaluate(node => node.open), false);
  await denseHistory.locator('summary').click();
  const trace = dense.locator('.room-workstream');
  await trace.waitFor();
  const title = trace.locator('.narrative-group-trigger');
  assert.equal(mixed.filter(step => step.name === 'command_execution').length, 29);
  assert.match(await title.getAttribute('aria-label'), /30 次工具调用 · 2 次失败/);
  assert.match(await title.innerText(), /2 次失败/);
  assert.equal(await trace.locator('.narrative-step').count(), 0);
  await check('mixed', dense);
  await title.click();
  assert.equal(await trace.locator('.narrative-step-trigger .narrative-failure').count(), 2);
  const topRows = trace.locator('.narrative-step-list > li');
  assert.equal(await topRows.count(), 30);
  await trace.getByRole('button', { name: '逐条查看' }).click();
  assert.equal(await topRows.count(), mixed.length);
  const failures = await topRows.evaluateAll(rows => rows.flatMap((row, i) => row.querySelector('.narrative-failure') ? [i] : []));
  assert.deepEqual(failures, mixed.flatMap((step, i) => step.status === 'failed' ? [i] : []));
  for (const [i, step] of mixed.entries()) {
    const row = topRows.nth(i);
    const trigger = row.locator('.narrative-step-trigger');
    await trigger.click();
    if (step.kind === 'thinking') assert.equal(await row.locator('.narrative-thought-md').innerText(), step.text);
    else if (step.arguments.command) assert.ok((await row.locator('.activity-tool-body').innerText()).includes(step.arguments.command), step.arguments.command);
    else assert.match(await trigger.innerText(), /pom\.xml/);
    await trigger.click();
  }
  console.log('Original records:', mixed.length, 'failure positions:', failures.map(i => i + 1));
  await trace.getByRole('button', { name: '仅看工具' }).click();
  assert.equal(await topRows.count(), 30);
  await trace.locator('.narrative-collapse-foot').click();
  await topRows.first().waitFor({ state: 'detached' });
  assert.equal(await topRows.count(), 0);
  assert.ok(await title.evaluate(el => el === document.activeElement));
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await open('梳理工作区文档');
  const running = chat.locator('#turn-live-a');
  let streamSeq = 1;
  async function advance(parts, todos) {
    const streamEvent = { id: 'live-a', content: parts.filter(s => s.kind === 'text').map(s => s.text).join('\n\n'),
      payload: { streaming: true, streamSeq: ++streamSeq, steps: parts.map(identify), todos } };
    await app.evaluate(({ BrowserWindow }, streamEvent) => {
      BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed',
        {kind:'thread', id:'live', streaming:true, streamEvent});
    }, streamEvent);
  }
  await running.locator('.room-workstream.is-live').waitFor();
  const liveHistory = running.locator('.thread-work-history');
  const status = chat.locator('.thread-reply-progress:has(+ .weave-composer--chat) .narrative-live-status');
  await status.getByText('正在思考', { exact: true }).waitFor();
  assert.equal(await running.locator('.narrative-live-status').count(), 0);
  await running.locator('.narrative-step.is-thinking').getByText('思考过程', { exact: true }).waitFor();
  await advance([prelude, live[0]]);
  await running.locator('.t2-msg-markdown').getByText(/我会先确认/).waitFor();
  assert.equal(await running.locator('.narrative-step.is-thinking').isVisible(), true);
  assert.equal(await liveHistory.count(), 0);
  await status.getByText('正在回复', { exact: true }).waitFor();
  await advance([prelude, ...live]);
  await running.getByText('正在搜索「feature」').waitFor();
  assert.match(await running.innerText(), /我会先确认/);
  assert.doesNotMatch(await running.innerText(), /rg -n|pnpm test|PRIVATE/);
  assert.equal(await running.locator('.narrative-step').count(), 0);
  await check('live', running);
  assert.equal(await running.locator('.narrative-live-status').count(), 0);
  assert.match(await running.locator('.narrative-group-title').innerText(), /正在搜索「feature」/);
  assert.match(await running.locator('.narrative-group-trigger').getAttribute('aria-label'), /6 次工具调用/);
  await running.locator('.narrative-group-trigger').click();
  assert.equal(await running.locator('.narrative-step.is-running').count(), 1);
  assert.equal(await running.locator('.narrative-step-trigger .narrative-failure').count(), 1);
  const collapse = running.getByRole('button', { name: '收起详情' });
  for (const narrow of [false, true]) {
    await chat.evaluate((el, small) => { el.style.maxWidth = small ? '420px' : ''; }, narrow);
    await theme(narrow ? 'light' : 'dark');
    await check(narrow ? 'live-narrow' : 'live-expanded', running);
    const spacing = await running.locator('.narrative-group-trigger, .narrative-step-trigger, .narrative-collapse-foot')
      .evaluateAll(rows => {
        const centers = rows.map(row => {
          const box = row.getBoundingClientRect();
          return box.top + box.height / 2;
        });
        return centers.slice(1).map((y, i) => y - centers[i]);
      });
    assert.equal(spacing.length, 7);
    assert.ok(Math.min(...spacing) >= 32 && Math.max(...spacing) - Math.min(...spacing) <= 1,
      'Uneven tool rows: ' + spacing.join(', '));
    const layout = await collapse.evaluate(button => {
      const row = button.previousElementSibling.lastElementChild.querySelector('.narrative-step-trigger');
      const text = document.createRange();
      text.selectNodeContents(button.lastChild);
      const rect = button.getBoundingClientRect();
      const prev = row.getBoundingClientRect();
      return {
        offset: text.getBoundingClientRect().left - row.querySelector('.narrative-step-copy').getBoundingClientRect().left,
        gap: rect.top - prev.bottom,
        heightDiff: rect.height - prev.height,
      };
    });
    assert.deepEqual(layout, { offset: 0, gap: 0, heightDiff: 0 });
  }
  await collapse.press('Enter');
  assert.equal(await running.locator('.narrative-group-trigger').getAttribute('aria-expanded'), 'false');
  // Same turn, no reload. A completed action or a streamed reply is not a final receipt.
  await chat.evaluate(el => { el.style.maxWidth = ''; });
  const progress = [prelude, ...live.slice(0,-1), shell('rg -n feature web/src'),
    note('已定位到功能入口。我会继续核对文档中的启动步骤。'),
    {kind:'compaction', manual:false, status:'completed'}, shell('cat docs/setup.md')];
  await advance(progress);
  await running.getByText('上下文已自动压缩').waitFor();
  const journal = running.locator('.room-workstream');
  const final = '启动步骤与当前实现一致。README 中引用的 missing.md 不存在，需要更新链接。';
  assert.equal(await liveHistory.count(), 0);
  assert.equal(await journal.locator('.narrative-journal-note:visible').count(), 2);
  await check('progress', running);
  const tasks = [{ id: 1, subject: '确认入口', status: 'completed' }, { id: 2, subject: '检查链接', status: 'in_progress' }];
  await advance([...progress, note('启动步骤与当前实现一致。')], tasks);
  await running.locator('.t2-msg-markdown').getByText('启动步骤与当前实现一致。').waitFor();
  const checklist = running.locator('.conversation-reply-body > .turn-todo-card');
  await checklist.getByText('1/2', { exact: true }).waitFor();
  assert.equal(await page.locator('.t2-chat-shell > .turn-todo-card').count(), 0);
  await checklist.locator('.turn-todo-toggle').press('Enter');
  await checklist.locator('[aria-current="step"]').waitFor();
  assert.equal(await liveHistory.count(), 0);
  assert.equal(await journal.locator('.narrative-journal-note:visible').count(), 2);
  await check('answer-streaming', running);
  assert.equal(await running.locator('.reply-metrics').count(), 0);
  await journal.locator('.narrative-group-trigger').first().click();
  await journal.locator('.narrative-branch').first().waitFor();
  const done = new DatabaseSync(database);
  try {
    done.prepare("UPDATE weave_team_thread_events SET resolved=1,content=?,payload_json=? WHERE id='live-a'")
      .run(final, JSON.stringify({streaming:false, streamSeq:++streamSeq, durationMs:68000, hasAnswer:true,
        engineId: 'codex', model: 'gpt-5', codexUsage: { scope: 'turn', protocol: 'stream-json' },
        turnMetrics: {totalTokens: 3600, inputTokens: 1200, cacheReadTokens: 2000, outputTokens: 400, reasoningOutputTokens: 121},
        toolCalls: live.filter(step => step.kind === 'tool').map(step => ({ ...step, summary: step.arguments.command })),
        todos: tasks.map(task => ({...task, status: 'completed'})),
        steps:[...progress, note(final)].map(identify)}));
    done.prepare("UPDATE weave_team_threads SET display_state='ready',internal_substate='ready_for_review' WHERE id='live'").run();
  } finally { done.close(); }
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread', id:'live'});
  });
  await running.locator('.t2-msg-markdown').getByText(final).waitFor();
  await checklist.getByText('2/2', { exact: true }).waitFor();
  assert.equal(await checklist.locator('.turn-todo-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await liveHistory.evaluate(node => node.open), false);
  assert.equal(await journal.isVisible(), false);
  assert.equal(await running.locator('.narrative-live-status').count(), 0);
  await status.waitFor({state: 'detached'});
  await check('answer-complete', running);
  assert.deepEqual(await running.locator('.reply-metrics span').allTextContents(), ['3.6K tokens']);
  await liveHistory.locator(':scope > summary').click();
  await journal.getByText('上下文已自动压缩').waitFor();
  assert.equal(await journal.locator('.narrative-journal-note:visible').count(), 2);
  assert.doesNotMatch(await journal.innerText(), /PRIVATE/);
  const settledGroup = journal.locator('.narrative-group-trigger').first();
  assert.equal(await settledGroup.getAttribute('aria-expanded'), 'false');
  await settledGroup.click();
  await journal.locator('.narrative-branch').first().waitFor();
  assert.equal(await running.getByText(final).count(), 1);
  await running.getByText(final).hover();
  await runAnswerAction(running, '查看本轮网络与模型调用');
  const usage = page.locator('.t2-turn-requests-drawer .req-external-detail');
  await usage.getByText('cat missing.md').waitFor();
  assert.match(await usage.innerText(), /3,600/);
  assert.match(await usage.innerText(), /121 个推理/);
  assert.doesNotMatch(await usage.innerText(), /PRIVATE|本地示例结果/);
  if (process.env.WEAVE_QA_SCREEN) {
    await page.locator('.t2-turn-requests-drawer').screenshot({ path: path.join(output, 'external-detail.png'), scale: 'css', animations: 'disabled' });
  }
  console.log('Same turn: live → streaming answer → settled → reopened');
  assert.deepEqual(issues, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'error.png'), scale: 'css', timeout: 3000 }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(process.env.WEAVE_QA_SCREEN ? profile : output, { recursive: true, force: true });
}
