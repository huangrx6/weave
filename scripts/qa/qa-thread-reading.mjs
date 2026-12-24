// Exercise the shipped thread renderer in an isolated profile. Only local history is read.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const output = path.resolve('.qa/thread-reading');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'secondary');
await mkdir(cwd);
await mkdir(other);
await copyFile('assets/icon.png', path.join(cwd, 'logo.png'));
const issues = [];
let app, page;
try {
  ({ app, page } = await launchTestDesktop(cwd, profile, 1320, 850));
  await page.locator('.spatial-shell').waitFor();
  page.on('pageerror', error => issues.push(error.message));
  const database = path.join(profile, 'studio.sqlite');
  await seedSpatialPages(page, database, cwd, other);
  const db = new DatabaseSync(database);
  const answer = [
    '已经清理完成了。右侧的**对话模型选择器**保留。',
    '- 画板按轮次展示对话，共用消息、输入框和执行记录。\n- 切换视图保留草稿与阅读位置。',
    '### 切换视图',
    '| 从哪里开始 | 可以做什么 |\n| --- | --- |\n| 对话 | 在回答下方跳到对应轮次 |\n| 画板 | 从该轮回到原文 |',
    '> 改动仍在本地，尚未提交或发布。',
    '```sh\npnpm run build\ngit diff --check\n```',
  ].join('\n\n');
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='map-q'").run('这块的图解设置按钮和面板的代码也可以删除掉了');
  db.prepare("UPDATE weave_team_thread_events SET content=? WHERE id='map-a'").run(answer);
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
      const sizes = [...document.querySelectorAll('.t2-chat-feed,.t2-msg-agent-body,.t2-msg-markdown,.weave-composer-shell,.t2-event-card')];
      return {
        overflow: sizes.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className),
        actions: [...document.querySelectorAll('.t2-msg-agent .message-actions')].at(-1)?.checkVisibility({ opacityProperty: true }),
        width: feed.clientWidth,
      };
    });
    console.log(name, layout);
    assert.deepEqual(layout.overflow, [], name);
    if (layout.actions !== undefined) assert.equal(layout.actions, true, 'Reply actions visible on ' + name);
  };
  async function open(name) {
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).first().click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).first().click();
    await page.locator('.t2-chat-feed').waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  }
  const theme = value => page.evaluate(value => { document.documentElement.dataset.theme = value; }, value);
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w,h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w,h]);
  await open(title);
  await theme('light');
  await page.locator('.t2-msg-markdown table').waitFor();
  await page.mouse.move(30, 36);
  await capture('reading');
  await page.locator('.t2-msg-markdown').last().hover();
  await capture('actions');
  const more = page.getByRole('button', { name: '更多回答操作' }).last();
  await more.click();
  await page.getByRole('menu', { name: '回答操作' }).waitFor();
  await capture('more');
  await page.keyboard.press('Escape');
  await page.getByRole('menu', { name: '回答操作' }).waitFor({state: 'hidden'});
  await page.getByRole('button', { name: '在画板中查看' }).last().click();
  await page.locator('.conversation-round').first().waitFor();
  await capture('board');
  await page.locator('.t2-chat-feed').evaluate(el => el.scrollTop = 0);
  const preview = page.getByRole('button', { name: '放大预览：Weave' });
  await preview.waitFor();
  await capture('photo');
  const lightbox = page.getByRole('dialog', { name: '图片预览' });
  await preview.click();
  await lightbox.waitFor();
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'detached' });
  await page.locator('.t2-chat-feed').evaluate(el => el.scrollTop = el.scrollHeight);
  await theme('dark');
  await size(900, 680);
  await capture('board-dark');
  // The sidebar can collapse at this width. Return directly from the answer.
  await page.getByRole('button', { name: '在对话中查看', exact: true }).last().click();
  await page.locator('.t2-chat-shell:not(.is-board) .t2-msg-markdown table').waitFor();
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
  await more.click();
  await page.getByRole('menu', { name: '回答操作' }).getByText('查看本轮网络与模型调用').click();
  await page.locator('.t2-turn-requests-drawer').waitFor();
  await page.locator('.t2-turn-req-empty').waitFor();
  await capture('requests');
  assert.deepEqual(issues, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'error.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
