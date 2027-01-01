// Exercise the shipped thread renderer in an isolated profile. Only local history is read.
import assert from 'node:assert/strict';
import { runAnswerAction } from './fixtures/room-launch.mjs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/thread-reading-'));
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'secondary');
await mkdir(cwd);
await mkdir(other);
await copyFile('assets/icon.png', path.join(cwd, 'logo.png'));
const issues = [];
const startup = process.argv.includes('--dev') ? { timeout: 240000 } : {};
let app, page;
try {
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1320, 850, {
    development: process.argv.includes('--dev'), extraArgs: ['--weave-qa-hidden'],
  }));
  await page.locator('.spatial-shell').waitFor(startup);
  await page.locator('.launch-screen').waitFor({ ...startup, state: 'hidden' });
  page.on('pageerror', error => issues.push(error.message));
  const database = path.join(profile, 'studio.sqlite');
  const now = await seedSpatialPages(page, database, cwd, other);
  const db = new DatabaseSync(database);
  const answer = [
    '先用一条消息说明**对话和画板怎样共享内容**。',
    '- 画板按轮次展示对话，共用消息、输入框和执行记录。\n- 切换视图保留草稿与阅读位置。',
    '### 切换视图',
    '| 从哪里开始 | 可以做什么 |\n| --- | --- |\n| 对话 | 通过侧栏打开画板 |\n| 画板 | 从该轮回到原文 |',
    '> 改动仍在本地，尚未提交或发布。',
    '```sh\npnpm run build\ngit diff --check\n```',
    '```pi-result\n' + JSON.stringify({
      key: 'navigation', summary: '对话和画板共用消息。', data: { views: ['chat', 'board'] },
    }, null, 2) + '\n```',
  ].join('\n\n');
  const add = db.prepare(`INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
    VALUES(?,'map',1,?,?,'{}',1,?)`);
  add.run('short-q', 'user_message', '点发送后，消息先到哪里？', now - 155000);
  add.run('short-a', 'agent_turn', '输入框先整理正文和附件，再通过预加载脚本把请求交给主进程。', now - 150000);
  add.run('followup-a', 'agent_turn', '主进程再把请求交给对应的会话。', now - 148000);
  const question = [
    '请结合 @electron/preload/index.cjs 和 @web/src/features/team/TeamThreadCanvas.tsx 梳理一下消息的完整流程。',
    '从用户按下发送键开始，输入框里的文字、引用的文件和图片分别是怎么传到主进程的？',
    '收到第一段回复后，界面如何把它放回正确的对话？如果同时打开了两个项目，消息会不会串到另一个窗口？',
    '再看一下用户切走页面、网络中断和重新打开应用时，哪些内容能恢复，哪些需要重新发送。',
    '请用一条具体消息走完整个流程，把关键文件和调用顺序列出来。',
    '最后标明哪些步骤可以在本地验证，哪些需要连接模型服务。',
    '先整理思路，等我确认后再改代码。',
  ].join('\n');
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='map-q'").run(question);
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='last-q'").run('先给我看一下应用图标');
  const todos = ['梳理请求入口', '核对预加载脚本', '整理交接数据']
    .map((subject, index) => ({ id: index + 1, subject, status: 'completed' }));
  db.prepare("UPDATE weave_team_thread_events SET content=?,payload_json=? WHERE id='map-a'")
    .run(answer, JSON.stringify({ todos }));
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='last-a'").run('![Weave](logo.png)');
  const title = db.prepare("SELECT title FROM weave_team_threads WHERE id='map'").get().title;
  db.close();
  const capture = async name => {
    await page.waitForTimeout(230);
    if (process.env.WEAVE_QA_SCREEN) {
      await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
      if (name === 'reading') {
        const shell = await page.locator('.t2-chat-shell').boundingBox();
        const question = await page.locator('#turn-map-q').boundingBox();
        const y = Math.max(shell.y, question.y - 18);
        const clip = { ...shell, y, height: shell.height - (y - shell.y) };
        await page.screenshot({ path: path.join(output, 'turn.png'), scale: 'css', clip });
      }
    }
    const layout = await page.evaluate(() => {
      const feed = document.querySelector('.t2-chat-feed');
      const sizes = [...document.querySelectorAll('.t2-chat-feed,.t2-msg-agent-body,.t2-msg-markdown,.weave-composer--chat,.t2-event-card')];
      return {
        overflow: sizes.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className),
        width: feed.clientWidth,
      };
    });
    console.log(name, layout);
    assert.deepEqual(layout.overflow, [], name);
  };
  async function open(name) {
    await page.reload();
    await page.locator('.spatial-shell').waitFor(startup);
    await page.locator('.launch-screen').waitFor({ ...startup, state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).first().click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).first().click();
    await page.locator('.t2-chat-feed').waitFor(startup);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  }
  const theme = value => page.evaluate(value => { document.documentElement.dataset.theme = value; }, value);
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w,h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w,h]);
  async function checkActions(actions, opacity) {
    await actions.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    });
    assert.equal(await actions.evaluate(el => getComputedStyle(el).opacity), opacity);
    assert.equal(await actions.evaluate(el => getComputedStyle(el).pointerEvents === 'none'), opacity === '0');
  }
  async function checkFold(button, key) {
    const trace = await button.evaluateHandle(control => {
      const surface = document.getElementById(control.getAttribute('aria-controls'));
      const opening = control.getAttribute('aria-expanded') === 'false';
      const reduced = document.documentElement.dataset.reducedMotion === 'true' ||
        matchMedia('(prefers-reduced-motion: reduce)').matches;
      const frames = [];
      let frame;
      const sample = () => {
        const { x, width, height } = surface.getBoundingClientRect();
        frames.push({ x, width, height });
        frame = requestAnimationFrame(sample);
      };
      sample();
      return async () => {
        await Promise.allSettled(surface.getAnimations().map(animation => animation.finished));
        await new Promise(requestAnimationFrame);
        cancelAnimationFrame(frame);
        return { opening, reduced, frames, name: control.className };
      };
    });
    if (key) await button.press(key);
    else await button.click();
    const { opening, reduced, frames, name } = await trace.evaluate(stop => stop());
    await trace.dispose();
    const heights = new Set(frames.map(rect => rect.height)).size;
    console.log(name, opening ? 'open' : 'close', heights, 'distinct heights');
    assert.ok(reduced ? heights === 2 : heights > 2, name + ' should respect the motion setting');
    for (let i = 1; i < frames.length; i++) {
      const delta = frames[i].height - frames[i - 1].height;
      assert.ok(opening ? delta >= -0.5 : delta <= 0.5, name + ' reversed direction at frame ' + i);
      assert.equal(frames[i].x, frames[0].x, name + ' moved horizontally');
      assert.equal(frames[i].width, frames[0].width, name + ' changed width');
    }
  }
  async function checkPrompts(name) {
    const chat = page.locator('.t2-chat-shell');
    const short = chat.locator('#turn-short-q .t2-msg-request');
    const long = chat.locator('#turn-map-q .t2-msg-request');
    const text = long.locator('.user-text-viewport');
    const toggle = long.getByRole('button', { name: '展开全文' });
    await toggle.waitFor();
    // The shared bubble rules must be available on the first project visit,
    // before opening the temporary chat or any other lazy transcript entry.
    const bubbleStyle = await short.locator('.conversation-prompt').evaluate(el => {
      const style = getComputedStyle(el);
      return { fill: style.backgroundColor, padding: parseFloat(style.paddingInlineStart),
        radius: parseFloat(style.borderTopLeftRadius) };
    });
    assert.ok(bubbleStyle.fill !== 'rgba(0, 0, 0, 0)' && bubbleStyle.padding >= 12 && bubbleStyle.radius > 0,
      name + ' ' + JSON.stringify(bubbleStyle));
    for (const prompt of [short, long]) {
      const shell = await prompt.locator('.t2-msg-user-bubble').evaluate(el => {
        const css = getComputedStyle(el);
        return [css.padding, css.backgroundColor, css.borderWidth];
      });
      assert.deepEqual(shell, ['0px', 'rgba(0, 0, 0, 0)', '0px'], name + ' only the prompt paints a bubble');
    }
    assert.equal(await long.locator('.ref-chip').count(), 2);
    assert.equal(await chat.locator('.thread-turn-number').count(), 0);
    await short.evaluate(el => el.closest('.t2-msg-user').scrollIntoView({ block: 'start' }));
    const row = await short.boundingBox();
    const reply = chat.locator('#turn-short-a');
    const followup = chat.locator('#turn-followup-a');
    const before = await text.boundingBox();
    const screenshot = async file => {
      if (!process.env.WEAVE_QA_SCREEN) return;
      const end = await long.boundingBox();
      const clip = { x: row.x - 12, y: row.y - 12, width: row.width + 24, height: end.y + end.height - row.y + 12 };
      await page.screenshot({ path: path.join(output, file + '.png'), clip });
    };
    const toolbar = reply.locator('.message-actions');
    const timestamp = reply.locator('.t2-msg-time');
    const menuTrigger = toolbar.getByRole('button', { name: '更多回答操作' });
    await page.mouse.move(30, 36);
    await checkActions(toolbar, '0');
    await checkActions(timestamp, '0');
    const questionBox = await short.locator('.t2-msg-user-content').boundingBox();
    const header = await reply.locator('.t2-msg-agent-head').boundingBox();
    const answer = await reply.locator('.t2-msg-markdown').boundingBox();
    const next = await long.locator('.t2-msg-user-bubble').boundingBox();
    const gapAfter = (a, b) => b.y - a.y - a.height;
    const questionGap = gapAfter(questionBox, header);
    assert.ok(questionGap <= 28 && gapAfter(header, answer) <= 8, 'Keep the reply close to the prompt');
    const actionBox = await toolbar.boundingBox();
    const beforeActions = gapAfter(answer, actionBox);
    const beforeReply = gapAfter(actionBox, await followup.boundingBox());
    const beforePrompt = gapAfter(await followup.locator('.message-actions').boundingBox(), next);
    console.log(name, { questionGap, beforeActions, beforeReply, beforePrompt });
    const inline = row.width >= 640;
    if (inline) {
      assert.ok(actionBox.x >= answer.x + answer.width && beforeActions === -actionBox.height,
        'The actions sit beside a short reply and align with its bottom edge');
      const author = await reply.locator('.t2-msg-agent-head > strong').boundingBox();
      assert.equal(answer.x, author.x, 'The answer bubble starts under its author');
    } else {
      assert.equal(beforeActions, 4, 'Narrow replies keep the toolbar below the bubble');
      assert.equal(answer.x, header.x, 'Narrow replies reclaim the speaker gutter');
    }
    assert.equal(beforeReply, inline ? questionGap : questionGap - actionBox.height,
      'The toolbar should use the existing gap between replies');
    assert.equal(beforePrompt, beforeReply, 'Use the same clearance before a new prompt');
    assert.equal(await chat.locator('#turn-map-a').evaluate(el => getComputedStyle(el).marginBlockEnd), '0px',
      'The last answer uses the existing space above the composer');
    const positions = await chat.evaluateHandle(el => {
      const tracked = ['#turn-short-a', '#turn-followup-a', '#turn-map-q'].map(id => el.querySelector(id));
      const tops = () => tracked.map(node => node.getBoundingClientRect().top);
      const start = tops();
      let drift = 0;
      const sample = () => {
        drift = Math.max(drift, ...tops().map((top, index) => Math.abs(top - start[index])));
        frame = requestAnimationFrame(sample);
      };
      let frame = requestAnimationFrame(sample);
      return () => { cancelAnimationFrame(frame); return drift; };
    });
    if (name === 'question-dark') await screenshot('reply-idle');
    await reply.locator('.t2-msg-markdown').hover();
    await checkActions(toolbar, '1');
    await checkActions(timestamp, '1');
    await checkActions(followup.locator('.message-actions'), '0');
    await checkActions(followup.locator('.t2-msg-time'), '0');
    await menuTrigger.hover();
    await checkActions(toolbar, '1');
    if (name === 'question-dark') await screenshot('reply-hover');
    assert.deepEqual(await text.boundingBox(), before, 'Reply actions should not move the next question');
    await page.mouse.move(30, 36);
    await checkActions(toolbar, '0');
    await menuTrigger.press('Shift+Tab');
    await checkActions(toolbar, '1');
    await checkActions(timestamp, '1');
    await page.keyboard.press('Tab');
    assert.ok(await menuTrigger.evaluate(el => el.matches(':focus-visible')));
    await menuTrigger.blur();
    await checkActions(toolbar, '0');
    await checkActions(timestamp, '0');
    for (const prompt of [short, long]) {
      const content = prompt.locator('.t2-msg-user-content');
      const actions = prompt.locator('.message-actions');
      const copy = actions.getByRole('button', { name: '复制消息' });
      const bubble = await content.boundingBox();
      const bar = await actions.boundingBox();
      const following = await reply.boundingBox();
      const right = row.x + row.width;
      assert.ok(Math.abs(bubble.x + bubble.width - right) < 1, 'Questions align to the right');
      if (inline) {
        assert.ok(bar.x + bar.width <= bubble.x && bar.y + bar.height === bubble.y + bubble.height, 'Toolbar beside the bubble');
      } else {
        assert.ok(bar.y >= bubble.y + bubble.height && Math.abs(bar.x + bar.width - right) < 1, 'Toolbar below the bubble');
      }
      if (prompt === short) {
        assert.ok(bubble.width < row.width * .6 && bar.y + bar.height <= following.y);
      } else {
        assert.ok(bubble.x - row.x >= 20 && bubble.width >= row.width * (inline ? .75 : .8), 'Long messages keep a left gutter');
        assert.ok(before.width >= bubble.width - 34, 'No side columns within the bubble');
      }
      await page.mouse.move(row.x + 4, bubble.y + 10);
      await checkActions(actions, '0');
      await content.hover();
      await checkActions(actions, '1');
      await page.mouse.move(bar.x + 12, bar.y + bar.height / 2, { steps: 8 });
      await checkActions(actions, '1');
      assert.deepEqual(await content.boundingBox(), bubble, 'Hover should not reflow the text');
      assert.deepEqual(await reply.boundingBox(), following, 'Hover should not push the reply down');
      console.log(name, prompt === short ? 'short' : 'long', bubble.width, 'column', row.width, 'gap', bubble.x - row.x);
      if (prompt === long || name === 'question-dark') await screenshot(prompt === short ? 'question-short' : name);
      await page.mouse.move(30, 36);
      await checkActions(actions, '0');
      // Keyboard navigation reveals the toolbar. Pointer focus alone does not.
      // Approach the long message from its fold toggle. Tabbing past it can
      // scroll to an off-screen control in the next reply on shorter screens.
      await copy.press(prompt === long ? 'Shift+Tab' : 'Tab');
      await page.keyboard.press(prompt === long ? 'Tab' : 'Shift+Tab');
      assert.ok(await copy.evaluate(el => el.matches(':focus-visible')));
      await checkActions(actions, '1');
      await copy.blur();
      await checkActions(actions, '0');
    }
    const drift = await positions.evaluate(stop => stop());
    await positions.dispose();
    console.log(name, 'maximum vertical movement during hover and focus', drift);
    assert.equal(drift, 0);
    await checkFold(toggle, 'Enter');
    const expanded = await text.boundingBox();
    assert.ok(expanded.height > before.height);
    assert.equal(expanded.x, before.x);
    assert.equal(expanded.width, before.width);
    await checkFold(long.getByRole('button', { name: '收起' }), 'Space');
    assert.equal((await text.boundingBox()).height, before.height);
    await toggle.blur();
  }
  await open(title);
  await theme('light');
  await page.locator('.t2-msg-markdown table').waitFor();
  const handoff = page.locator('.t2-msg-markdown pre:has(.language-pi-result)');
  assert.ok(await page.locator('.t2-msg-markdown pre:has(.language-sh)').isVisible());
  await page.getByRole('button', { name: '查看交接数据' }).waitFor();
  assert.equal(await handoff.isVisible(), false);
  await checkFold(page.getByRole('button', { name: '查看交接数据' }));
  assert.equal(JSON.parse(await handoff.innerText()).key, 'navigation');
  await checkFold(page.getByRole('button', { name: '收起交接数据' }));
  await handoff.waitFor({ state: 'hidden' });
  assert.equal(await handoff.isVisible(), false);
  // The main chat includes a history button when expanded, unlike the member view.
  const cards = page.locator('#turn-map-a .reply-card');
  const taskToggle = cards.locator('.turn-todo-toggle');
  await checkFold(taskToggle, 'Enter');
  await cards.getByRole('button', { name: '查看历史任务' }).waitFor();
  const headers = await cards.locator('.reply-card-bar').evaluateAll(bars => bars.map(bar => {
    const icon = bar.querySelector('.reply-card-icon').getBoundingClientRect();
    return [bar.offsetHeight, icon.left, icon.width, bar.querySelector('.reply-card-title').getBoundingClientRect().left];
  }));
  assert.equal(headers.length, 2);
  assert.deepEqual(headers[0], headers[1], 'The Markdown and checklist headers should align in the desktop build');
  console.log('Reply card header height, icon left, icon size and title left', headers[0]);
  await checkFold(taskToggle, 'Space');
  await taskToggle.blur();
  await checkPrompts('question-light');
  await theme('dark');
  await checkPrompts('question-dark');
  await theme('light');
  // Check this reply immediately after the pointer move, before taking screenshots.
  const toolbar = page.locator('#turn-map-a .message-actions');
  await page.locator('#turn-map-a').evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'instant' }));
  await page.mouse.move(30, 36);
  await checkActions(toolbar, '0');
  await capture('reading');
  await page.locator('.t2-msg-markdown').last().hover();
  await checkActions(toolbar, '1');
  await capture('actions');
  const labels = bar => bar.getByRole('button').evaluateAll(buttons => buttons.map(b => b.ariaLabel));
  assert.deepEqual(await labels(toolbar), ['复制回答', '从这里继续', '更多回答操作']);
  await runAnswerAction(toolbar, '删除本轮问答');
  const confirm = page.getByRole('alertdialog', { name: '删除本轮问答？' });
  await confirm.getByRole('button', { name: '取消' }).click();
  await confirm.waitFor({ state: 'hidden' });
  await page.locator('#turn-map-a .t2-msg-markdown').hover();
  const continueHere = toolbar.getByRole('button', { name: '从这里继续' });
  assert.equal(await continueHere.locator('svg.lucide-branch').count(), 1);
  await continueHere.click();
  await page.getByRole('button', { name: '恢复默认续聊路径' }).click();
  await page.locator('.t2-chat-feed').evaluate(el => el.scrollTop = 0);
  const preview = page.getByRole('button', { name: '放大预览：Weave' });
  await preview.waitFor();
  await capture('photo');
  const lightbox = page.getByRole('dialog', { name: '图片预览' });
  await preview.click();
  await lightbox.waitFor(startup);
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'detached' });
  await page.locator('.t2-chat-feed').evaluate(el => el.scrollTop = el.scrollHeight);
  await theme('dark');
  await size(900, 680);
  await page.locator('.t2-chat-shell .t2-msg-markdown table').waitFor();
  const pane = page.locator('.t2-chat-shell');
  // Keep both replies and the next prompt's hover targets in the viewport.
  await size(900, 850);
  await pane.evaluate(el => el.style.maxWidth = '420px');
  await checkPrompts('question-narrow');
  await pane.evaluate(el => el.style.removeProperty('max-width'));
  await size(900, 680);
  await capture('reading-dark');
  for (const [name, id] of [['检查工作区磁盘占用','task'],['优化空间桌面的导航体验','plan'],['选择数据更新策略','choice'],['验证账号支持的模型','failure'],['梳理工作区文档','running']]) {
    await open(name);
    await theme(id === 'task' || id === 'failure' ? 'light' : 'dark');
    await capture(id);
    if (id === 'failure') {
      assert.equal(await page.locator('.t2-msg-error-card').count(), 1);
      assert.equal(await page.locator('.t2-msg-markdown').count(), 0);
      await page.locator('.t2-msg-error-details summary').click();
      assert.match(await page.locator('.t2-msg-error-details pre').innerText(), /not supported/);
    }
  }
  await open(title);
  await page.locator('.t2-msg-markdown').last().hover();
  await runAnswerAction(toolbar, '查看本轮网络与模型调用');
  await page.locator('.t2-turn-requests-drawer').waitFor(startup);
  await page.locator('.t2-turn-req-empty').waitFor();
  await capture('requests');

  // A docked source panel can stay mounted after Escape without pinning the toolbar.
  await app.evaluate(({ ipcMain }) => {
    const now = Date.now();
    ipcMain.removeHandler('pi:temporary-read');
    ipcMain.handle('pi:temporary-read', () => ({
      id: 'panel-test', title: '梳理迭代计划', modelRef: 'fixture/quick', thinkingLevel: 'low', messages: [
        { role: 'user', timestamp: now - 3000, content: [{ type: 'text', text: '检查迭代计划' }] },
        { role: 'assistant', timestamp: now - 2000, content: [
          { type: 'toolCall', id: 'plan', name: 'web_fetch', arguments: { url: 'https://example.invalid/plan' } },
        ] },
        { role: 'toolResult', toolCallId: 'plan', toolName: 'web_fetch', timestamp: now - 1000, content: [{ type: 'text', text: '迭代计划' }] },
        { role: 'assistant', timestamp: now, content: [{ type: 'text', text: '本周先检查对话阅读体验。' }] },
        { role: 'user', timestamp: now + 1, content: [{ type: 'text', text: '列出验收步骤。' }] },
      ],
    }));
  });
  await page.keyboard.press('Escape');
  await size(1320, 850);
  await page.getByRole('button', { name: /^切换空间/ }).click();
  await page.getByRole('menuitemradio', { name: '聊天空间' }).click();
  await page.locator('.temp-history-row').filter({ hasText: '梳理迭代计划' }).click();
  const temporary = page.locator('.temporary-chat .assistant-turn');
  const temporaryActions = temporary.locator('.message-actions');
  const followup = page.locator('.temporary-messages .user-bubble').last();
  await temporaryActions.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  // The last bubble also animates on history selection, after the shell transition.
  await followup.evaluate(el => Promise.allSettled(el.closest('.temporary-messages').getAnimations({ subtree: true })
    .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)));
  const idle = await followup.boundingBox();
  const controls = await temporaryActions.boundingBox();
  const clearance = idle.y - controls.y - controls.height;
  assert.equal(clearance, 28, 'Temporary chat keeps its own gap below the toolbar');
  await temporary.hover();
  await checkActions(temporaryActions, '1');
  assert.deepEqual(await followup.boundingBox(), idle);
  await temporary.locator('.web-sources-trigger').click();
  await page.locator('.web-sources-dialog').waitFor();
  await page.mouse.move(30, 36);
  await page.keyboard.press('Escape');
  await page.locator('.web-sources-dialog').waitFor({ state: 'hidden' });
  await page.locator('.temporary-chat .composer-editor').click();
  await checkActions(temporaryActions, '0');
  assert.deepEqual(issues, []);
} catch (error) {
  if (process.env.WEAVE_QA_SCREEN) await page?.screenshot({ path: path.join(output, 'error.png'), scale: 'css' });
  throw error;
} finally {
  try { await app?.close(); }
  finally { await rm(process.env.WEAVE_QA_SCREEN ? profile : output, { recursive: true, force: true }); }
}
