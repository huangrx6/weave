// Exercise the real assistant transcript → IPC → board card path without a model request.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop, configureTestModel } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/board-live/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'BoardLive');
await mkdir(cwd);
await writeFile(path.join(cwd, 'preview.md'), 'Board file opened correctly');
let app, page;
try {
  ({ app, page } = await launchTestDesktop(cwd, profile, 1440, 940));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({timeout: 25000});
  await configureTestModel(page, cwd, 'http://127.0.0.1:1/v1');
  await app.evaluate(async ({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: 'BoardLive' });
    const team = require('./electron/main/domains/team/index.cjs');
    team.saveTeamSettings({ boardAutoDraw: false, boardModelRef: 'local' });
    team.setThreadExecutorForTest(({ onTranscriptUpdate, onSteerReady, prompt }) => new Promise(resolve => {
      globalThis.lastPrompt = prompt;
      onSteerReady(({ text }) => { globalThis.extraText = text; });
      if (prompt.includes('仅接入两条云端路径')) {
        // A solver continuing a legacy thread might imitate a prior UI
        // fence. Keep its prose, but never mount the program in a new round.
        resolve({ status: 'completed', summary: '**B → A，仅接入两条云端路径。**\n~~~openui\nroot = Card([CardHeader("只属于旧协议")])\n~~~' });
        return;
      }
      globalThis.publishFrame = (text, done) => {
        const transcript = [{ role: 'assistant', content: [
          { type: 'thinking', thinking: 'PRIVATE_REASONING' }, { type: 'text', text },
        ] }];
        onTranscriptUpdate(transcript);
        if (done) resolve({ status: 'completed', transcript });
      };
    }));
    const thread = await team.createAndStartThread(cwd, {
      title: '参考图上传问题', prompt: '为什么 make_picture 只能收到文字，参考图在哪一层被拦住了？', isolation: 'workspace', engineId: 'pi-studio',
    });
    // Replay an old inline diagram for backward compatibility. The next
    // turn below uses the current protocol and must ignore inline UI.
    globalThis.replayLegacy = () => {
      const first = team.listThreadEvents(thread.id).find(e => e.kind === 'agent_turn');
      team.updateThreadEvent(first.id, { payload: { readingVersion: 1 } });
    };
    // Synthetic receipts in this isolated profile exercise the real request IPC
    // and completion notification, without sending a prompt or paying a provider.
    globalThis.seedBoardCalls = () => {
      const studio = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
      const usage = require('./electron/main/domains/usage/request-events.cjs');
      const turn = team.listThreadEvents(thread.id).findLast(e => e.kind === 'agent_turn');
      const at = turn.payload.startedAt;
      const conversationId = '9000001';
      studio.insertConversation({ id: conversationId, publicId: 'team-task-' + thread.id + '-branch-' + turn.id,
        workspace: cwd, kind: 'durable' });
      studio.db.exec(`CREATE TABLE IF NOT EXISTS weave_durable_submissions
        (conversation_id INTEGER, request_id TEXT, status TEXT, record TEXT)`);
      studio.db.prepare(`INSERT INTO weave_durable_submissions(conversation_id,request_id,status,record)
        VALUES (?, ?, 'done', '{}')`).run(Number(conversationId), turn.id);
      const options = { database: studio, allCatalogs: [] };
      const metrics = { providerId: 'qa', at, finishedAt: at + 1, durationMs: 1 };
      for (const phase of ['sketch', 'check', 'final']) {
        usage.recordBoardDiagramRequest({ ...metrics, thread, modelId: 'artist', answerId: turn.id,
          redrawId: 'qa-' + phase, phase, outcome: phase === 'final' ? 'invalid_sketch' : 'applied',
          stopReason: phase === 'final' ? 'length' : 'stop' }, options);
      }
      globalThis.resumeBoard = () => {
        const { appendThreadEvent } = require('./electron/main/domains/team/team-thread-store.cjs');
        team.updateThreadEvent(turn.id, { payload: { interrupted: true, continuation: 'blocked' } });
        const startedAt = Date.now();
        const after = appendThreadEvent(thread.id, {
          kind: 'agent_turn', content: '续跑后确认两条。', resolved: true, turnNo: turn.turnNo,
          payload: {
            userEventId: turn.payload.userEventId, startedAt, durationMs: 10, trigger: 'resume', hasAnswer: true,
            boardDirected: true, boardArtist: 'qa/artist', readingVersion: 2,
            steps: [{ kind: 'tool', id: 'r', name: 'edit', status: 'completed', arguments: { path: 'after.ts' } }],
            boardSketch: { nodes: [], notes: [], title: '续跑结果', finalized: true,
              conclusion: { text: '确认两条', quote: '续跑后确认两条。' } },
          },
        });
        usage.recordBoardDiagramRequest({ ...metrics, at: startedAt, finishedAt: startedAt + 1, thread,
          answerId: after.id, modelId: 'artist', redrawId: 'resume', phase: 'final', outcome: 'applied' }, options);
      };
      globalThis.recordBoardMain = taskId => usage.handleCompletedModelRequest({
        ...metrics, modelId: 'primary', conversationId, requestId: 'qa-' + taskId, taskId, status: 'done',
      }, options);
    };
    globalThis.seedSavedSketch = async (state) => {
      await team.waitForTeamExecutionsForTest();
      const turn = team.listThreadEvents(thread.id).findLast(e => e.kind === 'agent_turn');
      if (turn.payload.readingVersion !== 2) throw new Error('Expected the artist-owned board protocol');
      team.updateThreadEvent(turn.id, { payload: {
        boardDirected: true, boardArtist: 'qa/artist',
        steps: [{ kind: 'tool', id: 'r', name: 'read', status: 'completed', summary: 'preview.md', arguments: { path: 'preview.md' } }],
        boardSketch: {
        finalIssue: state === 'partial' ? 'length' : undefined,
        finishing: state === 'finishing',
        finalized: state === 'final',
        conclusion: state === 'final' ? { text: '按范围接入', quote: '仅接入两条云端路径。' } : undefined,
        points: [{ id: 'p1', heading: '范围', text: state === 'legacy' ? '已过期的过程注释' : '保留两条路径', quote: '仅接入两条云端路径。' }],
        title: '云端路径', nodes: [{ id: 'step', text: '传入图片', icon: 'cloud', detail: '只改两条' }],
        notes: [], columns: ['路径', '数量'], rows: [
          { id: 'a', cells: ['A', '1'] }, { id: 'b', cells: ['B', '1'], before: ['', '3'] },
        ],
      } } });
    };
  }, cwd);
  await app.evaluate(() => globalThis.replayLegacy());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByRole('menuitemradio', { name: /项目空间|桌面/ }).first().click();
  }
  await page.locator('.spatial-folder-open').filter({hasText: 'BoardLive'}).click();
  await page.locator('.spatial-board-card').first().click();
  const surface = page.locator('.turn-surface').first();
  await surface.waitFor();
  let answer = '';
  const publish = async (part, done = false) => {
    answer += part;
    await app.evaluate((_, args) => globalThis.publishFrame(...args), [answer, done]);
  };

  page.setDefaultTimeout(7000);
  const identity = page.locator('.spatial-header-slot .t2-thread-identity');
  const info = identity.getByRole('button', { name: /线程信息/ });
  await info.waitFor();
  assert.ok((await identity.boundingBox()).width < 104);
  await info.press('Enter');
  const menu = page.getByRole('menu', { name: '线程信息' });
  await menu.getByText(/线程 #1/).waitFor();
  await menu.getByRole('menuitem', { name: /复制工作目录路径/ }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.mouse.move(1100, 813);
  await page.locator('.spatial-header').first().screenshot({
    path: path.join(output, 'header.png'), animations: 'disabled',
  });
  const shot = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  const crop = async name => page.screenshot({
    path: path.join(output, name + '.png'), scale: 'css', clip: await surface.boundingBox(),
  });
  const pen = surface.locator('.ink-pen[data-active]');
  await publish('我在核对两条生图路径和传参方式。');
  await surface.getByText('我在核对两条生图路径和传参方式。').first().waitFor();
  assert.equal(await pen.count(), 0, 'Public prose alone does not start the drawing pen');
  const inputPaths = surface.locator('.board-question-map[data-kind=routes]');
  await inputPaths.getByText('make_picture', { exact: true }).waitFor();
  await inputPaths.locator('.question-route[data-uncertain]').getByText('参考图').waitFor();
  assert.equal(await surface.locator('.sketch-brief').count(), 0);
  await page.waitForTimeout(310);
  await shot('start');
  await crop('question-routes');
  const fullPrompt = surface.locator('.sketch-question-full');
  await fullPrompt.locator('summary').click();
  await fullPrompt.getByText(/为什么 make_picture 只能收到文字/).waitFor();
  await fullPrompt.locator('summary').click();
  await fullPrompt.locator('.markdown').waitFor({ state: 'detached' });
  await publish('\n\n~~~openui\nroot = Card([hdr, flow, paths, reasons])\nhdr = CardHeader("参考图没有传给模型")\nflow = ArchitectureFlow("生图请求路径", [FlowNode("tool", "make_picture", "只收 prompt"), FlowNode("adapter", "image-model.ts", "只有文本"), FlowNode("api", "生图 API", "无参考图")], [FlowEdge("tool","adapter","文本"), FlowEdge("adapter","api","文本")],"LR")\n');
  const flow = surface.locator('.answer-flow');
  await flow.waitFor();
  await pen.waitFor();
  const stable = await flow.elementHandle();
  await surface.locator('.ink-pen[data-tracing]').waitFor({ state: 'attached' });
  await publish('paths = Table([Col("路径", ["make_picture", "设计界面"]), Col("能否接收参考图", ["不能，只收 prompt", "可以，传入图片"])])\n');
  const table = surface.locator('.answer-table');
  await table.waitFor();
  await page.waitForTimeout(550);
  const wide = await table.boundingBox();
  await shot('wide');
  await publish('reasons = Stack([Callout("info", "原因", "工具入口只接收文字。"), Callout("warning", "待确认", "是否接入参考图？")], "row", "m")\n');
  const note = surface.locator('.answer-notice').last();
  await note.waitFor();
  await page.waitForTimeout(700);
  const narrow = await table.boundingBox();
  const box = await note.boundingBox();
  const nib = await pen.boundingBox();
  await shot('notes');
  console.log({ wide, narrow, box, nib });
  assert.ok(narrow.width < wide.width * .8 && narrow.x + narrow.width < box.x);
  assert.ok(nib && nib.x > box.x && nib.x < box.x + box.width && nib.y + 33 >= box.y && nib.y + 33 <= box.y + box.height);
  assert.ok(await stable.evaluate(node => node.isConnected));
  assert.doesNotMatch(await surface.innerText(), /PRIVATE_REASONING|openui|FlowNode|CardHeader/);
  await crop('layout');
  const appearance = await page.evaluate(() => {
    const el = document.documentElement;
    const initial = el.dataset.theme;
    el.dataset.theme = 'dark';
    return initial;
  });
  await page.waitForTimeout(300);
  await crop('dark');
  await page.evaluate(theme => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, appearance);
  const editor = page.getByLabel('画板追问与指令');
  await editor.click();
  await editor.fill('先对照设计界面的参数。');
  await editor.press('Enter');
  await surface.locator('.ink-supplement').waitFor();
  assert.equal(await app.evaluate(() => globalThis.extraText), '先对照设计界面的参数。');
  assert.equal(await page.locator('.turn-surface').count(), 1);
  await page.waitForTimeout(380);
  await shot('steer');
  await publish('~~~\n\n```pi-decision\n{"question":"给 make_picture 加参考图吗？","options":["接入两条云端路径","接入全部四条路径","暂不修改"]}\n```', true);
  const q = surface.locator('.ink-decision');
  await q.waitFor();
  assert.equal(await surface.locator('.turn-activity').count(), 0);
  await page.waitForTimeout(350);
  const viewport = await surface.locator('.turn-content-scroll').boundingBox();
  const card = await q.boundingBox();
  assert.ok(card.y >= viewport.y && card.y + card.height <= viewport.y + viewport.height, JSON.stringify({ viewport, card }));
  const confirm = q.getByRole('button', { name: '确认并继续' });
  assert.equal(await confirm.isEnabled(), false);
  await q.getByRole('button', { name: /两条云端/ }).click();
  assert.equal(await q.getByLabel('你的决定').inputValue(), '接入两条云端路径');
  assert.equal(await page.locator('.board-detail-modal:visible').count(), 0);
  await page.waitForTimeout(350);
  await shot('choose');
  assert.equal(await q.evaluate(el => getComputedStyle(el.closest('.board-reading')).backgroundImage), 'none');
  await crop('decision');
  await q.getByLabel('你的决定').fill('仅接入两条云端路径');
  await confirm.click();
  await q.waitFor({ state: 'detached' });
  await page.locator('.turn-surface').nth(1).waitFor();
  assert.match(await app.evaluate(() => globalThis.lastPrompt), /仅接入两条云端路径/);
  // A cold reload may resolve the Markdown chunk after the scene mounts.
  const restored = page.locator('.turn-surface .board-sketch');
  const board = page.locator('.spatial-board-card').first();
  const project = page.locator('.spatial-folder-open').filter({hasText: 'BoardLive'}).first();
  const reloadSketch = async state => {
    if (state !== 'resume') await app.evaluate((_, value) => globalThis.seedSavedSketch(value), state);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await restored.or(project).or(board).first().waitFor();
    if (!await restored.isVisible()) {
      if (!await board.isVisible() && await project.isVisible()) await project.click();
      await restored.or(board).first().waitFor();
      if (!await restored.isVisible()) await board.click();
    }
    await restored.waitFor();
    assert.equal(await restored.getAttribute('data-settled'), state === 'finishing' ? null : 'true');
  };
  await reloadSketch('finishing');
  const status = page.locator('.turn-activity');
  await status.getByText('回答已完成').waitFor();
  await status.getByText('画板定稿中').waitFor();
  await status.locator('.notebook-loader').waitFor();
  assert.equal(await restored.locator('.notebook-status').count(), 0);
  await page.locator('.turn-card').last().screenshot({
    path: path.join(output, 'finishing.png'), scale: 'css', animations: 'disabled',
  });
  await reloadSketch('legacy');
  assert.equal(await status.count(), 0);
  await restored.getByText('草稿（未定稿）', { exact: true }).waitFor();
  assert.equal(await restored.locator('.sketch-story').count(), 0);
  await restored.getByText(/画板未定稿 · 以下为主模型原文/).waitFor();
  await restored.getByRole('button', { name: '重新生成图解' }).click();
  await page.getByText(/当前未开启 AI 图解/).first().waitFor();
  await reloadSketch('final');
  assert.equal(await status.count(), 0);
  await restored.getByText('已定稿', { exact: true }).waitFor();
  await restored.locator('.board-conclusion-card').getByText('按范围接入').waitFor();
  await restored.locator('.sketch-full[open] .sketch-answer').waitFor();
  await restored.getByText('回答原文', { exact: true }).click();
  assert.equal(await restored.locator('.sketch-answer').isVisible(), false);
  await restored.getByText('回答原文', { exact: true }).click();
  await restored.locator('.sketch-answer').waitFor();
  await page.locator('.turn-card .turn-heading').last().click();
  const dialog = page.locator('.board-detail-modal');
  await dialog.locator('.sketch-full[open] .sketch-answer').waitFor();
  await dialog.locator('.board-detail-close').click();
  await reloadSketch('partial');
  await restored.locator('.sketch-story').getByText('保留两条路径').waitFor();
  await restored.getByText(/画板定稿达到输出上限/).waitFor();
  await restored.locator('.sketch-finish:visible').waitFor();
  assert.equal(await restored.locator('.sketch-data tbody tr:first-child td:first-child').textContent(), 'B');
  assert.equal(await restored.locator('.sketch-data .sketch-revised').getAttribute('title'), '原值：3');
  assert.equal(await restored.locator('.sketch-data del').count(), 0);
  assert.equal(await restored.locator('.sketch-finish[data-animate]').count(), 0);
  const geometry = await restored.evaluate(async el => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.reducedMotion = 'true';
    el.style.width = '472px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      line: el.querySelector('.sketch-finish').offsetWidth,
      overflow: el.scrollWidth - el.clientWidth,
      stacked: el.querySelector('.sketch-answer').getBoundingClientRect().top >= el.querySelector('table').getBoundingClientRect().bottom,
    };
  });
  assert.ok(geometry.line > 120 && geometry.overflow <= 1 && geometry.stacked, JSON.stringify(geometry));
  console.log('Saved board, dark narrow layout and complete underline passed', geometry);
  await app.evaluate(() => globalThis.seedBoardCalls());
  await page.locator('.turn-heading').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '调用记录' }).click();
  const drawer = page.locator('.t2-turn-requests-drawer');
  await drawer.getByRole('tab', { name: /画板试算/ }).waitFor();
  await drawer.getByRole('tab', { name: /画板草图/ }).waitFor();
  await drawer.getByRole('tab', { name: /画板定稿.*输出达上限/ }).locator('.is-limited').waitFor();
  await app.evaluate(() => globalThis.recordBoardMain('1'));
  await drawer.getByRole('tab', { name: /主对话/, selected: true }).waitFor();
  await drawer.getByRole('tab', { name: /画板草图/ }).click();
  await app.evaluate(() => globalThis.recordBoardMain('2'));
  await drawer.getByText('共 5 次 · 主对话 2 · 画板 3').waitFor();
  assert.equal(await drawer.getByRole('tab', { name: /主对话/ }).count(), 2);
  assert.equal(await drawer.getByRole('tab', { name: /画板草图/, selected: true }).count(), 1);
  await shot('turn-requests');
  console.log('Board request drawer passed with two late main requests and retained selection.');
  const detail = page.locator('.board-detail-modal:visible');
  await page.locator('.turn-surface').first().press('Enter');
  await detail.getByText('旧版图解 · 主模型生成', { exact: true }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  const latest = page.locator('.turn-surface').last();
  await latest.getByRole('button', { name: '查看文件 preview.md' }).click();
  await page.getByText('Board file opened correctly', { exact: true }).first().waitFor();
  await page.locator('.turn-heading').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '查看详情' }).click();
  await detail.getByText('绘图模型 · artist', { exact: true }).waitFor();
  assert.equal(await detail.locator('.studio-openui').count(), 0);
  assert.doesNotMatch(await detail.innerText(), /只属于旧协议/);
  await detail.getByRole('button', { name: '查看文件 preview.md' }).click();
  await detail.waitFor({ state: 'hidden' });
  await page.getByText('Board file opened correctly', { exact: true }).first().waitFor();
  await shot('preview-file');

  // The open drawer was anchored to the old attempt. A later drawing for
  // the same question must refresh it, even with a different answer ID.
  await page.locator('.turn-heading').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '调用记录' }).click();
  await drawer.getByText('共 5 次 · 主对话 2 · 画板 3').waitFor();
  await app.evaluate(() => globalThis.resumeBoard());
  await drawer.getByText('共 6 次 · 主对话 2 · 画板 4').waitFor();
  assert.equal(await drawer.getByRole('tab', { name: /第 1 次执行/ }).count(), 5);
  await drawer.getByRole('tab', { name: /第 2 次执行/ }).waitFor();
  await reloadSketch('resume');
  assert.equal(await page.locator('.turn-surface').count(), 2);
  await latest.getByText('续跑结果', { exact: true }).waitFor();
  await latest.getByRole('button', { name: '查看文件 preview.md' }).waitFor();
  await latest.getByRole('button', { name: '查看文件 after.ts' }).waitFor();
  await latest.locator('.board-version-btn').getByText('执行记录 · 2 次').click();
  const history = latest.locator('.reading-previous');
  await history.getByText(/第 1 次执行 · 已中断 · 查看当时的画板/).click();
  await history.getByText('云端路径', { exact: true }).waitFor();
  await history.getByText('保留两条路径', { exact: true }).waitFor();
  await shot('resume');
  console.log('Resumed node retained both sets of files, the earlier drawing and all six requests.');
  assert.deepEqual(errors, []);
  console.log('Live board passed: public stream, stable layout, pen, steering, in-place decision and continuation.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, {recursive: true, force: true});
}
