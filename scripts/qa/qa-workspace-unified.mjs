// Runs the visible development desktop against the existing Weave profile.
// Requires the repository's Vite server and configured local Weave roles.
// Uses real model quota. The room, answers, board and tasks stay in the app.
// --batch-review <project> creates a fresh, real DeepSeek collaboration with DevCheck and SpecCheck.
// Add --dispatch to approve a verified read-only plan, return one task, accept and reopen the new room.
// --send sends a real ordered follow-up. --diagram checks in-place IUI. --explain-pause also pauses a new diagram.
// --solo verifies consecutive turns with just the workspace manager. Add --send for a board follow-up.
// --solo --wire checks the selected card's follow-up button without sending a message.
// --pending opens a fresh manual assignment and cancels only that assignment.
// --solo --send --branch checks toolbar dragging and branches from the first of three turns.
// --group requests a real read-only plan. Inspect it first, then repeat with --dispatch.
// --group --shared previews the two dispatched answers with their common parent.
// --summary checks real member and workspace menus, responsive summaries and persistent tabs.
// --summary --tab-layout also checks both themes and the shared file tab strip.
// --summary --populated reads the existing cosine acceptance room without sending anything.
// --summary --populated --memory samples six member and panel cycles in that same room.
// --summary --remove creates a separate room and removes only its newly invited idle QA member.
// --screens records the QA example in .qa/summary-member-check or .qa/board-turns-check.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';
import { sampleWorkspaceMemory } from './workspace-memory.mjs';

async function capture(locator, name) {
  if (process.argv.includes('--screens')) {
    await locator.screenshot({ path: (summary ? '.qa/summary-member-check/' : '.qa/board-turns-check/') + name + '.png', scale: 'css' });
  }
}

const diagram = process.argv.includes('--diagram') || process.argv.includes('--explain-pause');
const solo = process.argv.includes('--solo');
const group = process.argv.includes('--group');
assert.ok(!solo || !group, '每次只验收一个工作空间');
const summary = process.argv.includes('--summary');
const remove = summary && process.argv.includes('--remove');
const populated = summary && process.argv.includes('--populated');
const memory = process.argv.includes('--memory');
assert.ok(!memory || populated, '内存检查只读已有工作空间，请用 pnpm run qa:memory');
assert.ok(!summary || (!solo && !group && !(remove && populated)), '摘要验收使用独立工作空间');
const batch = process.argv.includes('--batch-review');
assert.ok(!batch || (!summary && !solo && !group && !diagram), '单卡验收使用独立工作空间');
const room = batch ? '协作单卡验收 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }).replaceAll(':', '')
  : summary && !populated ? '成员与摘要 · 工作空间验收' + (remove ? ' ' + Date.now() : '') : group ? '两种讲法 · 画板协作验收' : solo ? '单智能体 · 画板链路验收' : '余弦怎么理解 · 工作空间验收';
const project = batch ? process.argv[process.argv.indexOf('--batch-review') + 1] : 'weave';
assert.ok(project && !project.startsWith('--'), '请传入验收项目名称');
const participants = batch ? ['DevCheck', 'SpecCheck'] : solo ? [] : ['产品经理', '界面设计师'];
const questions = [
  '不调用工具，用两句话向小学生解释余弦 cos，举一个生活里的例子。只回答，不做项目操作。',
  '不调用工具，用两句话描述如何画图理解余弦 cos。只回答，不做项目操作。',
];
const { child, connect, close: closeDesktop } = launchDevDesktop();
const errors = [];
let page;
try {
  page = await connect();
  page.on('pageerror', e => errors.push(e.message.slice(0,180)));
  page.setDefaultTimeout(30000);
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.locator('.t2-thread-tabs [aria-label="' + name + '"]').first().click();
  const member = name => page.locator('.collab-nav-row').filter({ hasText: name }).first().click();
  const ready = async () => {
    await page.locator('.spatial-shell').waitFor({ timeout: 120000 });
    await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout: 90000 });
  };
  await ready();
  const folders = page.locator('.spatial-folder-open:visible');
  if (!await folders.count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await folders.filter({ has: page.getByText(project, { exact: true }) }).click();
  await button('新建工作空间').waitFor();
  if (!batch) await page.locator('.spatial-board-card').first().waitFor();
  assert.equal(await button('更多启动方式').count(), 0);
  const record = page.locator('.spatial-board-card').filter({ has: page.getByText(room, { exact: true }) });
  if (await record.count()) {
    assert.ok(!batch, '单卡验收不能复用同名工作空间');
    assert.ok(!remove, '移除验收只能使用本次创建的工作空间');
    await record.locator('.spatial-board-open').click();
  } else {
    assert.ok(!populated, '请先运行常规工作空间验收生成真实对话');
    await button('新建工作空间').click();
    await page.getByLabel('工作空间名称', { exact: true }).fill(room);
    if (batch) {
      await page.locator('.room-create-lead .pi-select-trigger:enabled').click();
      await page.locator('.room-leaders [role=option]').filter({ has: page.getByText('项目经理', { exact: true }) }).click();
    }
    for (const name of participants) {
      const choice = page.getByRole('checkbox', { name, exact: true });
      await choice.click();
    }
    await button('创建并进入').click();
  }
  await page.locator('.collab-nav').waitFor({ timeout: 90000 });
  assert.equal(await page.locator('.t2-thread-tabs [aria-label="对话"]').count(), 0);
  console.log('已进入', room);
  if (batch) {
    const { checkBatchReview } = await import('./fixtures/batch-review.mjs');
    await checkBatchReview({ page, room, participants });
  } else if (memory) await checkMemory(member);
  else if (summary) await checkSummary({ button, tab, member });
  else if (group) await checkDispatch({ button, tab, member });
  else if (solo) await checkSingle({ button, tab, member });
  else await checkMembers({ button, tab, member });
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    if (summary) console.log('当前标签', await page.locator('.rw-tabs:visible [role=tab], .collab-nav-row[aria-current=page], .action-menu:visible [role=menuitem]').allInnerTexts().catch(() => []));
    await capture(page, 'failure').catch(() => {});
    console.log('画板状态', await page.locator('.ws-notice:visible, .ws-open-node [role=alert], .ws-diagram-status, .ws-diagram-view > [role=status], .board-message [role=alert], .ws-confirm [role=alert], .ws-card .ws-request-state').allInnerTexts().catch(() => []));
  }
  if (errors.length) console.warn('渲染错误', errors);
  throw error;
} finally {
  await closeDesktop();
}

async function checkDispatch({ button, tab, member }) {
  await member('项目经理');
  const message = '请通过正式任务分工向现有两位成员各派发一个独立的只读分析任务，生成待批准的计划。产品经理用滑梯举例解释余弦，界面设计师用单位圆描述余弦。每人只回复一句话，最后由你用两句话汇总。不要读取、修改文件或调用外部工具。';
  const input = page.getByLabel('继续对话', { exact: true });
  await input.waitFor();
  const chat = page.locator('.t2-chat-shell:visible');
  const asked = chat.locator('.t2-msg-user').filter({ hasText: message});
  if (!await asked.count()) {
    assert.equal(await chat.locator('.t2-msg-user').count(), 0);
    assert.equal((await input.evaluate(n => n.value ?? n.innerText)).trim(), '');
    await input.fill(message);
    await input.press('Enter');
  }
  await asked.waitFor();
  await tab('画板');
  const board = page.locator('.ws-board:visible');
  const nodes = board.locator('.ws-card[data-kind=source]');
  const parent = nodes.filter({ has: page.locator('.ws-question').filter({ hasText: message})});
  await parent.waitFor({ timeout: 60000});
  const rootId = await parent.getAttribute('data-card-id');
  if (await nodes.count() === 1) {
    await parent.locator('.ws-card-head').dblclick();
    const editor = board.locator('.ws-round-body .team-plan-editor:visible');
    await editor.waitFor({ timeout: 95000});
    await editor.getByRole('button', { name: '批准并派发'}).and(page.locator(':enabled')).waitFor();
    await capture(editor, 'plan');
    const tasks = editor.locator('.plan-task');
    assert.equal(await tasks.count(), 2);
    for (const name of participants) {
      const row = tasks.filter({ hasText: name});
      assert.equal(await row.count(), 1);
      const expand = row.locator('[aria-label^="编辑分工"]');
      if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click();
      await row.locator('.plan-task-form:visible').waitFor();
      const fields = await row.locator('input.plan-task-title, textarea').evaluateAll(els => els.map(el => el.value));
      if (!process.argv.includes('--dispatch')) console.log(name, fields);
      assert.match(await row.locator('.plan-task-form').innerText(), /只读分析/);
      assert.match(fields.join(' '), /余弦|cos/i);
      assert.match(fields.join(' '), name === '产品经理' ? /滑梯/ : /单位圆/);
      assert.equal(await row.locator('.plan-task-paths').count(), 0);
    }
    if (process.argv.includes('--dispatch')) {
      await editor.getByRole('button', { name: '批准并派发'}).click();
      await editor.waitFor({ state: 'hidden'});
    }
    await button('收起节点').click();
  }
  if (process.argv.includes('--dispatch') || await nodes.count() > 1) {
    await nodes.nth(2).waitFor({ timeout: 70000});
    await board.locator('.ws-stage').click({ button: 'right', position:{x: 10, y: 10}});
    await page.getByRole('menuitem', { name: '定位到全部'}).click();
    if (await nodes.and(page.locator('[data-state=running]')).count()) await capture(board,'dispatch');
    const arrows = board.locator('.ws-lines path[data-from="' + rootId + '"]');
    assert.equal(await arrows.count(), 2);
    for (const name of participants) {
      const card = nodes.filter({ has: page.locator('.ws-card-head').filter({ hasText: name})});
      assert.equal(await card.count(), 1);
      assert.match(await card.locator('.ws-card-head').innerText(), /项目经理/);
      await card.and(page.locator('[data-state=complete]')).waitFor({ timeout: 120000});
    }
    await parent.locator('.ws-card-head').dblclick();
    const body = board.locator('.ws-round-body');
    await body.waitFor();
    const state = await parent.getAttribute('data-state');
    if (state === 'stopped' && process.argv.includes('--resume')) {
      await body.getByRole('button',{name:'继续执行', exact:true}).click();
      console.log('从原卡继续中断的项目经理汇总');
    }
    // A completed proposal can precede the summary by several seconds.
    await page.waitForFunction(() => {
      const replies = document.querySelectorAll('.ws-round-body .t2-msg-markdown[data-event-id]');
      if (replies.length < 2) return false;
      const last = replies[replies.length - 1].innerText;
      return last.includes('滑梯') && last.includes('单位圆');
    }, null, { timeout: 110000});
    await parent.and(page.locator('[data-state=complete]')).waitFor({ timeout: 60000});
    const receipts = body.locator('.thread-reports');
    await receipts.locator('summary').click();
    await receipts.locator('.thread-report-row:visible').nth(1).waitFor();
    assert.equal(await receipts.locator('.thread-report-row').count(), 2);
    for (const name of participants) assert.ok((await receipts.innerText()).includes(name));
    await capture(body.locator('.thread-activity').filter({ has: page.locator('.thread-reports[open]') }), 'receipts');
    await receipts.locator('summary').click();
    await capture(board, 'summary');
    assert.match(await parent.innerText(), /滑梯|单位圆/);
    await button('收起节点').click();
    assert.equal(await nodes.count(), 3);
    assert.equal(await arrows.count(), 2);
    await page.mouse.move(50, 50);
    await capture(board, 'team');
    console.log('项目经理批准派发两名成员并完成汇总，保留三个节点和两条派发线');
    if (process.argv.includes('--shared')) {
      const product = nodes.filter({ has: page.locator('.ws-card-head').filter({ hasText: '产品经理'})});
      const designer = nodes.filter({ has: page.locator('.ws-card-head').filter({ hasText: '界面设计师'})});
      await designer.locator('.ws-card-head').click({ button: 'right'});
      await page.getByRole('menuitem',{name:'追问',exact:true}).click();
      const draft = page.locator('.board-message:visible');
      await draft.waitFor();
      assert.match(await draft.locator('.board-recipient').innerText(), /界面设计师/);
      await button('选择上下文').click();
      await product.getByRole('checkbox').click();
      await button('回到问题').click();
      const question = '这两个例子里的投影是同一个意思吗？';
      await draft.getByLabel('问题', { exact: true }).fill(question);
      const review = page.locator('.ws-confirm[aria-label="发送预览"]');
      await button('发送预览').click();
      await review.waitFor();
      assert.equal(await review.locator('details').count(), 2);
      await button('返回修改').click();
      for (const index of [1,2]) {
        await button('上下文第 ' + index + ' 份选项').click();
        await page.getByRole('menuitem',{name:'带上这条上文'}).click();
      }
      for (const reverse of [false,true]) {
        if (reverse) {
          await button('上下文第 2 份选项').click();
          await page.getByRole('menuitem',{name:'上移'}).click();
        }
        await button('发送预览').click();
        await review.waitFor();
        assert.match(await review.innerText(), /已合并 1 项/);
        const rows = review.locator('details');
        assert.equal(await rows.count(), 3);
        assert.match(await rows.nth(0).innerText(), /两位成员/);
        assert.match(await rows.nth(0).innerText(), /你 → 项目经理/);
        assert.match(await rows.nth(1).innerText(), reverse ? /项目经理 → 产品经理/ : /项目经理 → 界面设计师/);
        assert.match(await rows.nth(2).innerText(), reverse ? /项目经理 → 界面设计师/ : /项目经理 → 产品经理/);
        if (!reverse) await capture(board.locator('.ws-card[data-active=true]'), 'shared');
        await rows.nth(2).locator('summary').click();
        const material = rows.nth(2).locator('.board-preview-text');
        await material.waitFor();
        assert.match(await material.innerText(), reverse ? /单位圆/ : /滑梯/);
        await button('返回修改').click();
      }
      await draft.getByLabel('问题', { exact: true }).press('Escape');
      const temporary = board.locator('.ws-card[data-kind=draft]').filter({ hasText: question});
      await temporary.locator('.ws-card-head').click({ button: 'right'});
      await page.getByRole('menuitem',{name:'丢弃草稿'}).click();
      await temporary.waitFor({ state: 'detached'});
      await board.locator('.ws-stage').click({ button: 'right', position:{x: 10, y: 10}});
      await page.getByRole('menuitem', { name: '定位到全部'}).click();
      console.log('两份独立答案带上共同问题，预览三轮，顺序交换后共享的开头仍只出现一次');
      await parent.locator('.ws-card-head').dblclick();
      await receipts.locator('summary').click();
      await receipts.locator('.thread-report-row').filter({ hasText: '界面设计师' }).click();
      await page.getByLabel('给界面设计师发消息', { exact: true }).waitFor();
      console.log('从项目经理节点的成员回报直接定位到界面设计师');
      await tab('画板');
    }
  }
}

async function checkSingle({ button, tab, member }) {
  await member('项目经理');
  const composer = page.getByLabel('继续对话', { exact: true });
  const prompts = [
    '仅聊天，不调用工具或修改项目。请用一句话说明什么是余弦。',
    '沿用刚才的概念，用一句话描述余弦和影子的关系。不调用工具或修改项目。',
  ];
  for (const prompt of prompts) {
    await composer.waitFor();
    const row = page.locator('.t2-msg-user:visible').filter({ hasText: prompt }).first();
    if (!await row.count()) {
      assert.equal((await composer.evaluate(n => n.value ?? n.innerText)).trim(), '', '已有未发送的消息');
      await composer.fill(prompt);
      await composer.press('Enter');
    }
    await row.waitFor({ timeout: 40000});
    await page.locator('.t2-chat-shell:visible [aria-label="专注阅读"]').nth(prompts.indexOf(prompt))
      .waitFor({ state: 'attached', timeout: 90000 });
  }
  const single = '请用一句话区分正弦与余弦的投影方向。只回答，不调用工具或修改文件。';
  const received = page.locator('.t2-msg-user:visible').filter({ hasText: single });
  const wasSent = await received.count();
  const branch = '先用一个 Markdown 表格列出 0°、30°、60°、90° 的余弦值，再用一句话概括规律。纯文字回答，不调用工具或修改项目。';
  const existingBranch = await page.locator('.t2-msg-user:visible').filter({ hasText: branch }).count();
  await tab('画板');
  const all = page.locator('.ws-board:visible');
  const cards = all.locator('.ws-card[data-state=complete]');
  await all.locator('.ws-stage').click({ button: 'right', position: {x: 8, y: 8} });
  await page.getByRole('menuitem', { name: '定位到全部'}).click();
  await cards.nth(1).waitFor();
  for (const prompt of prompts) assert.equal(await cards.filter({ hasText: prompt }).count(), 1);
  const keys = await Promise.all(prompts.map(prompt => cards.filter({ hasText: prompt }).getAttribute('data-card-id')));
  assert.equal(await all.locator('.ws-lines path[data-from="' + keys[0] + '"][data-to="' + keys[1] + '"]').count(), 1);
  await capture(all, 'solo');
  const second = cards.filter({ hasText: prompts[1] });
  if (process.argv.includes('--wire')) {
    await checkWire(all, cards.filter({ hasText: prompts[0] }), second);
  }
  if (diagram) await checkDiagram(all, second);
  await second.locator('.ws-card-head').dblclick();
  const open = all.locator('.ws-round-body');
  await open.waitFor();
  assert.ok((await open.innerText()).includes(prompts[1]));
  assert.ok(!(await open.innerText()).includes(prompts[0]));
  await button('收起节点').click();
  console.log('项目经理单人会话连续两轮，两个节点一条有向连线，展开第二轮只显示本轮');
  if (process.argv.includes('--send')) {
    const third = all.locator('.ws-card[data-kind=source]').filter({ has: page.locator('.ws-question').filter({ hasText: single }) });
    if (!wasSent && !await third.count()) {
      await cards.filter({ hasText: prompts[1] }).locator('.ws-card-head').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '追问', exact: true }).click();
      const draft = page.locator('.board-message:visible');
      await draft.waitFor();
      assert.match(await draft.locator('.board-recipient').innerText(), /项目经理/);
      await draft.getByLabel('问题', { exact: true }).fill(single);
      await button('发送问题').click();
      await draft.waitFor({ state: 'detached', timeout: 40000 });
    }
    await third.waitFor();
    const id = await third.getAttribute('data-card-id');
    console.log('追问节点初始状态', await third.getAttribute('data-state'));
    await third.locator('.ws-card-head').dblclick();
    await open.waitFor();
    await open.getByText(single, { exact: false }).first().waitFor();
    await third.and(cards).waitFor({ timeout: 100000 });
    await open.locator('.t2-msg-markdown[data-event-id]').first().waitFor();
    assert.equal(await third.getAttribute('data-card-id'), id);
    await button('收起节点').click();
    assert.equal(await all.locator('.ws-lines path[data-from="' + keys[1] + '"][data-to="' + id + '"]').count(), 1);
    await capture(all, 'single-follow');
    await member('项目经理');
    await received.waitFor();
    assert.equal(await received.count(), 1);
    console.log('从画板直接发给项目经理，原节点显示回复，成员对话仅收到一次');
  }
  if (process.argv.includes('--branch')) {
    await tab('画板');
    const fit = async () => {
      await all.locator('.ws-stage').click({ button: 'right', position:{x: 9, y: 9}});
      await page.getByRole('menuitem', { name: '定位到全部'}).click();
    };
    await fit();
    const start = cards.filter({ hasText: prompts[0] });
    const leaf = cards.filter({ hasText: single });
    const fourth = all.locator('.ws-card[data-kind=source]').filter({ hasText: branch });
    await leaf.waitFor();
    if (!existingBranch && !await fourth.count()) {
      assert.equal(await cards.count(), 3);
      assert.equal(await all.locator('.ws-lines path[data-from]').count(), 2);
      await capture(all, 'chain');
      await leaf.locator('.ws-card-head').click({ button: 'right' });
      await page.getByRole('menuitem',{name:/收起之前 2 轮/}).click();
      const group = all.locator('.ws-group');
      await group.locator('.ws-title').click();
      await group.getByRole('button',{name:'解除折叠'}).click();
      await group.waitFor({ state: 'detached'});
      await fit();
      console.log('三张卡两条线，折叠及展开正常');
      const draft = page.locator('.board-message:visible');
      await start.locator('.ws-card-head').click();
      await followButton(start).dragTo(all.locator('.ws-stage'), {targetPosition:{x:260,y:340}});
      await draft.waitFor();
      assert.equal(await draft.locator('.board-materials li').count(), 1);
      console.log('从追问按钮拖到空白，建立单来源草稿');
      await draft.getByLabel('问题',{ exact: true }).fill(branch);
      await button('发送问题').click();
      await draft.waitFor({ state: 'detached',timeout:40000});
    }
    await fit();
    await fourth.and(cards).waitFor({ timeout: 100000});
    await fit();
    const fourthId = await fourth.getAttribute('data-card-id');
    assert.equal(await all.locator('.ws-lines path[data-to="' + fourthId + '"]').count(), 1);
    assert.equal(await all.locator('.ws-lines path[data-from="' + keys[0] + '"][data-to="' + fourthId + '"]').count(), 1);
    assert.equal(await cards.count(),4);
    await capture(all, 'branch');
    await member('项目经理');
    const jump = button('接第 1 轮');
    await jump.waitFor();
    await jump.click();
    await page.locator('.t2-msg-user:visible').filter({ hasText: prompts[0]}).first().waitFor();
    console.log('第四轮从第一轮分出，原链不变，点击接第 1 轮可定位原问题');
  }
}

async function checkMembers({ button, tab, member }) {
  let productBefore;
  let alreadySent = false;
  const prompt = '先说单位圆上的横坐标，再说滑梯的水平距离。用两句话对照这两个余弦例子，只回答，不调用工具或修改文件。';
  for (const [index, name] of participants.entries()) {
    await member(name);
    const input = page.getByLabel('给' + name + '发消息', { exact: true });
    const feed = page.locator('.collab-pane-scroll:visible').first();
    await input.waitFor();
    await feed.waitFor();
    console.log('进入', name);
    await feed.locator('.collab-pane-feed:visible').waitFor();
    if (!await feed.getByText(questions[index], { exact: false }).count()) {
      assert.equal((await input.evaluate(n => n.value ?? n.innerText)).trim(), '', '保留未发送内容，停止验收');
      await input.fill(questions[index]);
      await input.press('Enter');
    }
    const answer = feed.locator(`.t2-msg-user:has-text(${JSON.stringify(questions[index])}) ~ .conversation-reply [aria-label="专注阅读"]`).first();
    await answer.waitFor({ state: 'attached', timeout: 100000 });
    await feed.locator('.conversation-reply:visible').first().waitFor();
    const gaps = await feed.locator('.collab-pane-feed').evaluate(list => {
      const children = [...list.children].filter(el => el.getBoundingClientRect().height);
      return children.slice(1).map((el, i) => {
        const prev = children[i];
        const last = prev.querySelector('.t2-msg-user-content') || prev;
        return Math.round(el.getBoundingClientRect().top - last.getBoundingClientRect().bottom);
      });
    });
    assert.ok(gaps.length && gaps.every(px => px >= 16), '消息或卡片过近，实际间隔 ' + gaps.join(', '));
    if (!index) productBefore = await feed.locator('.t2-msg-user').count();
    else alreadySent = !!await feed.locator('.t2-msg-user').filter({ hasText: prompt }).count();
    console.log(name, '已产生可阅读回答，间距', gaps);
  }
  const rail = page.locator('.conversation-outline:visible');
  await rail.locator('.outline-tick').first().hover();
  await rail.locator('.outline-tick').first().focus();
  await page.locator('.outline-preview-text:visible').filter({ hasText: '画图理解余弦' }).first().waitFor();
  assert.equal(await button('返回阅读位置').count(), 0);
  assert.equal(await button('对话大纲').count(), 0);
  const reply = page.locator(`.collab-pane-scroll:visible .t2-msg-user:has-text(${JSON.stringify(questions.at(-1))}) ~ .conversation-reply:has([aria-label="专注阅读"])`).first();
  await reply.hover();
  const normalize = s => s.replace(/\s+/g, '');
  const text = normalize(await reply.locator('.t2-msg-markdown[data-event-id]').innerText());
  assert.ok(text);
  await reply.getByRole('button', { name: '专注阅读', exact: true }).click();
  const board = page.locator('.ws-board:visible');
  const reader = board.locator('.ws-open-node:visible');
  const menu = page.locator('.ws-card-menu:visible');
  const stage = board.locator('.ws-stage');
  const blank = page.locator('.ws-blank-menu:visible');
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const close = () => reader.getByRole('button', { name: '收起节点', exact: true }).click();
  async function background(right = false, clickCount = 1) {
    const { x, y } = await stage.evaluate(el => {
      const box = el.getBoundingClientRect();
      for (let i = 13; i < box.width; i += 24) {
        for (let j = 13; j < box.height; j += 24) {
          const x = box.left + i, y = box.top + j;
          if (document.elementFromPoint(x, y) === el) return { x, y };
        }
      }
      throw Error('画板没有可用空白处');
    });
    await page.mouse.click(x, y, { button: right ? 'right' : 'left', clickCount });
  }
  const all = async focus => {
    await background(true);
    await item('定位到全部').click();
    await blank.waitFor({ state: 'hidden' });
    // Large retained rooms fit as overview labels. Open the relevant part
    // of the graph before checking the full card and its follow-up button.
    if (focus && await stage.locator('.ws-overview').count()) {
      await stage.locator('.ws-overview').filter({ hasText: focus }).first().click();
      await stage.locator('.ws-card').first().waitFor();
    }
  };
  const card = q => stage.locator('.ws-card').filter({ has: page.locator('.ws-question').filter({ hasText: q }) }).first();
  const design = card('两句话描述如何画图理解余弦');
  const product = card('两句话向小学生解释余弦');
  await reader.waitFor();
  const round = reader.locator('.ws-round-body');
  await round.getByText(questions[1], { exact: false }).first().waitFor();
  const answer = round.locator('.t2-msg-markdown[data-event-id]').first();
  assert.equal(normalize(await answer.innerText()), text);
  await capture(reader, 'node');
  await answer.click({ button: 'right' });
  assert.equal(await item('通俗解释').count(), 0);
  for (const name of ['图解', '追问']) assert.ok(await item(name).isEnabled());
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await reader.waitFor();
  await reader.getByRole('button', { name: '并排对照', exact: true }).click();
  await reader.getByRole('button', { name: /^选择对照材料/ }).click();
  await page.getByRole('option').filter({ hasText: '向小学生解释余弦' }).first().click();
  const side = id => page.locator('[data-compare-side="' + id + '"] textarea[readonly]');
  const original = await side('A').inputValue();
  assert.ok(original.trim());
  await button('交换左右').click();
  assert.equal(await side('B').inputValue(), original);
  await button('退出对照').click();
  await close();
  console.log('专注阅读、右键菜单、并排对照、交换通过');
  await background(true);
  await blank.waitFor();
  await background();
  await blank.waitFor({ state: 'hidden' });
  await background(true);
  await page.keyboard.press('Escape');
  await blank.waitFor({ state: 'hidden' });
  await background(true);
  await item('新建问题').click();
  const draft = page.locator('.board-message:visible');
  await draft.waitFor();
  const field = draft.getByLabel('问题', { exact: true });
  await field.press('Escape');
  await draft.waitFor({ state: 'hidden' });
  await all();
  await background(true);
  await item('查找问答').click();
  const search = page.getByLabel('查找画板', { exact: true });
  await search.fill('两句话描述如何画图理解余弦');
  await board.locator('.ws-drawer .ws-row').filter({ hasText: '界面设计师' }).first().click();
  await search.waitFor({ state: 'hidden' });
  await background(false, 2);
  await draft.waitFor();
  assert.match(await draft.locator('.board-recipient').innerText(), /项目经理/);
  await draft.getByRole('button', { name: /^接收人/ }).click();
  await page.getByRole('option').filter({ hasText: '产品经理' }).first().click();
  assert.match(await draft.locator('.board-recipient').innerText(), /产品经理/);
  const standalone = '白纸上画一个圆，从哪条轴开始量角？';
  await field.fill(standalone);
  await button('发送预览').click();
  const preview = board.locator('.ws-confirm[aria-label="发送预览"]');
  await preview.waitFor();
  assert.match(await preview.innerText(), /发给产品经理/);
  assert.equal(await preview.locator('details').count(), 0);
  await button('返回修改').click();
  await field.press('Escape');
  const unsent = card(standalone);
  await unsent.locator('.ws-card-head').click({ button: 'right' });
  await item('丢弃草稿').click();
  await unsent.waitFor({ state: 'detached' });
  console.log('查找定位、双击创建、切换接收人及不带历史的预览通过');
  await all('两句话描述如何画图理解余弦');
  await capture(board, 'board');
  await design.waitFor();
  await product.waitFor();
  await design.hover();
  assert.equal(await design.locator('.ws-port').count(), 0);
  assert.match(await design.innerText(), /界面设计师/);
  assert.match(await product.innerText(), /产品经理/);
  const links = stage.locator('.ws-lines path[data-from]');
  assert.ok(await links.count(), '没有显示关系线');
  assert.equal(await links.first().evaluate(n => getComputedStyle(n).pointerEvents), 'none');
  await product.locator('.ws-card-head').click({ button: 'right' });
  await menu.waitFor();
  await background();
  await menu.waitFor({ state: 'hidden' });
  await design.locator('.ws-card-head').dblclick();
  await round.waitFor();
  await close();
  console.log('空白处与节点菜单、草稿、悬停无连接点和不可点击的连线通过');
  const active = stage.locator('.ws-card[data-active=true]');
  const follow = card('先说单位圆上的横坐标');
  const ask = async (from, action) => {
    await from.locator('.ws-card-head').click({ button: 'right' });
    await item(action).click();
  };
  if (process.argv.includes('--send') && !alreadySent && !await follow.count()) {
    await product.locator('.ws-card-head').click();
    await followButton(product).dragTo(design.locator('.ws-card-head'));
    await draft.waitFor();
    assert.match(await draft.locator('.board-recipient').innerText(), /界面设计师/);
    const rows = draft.locator('.board-materials li');
    assert.equal(await rows.count(), 2);
    await button('选择上下文').click();
    const check = product.getByRole('checkbox');
    assert.equal(await check.getAttribute('aria-checked'), 'true');
    await check.click();
    assert.equal(await check.getAttribute('aria-checked'), 'false');
    await check.click();
    await button('回到问题').click();
    assert.match(await rows.first().innerText(), /界面设计师/);
    await button('上下文第 2 份选项').click();
    await item('上移').click();
    assert.match(await rows.first().innerText(), /产品经理/);
    await rows.first().dragTo(rows.last());
    assert.match(await rows.first().innerText(), /界面设计师/);
    await field.fill(prompt);
    await capture(active, 'compose');
    const review = page.locator('.ws-confirm[aria-label="发送预览"]');
    await button('发送预览').click();
    await review.waitFor();
    await button('返回修改').click();
    await field.waitFor();
    assert.equal(await field.evaluate(n => (n.value ?? n.innerText).trim()), prompt);
    await button('发送预览').click();
    await review.waitFor();
    assert.equal(await review.locator('details').count(), 2);
    await review.locator('details').first().locator('summary').click();
    await review.locator('details').last().locator('summary').click();
    assert.match(await review.locator('details').first().innerText(), /单位圆/);
    assert.match(await review.locator('details').last().innerText(), /滑梯/);
    await capture(active, 'preview');
    await button('确认发送').click();
    await draft.waitFor({ state: 'detached', timeout: 40000 });
    console.log('连线与勾选、调整顺序、预览、返回修改与确认发送通过');
    await follow.locator('.ws-card-head').waitFor();
    await follow.and(stage.locator('[data-state=complete]')).waitFor({ timeout: 120000 });
    assert.equal(await follow.getAttribute('data-state'), 'complete');
  }
  if (process.argv.includes('--send')) {
    await follow.waitFor();
    assert.equal(await follow.getAttribute('data-state'), 'complete');
    await member(participants[1]);
    const feed = page.locator('.collab-pane-scroll:visible').first();
    const sent = feed.locator('.t2-msg-user').filter({ hasText: prompt });
    await sent.waitFor();
    assert.equal(await sent.count(), 1);
    await capture(feed, 'member');
    await member(participants[0]);
    await page.getByLabel('给产品经理发消息', { exact: true }).waitFor();
    assert.equal(await feed.locator('.t2-msg-user').filter({ hasText: prompt }).count(), 0);
    await tab('画板');
    await all('先说单位圆上的横坐标');
    await follow.waitFor();
    const id = await follow.getAttribute('data-card-id');
    assert.equal(await stage.locator('.ws-lines path[data-to="' + id + '"]').count(), 2);
    await ask(follow, '追问');
    await button('上下文第 1 份选项').click();
    await item('带上这条上文').click();
    await field.fill('这两个说法有什么关联？');
    await button('发送预览').click();
    const context = page.locator('.ws-confirm[aria-label="发送预览"]');
    await context.waitFor();
    assert.equal(await context.locator('details').count(), 2);
    await context.locator('details').first().locator('summary').click();
    assert.match(await context.locator('details').first().innerText(), /单位圆/);
    assert.ok(!(await context.locator('details').first().innerText()).includes(questions[0]));
    await button('返回修改').click();
    await field.press('Escape');
    const created = card('这两个说法有什么关联');
    await ask(created, '丢弃草稿');
    await created.waitFor({ state: 'detached' });
    console.log('界面设计师收到且仅收到一次追问，产品经理未收到，画板保留双来源');
  }
  if (diagram) {
    await all('两句话向小学生解释余弦');
    await checkDiagram(board, product);
    await member(participants[0]);
    const feed = page.locator('.collab-pane-scroll:visible').first();
    await feed.getByText(questions[0], { exact: false }).first().waitFor();
    assert.equal(await feed.locator('.t2-msg-user').count(), productBefore);
    console.log('图解未写入智能体对话');
    await tab('画板');
  }
  await tab('任务看板');
  const lanes = page.locator('.thread-task-lane:visible');
  await lanes.first().waitFor();
  assert.deepEqual(await lanes.evaluateAll(items => items.map(item => item.getAttribute('aria-label'))),
    ['待开始', '进行中', '待验收', '已完成']);
  const completed = page.locator('[data-lane=done] .thread-task-card').filter({ hasText: '复核余弦' }).first();
  if (await completed.count()) {
    await completed.click();
    const history = page.locator('.board-task-detail:visible');
    await history.locator('.board-task-answer').waitFor();
    assert.match(await history.innerText(), /复核余弦/);
    assert.doesNotMatch(await history.innerText(), /pi-result/);
    await completed.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await tab('画板');
    await all('复核余弦');
    await card('复核余弦').locator('.ws-card-head').dblclick();
    await round.waitFor();
    assert.doesNotMatch(await round.innerText(), /pi-result/);
    await close();
    console.log('已完成任务及回传问答通过');
  } else await tab('画板');
  if (process.argv.includes('--pending')) {
    const existing = page.locator('.board-pending:visible');
    await board.waitFor();
    const previous = await existing.count();
    if (previous) {
      await existing.locator('> button').click();
      await page.locator('.board-pending-decision').first().waitFor();
      await capture(page.locator('.board-pending-list'), 'decision');
      await page.keyboard.press('Escape');
      console.log('确认卡展示通过，保留原有待处理事项');
    } else {
      await tab('任务看板');
      const start = button('新建任务');
      await start.waitFor();
      await start.click();
      const plan = page.locator('.team-plan-editor:visible');
      await plan.waitFor();
      await tab('画板');
      const pending = page.locator('.board-pending');
      await pending.locator('> button').click();
      const decision = pending.locator('.board-pending-decision').filter({ hasText: '待分配' });
      await decision.waitFor();
      await capture(pending.locator('.board-pending-list'), 'decision');
      await decision.getByRole('button', { name: '去对话处理' }).click();
      await plan.waitFor();
      await plan.getByRole('button', { name: '取消分配' }).click();
      const cancel = plan.getByRole('button', { name: '确认撤销' });
      if (await cancel.isVisible()) await cancel.click();
      await plan.waitFor({ state: 'hidden' });
      await tab('画板');
      await pending.waitFor({ state: 'hidden' });
      console.log('画板待确认、返回来源、取消本次空分配通过');
    }
  }
  await all();
  await capture(board, 'workspace');
}

async function checkMemory(member) {
  const tabs = page.locator('.rw-frame:visible .rw-tabs');
  await member('项目经理');
  await sampleWorkspaceMemory(page, child.pid, async () => {
    for (const [index, name] of participants.entries()) {
      await member(name);
      const feed = page.locator('.collab-pane-scroll:visible');
      await feed.locator('.t2-msg-user').filter({ hasText: questions[index] }).first().waitFor();
      await feed.locator('.conversation-reply').first().waitFor();
      await page.locator('.collab-nav-row[aria-current=page]').filter({ hasText: name }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '调用记录', exact: true }).click();
      await tabs.getByRole('tab', { name: '调用记录', exact: true, selected: true }).waitFor();
      await page.locator('.rw-frame:visible input[aria-label="搜索调用记录"]').waitFor();
      await tabs.getByRole('button', { name: '关闭 调用记录', exact: true }).click();
      await tabs.getByRole('tab', { name: '调用记录', exact: true }).waitFor({ state: 'detached' });
    }
    await member('项目经理');
    await page.locator('.collab-nav-row[aria-current=page]').filter({ hasText: '项目经理' }).waitFor();
  });
}

async function checkSummary({button, tab, member}) {
  const [product, designer] = participants;
  const workspaceMenu = button('更多线程操作');
  const summaryButton = page.locator('.t2-summary-trigger');
  const panel = page.locator('.rw-frame:visible');
  const tabs = panel.locator('.rw-tabs');
  const summaryTab = tabs.getByRole('tab', {name:'摘要', exact:true});
  const closeSummary = tabs.getByRole('button', {name:'关闭 摘要', exact:true});
  const current = name => tabs.getByRole('tab', {name, exact:true, selected:true}).waitFor();
  const row = name => page.locator('.collab-nav-row').filter({hasText:name}).first();
  const action = name => page.getByRole('menuitem', {name, exact:true});
  const show = async () => {
    if (await summaryTab.isVisible()) await summaryTab.click();
    else await summaryButton.click();
    await current('摘要');
  };
  const menu = async (name, label) => {
    await row(name).click({button:'right'});
    await action(label).click();
  };
  await member('项目经理');
  await show();
  const overview = panel.locator('.thread-summary.is-summary:visible');
  await overview.getByText(/项目经理/).first().waitFor();
  assert.equal(await page.locator('.spatial-header-slot.is-right > button:visible').count(), 2);
  assert.equal(await page.locator('.thread-memory-trigger').count(),0);
  // The two widths are saved independently. Verify the active preset and
  // measured width after switching tabs, including on a resized desktop.
  const grip = panel.getByRole('separator',{name:'调整右侧面板宽度'});
  const measuredWidth = async minimum => {
    await panel.locator('[role=separator][aria-valuemin="' + minimum + '"]').waitFor();
    await page.waitForFunction(min => [...document.querySelectorAll('.rw-frame:not([hidden])')].some(frame => {
      const handle = frame.querySelector('[role=separator][aria-valuemin="' + min + '"]');
      return handle && Math.abs(frame.getBoundingClientRect().width - Number(handle.getAttribute('aria-valuenow'))) <= 1;
    }), minimum);
    return Number(await grip.getAttribute('aria-valuenow'));
  };
  const slim = await measuredWidth(280);
  const checkStrip = async () => {
    await page.mouse.move(1, 1);
    assert.equal(await panel.getByRole('button', {name:/向[左右]滚动标签页/}).count(), 0);
    assert.ok(await summaryTab.locator('svg').isVisible());
    assert.ok(await tabs.evaluate(list => [...list.children].every(tab => {
      const close = tab.querySelector('.tab-close');
      const icon = close?.querySelector('svg');
      return icon?.getClientRects().length && getComputedStyle(close).opacity === '1'
        && getComputedStyle(close).visibility === 'visible'
        && tab.querySelector('[role=tab]').getBoundingClientRect().right >= close.getBoundingClientRect().right;
    })), '摘要和所有功能标签都应常显关闭键');
  };
  await checkStrip();
  await capture(panel.locator('.rw-tabbar'), 'summary-single');
  await closeSummary.click();
  await panel.waitFor({state:'hidden'});
  assert.ok(await summaryButton.evaluate(el => el === document.activeElement), '关掉唯一的摘要标签后焦点应回到摘要入口');
  await show();
  await workspaceMenu.click();
  await action('团队调用记录').click();
  await current('团队调用记录');
  await show();
  await checkStrip();
  await capture(panel.locator('.rw-tabbar'), 'summary-pair');
  if (process.argv.includes('--tab-layout')) {
    const original = await page.locator('html').getAttribute('data-theme');
    try {
      for (const theme of ['light', 'dark']) {
        await page.locator('html').evaluate((root, mode) => root.dataset.theme = mode, theme);
        await checkStrip();
        await capture(panel.locator('.rw-tabbar'), 'summary-pair-' + theme);
      }
    } finally {
      await page.locator('html').evaluate((root, mode) => {
        if (mode === null) root.removeAttribute('data-theme');
        else root.dataset.theme = mode;
      }, original);
    }
  }
  await closeSummary.click();
  await current('团队调用记录');
  await summaryTab.waitFor({state:'detached'});
  await summaryButton.click();
  await current('摘要');
  await tabs.getByRole('tab',{name:'团队调用记录'}).click();
  await closeSummary.click();
  await current('团队调用记录');
  await summaryTab.waitFor({state:'detached'});
  await show();
  await summaryTab.click({button:'right'});
  await action('关闭其他标签页').click();
  await current('摘要');
  assert.equal(await tabs.getByRole('tab').count(), 1);
  console.log('摘要单标签、双标签、关闭最后一页、关闭后台摘要、重新打开和批量关闭通过');
  await row(product).click({button:'right'});
  await action('查看 Bot 记忆').waitFor();
  const namingActions = page.getByRole('menuitem', {name:/重命名|AI 命名/});
  assert.equal(await namingActions.count(), 0);
  assert.equal(await row('项目经理').getAttribute('aria-current'), 'page');
  await capture(page,'summary-member');
  await page.keyboard.press('Escape');
  await action('查看 Bot 记忆').waitFor({state:'hidden'});
  await workspaceMenu.click();
  await action('重命名工作空间').waitFor();
  assert.equal(await action('AI 命名').count(), 0);
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts().then(rows => rows.filter(text =>
    ['任务清单','项目文件','调用记录','查看 Bot 记忆','复制分支名','复制目录路径','放弃 Worktree 改动'].includes(text))),[]);
  await action('重命名工作空间').click();
  const editName = page.getByLabel('编辑工作空间名称');
  await editName.press('Escape');
  await editName.waitFor({state:'hidden'});
  assert.equal(await row('项目经理').getAttribute('aria-current'), 'page');
  await tab('任务看板');
  await overview.getByText(/团队 ·/).waitFor();
  await menu(product,'任务清单');
  await current('任务清单');
  assert.equal(await row(product).getAttribute('aria-current'),'page');
  const wide = await measuredWidth(340);
  await show();
  assert.equal(await measuredWidth(280), slim);
  if (populated) {
    await overview.getByRole('button',{name:/调用记录/}).click();
    await current('调用记录');
  } else {
    await menu(product,'调用记录');
    await current('调用记录');
  }
  const search = panel.locator('input[aria-label="搜索调用记录"]:visible');
  await search.fill('摘要验收');
  await checkStrip();
  await show();
  await checkStrip();
  if (await tabs.evaluate(el => el.scrollWidth > el.clientWidth)) {
    await tabs.hover();
    await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => document.querySelector('.rw-tabs').scrollLeft > 0);
  }
  await summaryTab.press('End');
  await current('调用记录');
  await page.keyboard.press('ArrowLeft');
  await current('任务清单');
  await page.keyboard.press('ArrowRight');
  await current('调用记录');
  assert.equal(await search.inputValue(), '摘要验收');
  await summaryButton.click();
  const preview = page.getByRole('dialog', { name: '摘要速览' });
  await preview.getByText(product, { exact: true }).waitFor();
  if (populated) await preview.getByText(/次请求|轮执行/).first().waitFor();
  await current('调用记录');
  await capture(page, 'summary-preview');
  await page.keyboard.press('Escape');
  await preview.waitFor({state:'hidden'});
  await current('调用记录');
  await member(designer);
  await current('摘要');
  assert.equal(await tabs.getByRole('tab',{name:'任务清单'}).count(),0);
  await row(designer).hover();
  await button(designer+'的更多操作').click();
  await action('查看 Bot 记忆').waitFor();
  assert.equal(await namingActions.count(), 0);
  await action('查看 Bot 记忆').click();
  await button('关闭 Bot 记忆').click();
  await member(product);
  await current('调用记录');
  assert.equal(await search.inputValue(), '摘要验收');
  await search.fill('');
  await menu(product,'调用记录');
  await current('调用记录');
  assert.equal(await tabs.getByRole('tab',{name:'调用记录',exact:true}).count(),1);
  await workspaceMenu.click();
  await action('团队调用记录').click();
  await current('团队调用记录');
  await member(designer);
  await current('团队调用记录');
  await member(product);
  await current('团队调用记录');
  await capture(page,'summary-tabs');
  if (process.argv.includes('--tab-layout') && wide >= 640) {
    assert.ok(await tabs.locator('.rw-tab-label').evaluateAll(labels => labels.every(label =>
      label.scrollWidth <= label.clientWidth)), '宽栏有足够空间时应显示完整的标签名称');
  }
  await button('关闭 团队调用记录').click();
  await show();
  await tab('画板');
  await overview.getByText(/画板卡片|画板上还没有卡片|已选中/).first().waitFor();
  if (populated) {
    await overview.locator('button.summary-row').first().waitFor();
    await capture(page,'summary-board');
    const allCards = overview.getByRole('button', {name:/查看全部/});
    if (await allCards.isVisible()) {
      await allCards.click();
      await current('画板卡片');
      const cards = panel.locator('.thread-summary.is-sources:visible');
      await cards.locator('button.summary-row').first().waitFor();
      assert.ok(await cards.locator('button.summary-row').count() > 5);
      await show();
    }
    await overview.locator('button.summary-row').first().click();
  }
  await menu(designer,'工作目录与分支');
  await current('工作目录');
  const path = panel.getByRole('button',{name:/复制.*路径/}).first().locator('small');
  await path.waitFor();
  const expectedDirectory = await path.innerText();
  assert.ok(expectedDirectory.length > 0);
  await show();
  await panel.getByRole('button',{name:'铺满主区'}).click();
  await panel.getByRole('button',{name:'退出全屏视图'}).click();
  const width = await measuredWidth(280);
  await grip.press('ArrowLeft');
  await page.waitForFunction(before => Number(document.querySelector('.rw-frame [role=separator]')?.getAttribute('aria-valuenow')) > before, width);
  await grip.press('ArrowRight');
  await grip.hover();
  const handle = await grip.boundingBox();
  assert.ok(handle && handle.width > 0);
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  assert.equal(await grip.getAttribute('data-dragging'), 'true');
  await page.mouse.move(x - 42, y, {steps: 5});
  await page.mouse.up();
  await page.waitForFunction(before => Number(document.querySelector('.rw-frame [role=separator]')?.getAttribute('aria-valuenow')) >= before + 40, width);
  await grip.hover();
  await page.mouse.down();
  await page.mouse.move(x,y, {steps: 5});
  await page.mouse.up();
  assert.equal(Number(await grip.getAttribute('aria-valuenow')),width);
  await panel.getByRole('button',{name:'收起右侧面板'}).click();
  await panel.waitFor({state:'hidden'});
  await show();
  await panel.getByRole('button',{name:'添加工具'}).click();
  await panel.locator('.rw-start-card').filter({hasText:'项目文件'}).click({timeout:10000});
  const files = panel.locator('.rw-body .pi-side-drawer[aria-label="项目文件"]:visible');
  await files.waitFor();
  assert.equal(await files.locator('.project-file-root strong').getAttribute('title'), expectedDirectory);
  await show();
  console.log('菜单归属、Bot 记忆、看板/画板、标签隔离与恢复、项目文件、全屏、收起、拖拽与键盘调宽通过', {slim,wide});
  if (process.argv.includes('--tab-layout')) {
    await panel.getByRole('button',{name:'收起右侧面板'}).click();
    await tab('开发');
    const studio = page.locator('.dev-studio:visible');
    await studio.waitFor();
    const expand = studio.getByRole('button', {name:'展开项目文件', exact:true});
    const collapsed = await expand.isVisible();
    if (collapsed) await expand.click();
    const strip = studio.locator('.dev-file-tabs');
    const opened = [];
    try {
      for (const name of ['README.md', 'package.json']) {
        const close = strip.getByRole('button', {name:'关闭 ' + name, exact:true});
        if (await close.count()) continue;
        await studio.locator('.dev-tree [role=treeitem][title="' + name + '"]').dblclick();
        await close.waitFor();
        opened.push(close);
      }
      await page.mouse.move(1, 1);
      assert.equal(await studio.getByRole('button', {name:/向[左右]滚动标签页/}).count(), 0);
      assert.ok(await strip.locator('.tab-close').evaluateAll(items =>
        items.length >= 2 && items.every(el => getComputedStyle(el).opacity === '1')));
      await capture(strip,'summary-editor');
      console.log('开发视图的前后台文件标签均常显关闭键');
    } finally {
      for (const close of opened.reverse()) await close.click();
      if (collapsed) await studio.getByRole('button', {name:'收起项目文件', exact:true}).click();
      await member(designer);
    }
  }
  if (remove) {
    await menu(designer, '从此工作空间移除');
    await button('移除成员').click();
    await row(designer).waitFor({state:'detached'});
    await workspaceMenu.click();
    await action('已移除成员').click();
    await current('已移除成员');
    await panel.locator('.removed-member-row').filter({hasText:designer}).click();
    await panel.getByText('该成员没有历史消息。').waitFor();
    console.log('在独立验收工作空间移除本次新邀请的空闲成员并回看记录通过');
  }
}

async function checkDiagram(board, card) {
  const count = await board.locator('.ws-card').count();
  const reader = board.locator('.ws-open-node:visible');
  const head = card.locator('.ws-card-head');
  const button = name => reader.getByRole('button', { name, exact: true });
  const before = await card.boundingBox();
  await head.click();
  const actions = head.locator('.ws-node-actions');
  await actions.waitFor();
  const bounds = await actions.boundingBox();
  assert.deepEqual(await card.boundingBox(), before, '选中节点时不能改变卡片位置或高度');
  assert.ok(bounds.x >= before.x && bounds.x + bounds.width <= before.x + before.width &&
    bounds.y >= before.y && bounds.y + bounds.height <= before.y + before.height, '追问和更多操作应留在卡片内');
  assert.equal(await reader.count(), 0);
  await capture(board, 'diagram-selected');
  await head.dblclick();
  const footer = reader.locator('.ws-detail-actions');
  await footer.getByText('复制原文', { exact: true }).waitFor();
  const sizes = await footer.locator('button').evaluateAll(items => items.map(el => {
    const style = getComputedStyle(el);
    return [el.offsetHeight, style.borderRadius, style.fontSize, style.fontWeight].join('/');
  }));
  assert.equal(new Set(sizes).size, 1, '底栏操作尺寸和文字样式应一致');
  assert.equal(await button('原文').getAttribute('aria-pressed'), 'true');
  await capture(reader, 'diagram-original');
  await button('图解').click();
  const paused = process.argv.includes('--explain-pause');
  if (await button('生成图解').count()) {
    await button('生成图解').click();
    if (paused) await button('暂停').click();
  }
  if (paused && !await button('重新生成').count()) {
    await button('继续生成').click({ timeout: 45000 });
    await button('确认续写').click();
  }
  const drawn = reader.locator('.ws-diagram-view[data-render=rendered]');
  await drawn.waitFor({ timeout: 150000 });
  console.log('图解已绘制', await reader.locator('.ws-diagram-status').allInnerTexts());
  if (await reader.locator('.ws-diagram-status').count()) await capture(reader, 'diagram-stream');
  await button('重新生成').waitFor({ timeout: 150000 });
  await reader.locator('.ws-diagram-status').waitFor({ state: 'hidden' });
  const visual = reader.frameLocator('iframe[title="交互图解"]').locator('main svg, main canvas, main table').first();
  await visual.waitFor();
  await capture(reader, 'diagram');
  await button('原文').click();
  await reader.locator('.ws-round-body').waitFor();
  await button('图解').click();
  await visual.waitFor();
  await button('收起节点').click();
  await card.getByRole('button', { name: '查看图解' }).click();
  await visual.waitFor();
  await button('收起节点').click();
  assert.equal(await board.locator('.ws-card').count(), count);
  console.log('图解与原文在同一节点切换，重新打开仍可查看，未增加节点');
  if (solo && !await board.locator('.ws-card[data-kind=draft]').count()) {
    await card.locator('.ws-card-inner').press('Enter');
    await reader.locator('.ws-detail-actions').getByRole('button', { name: '追问', exact: true }).click();
    await checkCreatedDraft(board, await card.getAttribute('data-card-id'), 1);
    console.log('Enter 打开详情，底栏追问生成单来源分支，未发送新消息');
  }
}

function followButton(card) {
  return card.locator('.ws-node-actions').getByRole('button', { name: '追问', exact: true });
}

async function checkCreatedDraft(board, parentId, count) {
  const draft = board.locator('.ws-card[data-kind=draft][data-active=true]');
  await draft.locator('.board-message').waitFor();
  const newId = await draft.getAttribute('data-card-id');
  assert.equal(await draft.locator('.board-materials li').count(), count);
  assert.equal(await board.locator(`.ws-lines path[data-from="${parentId}"][data-to="${newId}"]`).count(), 1);
  await draft.getByLabel('问题', { exact: true }).press('Escape');
  const created = board.locator(`.ws-card[data-card-id="${newId}"]`);
  await created.locator('.ws-card-head').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '丢弃草稿' }).click();
  await created.waitFor({ state: 'detached' });
}

async function checkWire(board, first, second) {
  assert.equal(await board.locator('.ws-card[data-kind=draft]').count(), 0, '保留已有草稿');
  const parentId = await first.getAttribute('data-card-id');
  const stage = board.locator('.ws-stage');
  for (const target of ['click', 'blank', 'card']) {
    await first.hover();
    assert.equal(await first.locator('.ws-port').count(), 0);
    await first.locator('.ws-card-head').click();
    const button = followButton(first);
    await button.waitFor();
    if (target === 'click') await button.click();
    if (target === 'blank') await button.dragTo(stage, { targetPosition: { x: 120, y: 180 } });
    if (target === 'card') await button.dragTo(second.locator('.ws-card-head'));
    await checkCreatedDraft(board, parentId, target === 'card' ? 2 : 1);
    await stage.click({ button: 'right', position: { x: 8, y: 8 } });
    await page.getByRole('menuitem', { name: '定位到全部' }).click();
    console.log('选中节点后追问通过', target);
  }
}
