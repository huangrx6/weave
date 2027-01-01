/** Isolated desktop. Replace only the local attention feed and reply sinks, never grant a real permission. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, {recursive:true});
const profile = await mkdtemp(root + 'inbox-');
let app, page;
try {
  ({ app, page } = await launchTestDesktop(profile, profile + '/data', 1320, 840, { development: process.env.WEAVE_INBOX_DEV === '1' }));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({state:'hidden'});
  const box = page.locator('dialog.needs-you-dialog');
  const open = () => page.locator('.spatial-inbox-btn').click();
  const button = name => box.getByRole('button', {name, exact:true});
  const escape = () => page.keyboard.press('Escape');
  const settled = () => box.evaluate(async el => {
    await Promise.allSettled(el.getAnimations({subtree:true}).filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished));
    const r = el.getBoundingClientRect();
    return Math.abs(r.x + r.width/2 - innerWidth/2) < 2 && Math.abs(r.y + r.height/2 - innerHeight/2) < 2
      && ![el,...el.querySelectorAll('header, aside, .ny-batch, .ny-scroll, .ny-operation, .ny-options, .needs-you-footer, .ny-list')].some(node => node.scrollWidth > node.clientWidth + 1);
  });
  const dimensions = () => box.evaluate(el => [el.offsetWidth, el.offsetHeight]);
  const checkActions = async (scrolling = false) => {
    const layout = await box.locator('.needs-you-item').evaluate(el => {
      const scroll = el.querySelector('.ny-scroll');
      const end = scroll.lastElementChild.getBoundingClientRect();
      const footer = el.querySelector('.needs-you-footer');
      const button = footer.querySelector('.spatial-primary-btn').getBoundingClientRect();
      return {
        scrolls: scroll.scrollHeight > scroll.clientHeight + 1,
        gap: button.top - end.bottom,
        bottom: el.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom,
        inset: end.right - button.right,
      };
    });
    assert.equal(layout.scrolls, scrolling);
    if (scrolling) assert.ok(Math.abs(layout.bottom) <= 1, 'Long content keeps actions visible');
    else {
      assert.ok(layout.gap >= 0 && layout.gap < 44, 'Short content keeps actions close');
      assert.ok(Math.abs(layout.inset) <= 1, 'Action follows the reading column');
    }
  };
  const check = async (name, theme) => {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.mouse.move(0, 0);
    assert.ok(await settled(), name);
    assert.equal(await box.locator(':scope > header').evaluate(el => el.offsetHeight), 44);
    if (process.env.WEAVE_INBOX_PREVIEW) {
      const path = root + 'inbox-check/';
      await mkdir(path, {recursive:true});
      await box.screenshot({path:path + name + '.png',scale:'css',animations:'disabled'});
    }
  };
  await open();
  await box.getByText('暂无待处理事项').waitFor();
  await check('empty','dark');
  const emptySize = await dimensions();
  await escape();
  await box.waitFor({state:'detached'});
  await app.evaluate(({ipcMain, BrowserWindow}) => {
    const fixture = globalThis.inboxTest = { replies: [], fail:false, diagramCalls:0 };
    const item = (id,kind,threadTitle,content,payload={},project='Weave') => ({
      id:String(id),kind,threadId:'thread-' + id,threadTitle,threadSeqNo:41-id,content,payload,workspace:'/demo/'+project,
      createdAt:Date.now() - id*180000,botName:'设计助手',
    });
    fixture.needsYou = [
      item(1,'escalation','确认新版首页的布局','首页的导航已完成。最近打开的项目应该按哪种方式展示？',{options:['卡片视图，显示封面和最近更新时间','紧凑列表，方便浏览更多项目']}),
      item(2,'permission_request','更新组件文档','需要读取项目说明，核对组件名称。',{toolName:'read',path:'docs/components.md'},'设计系统'),
      item(3,'plan_proposal','审阅发布前检查计划','发布前还有三项检查。',{nodes:['核对变更','运行构建','检查安装包'].map(title=>({title}))}),
      item(4,'failed','同步素材目录','ETIMEDOUT\n'+'X'.repeat(400),{},'素材库'),
      item(5,'interrupted','继续整理本周的反馈。' + '请逐项核对活动日志 formatDuration 和测试文件 src/duration.test.cjs。'.repeat(3),'上一次执行已中断。'),
      item(6,'relay_cap','检查协作进度','达到本轮接力上限。'),
    ];
    fixture.readyForReview = [{threadId:'r',seqNo:12,title:'完善导航图标',workspace:'/demo/设计系统',branchName:'design/icons',changedFiles:4,addedLines:67,removedLines:12,verifyStatus:'passed',reviewVerdict:'changes_requested',botName:'审查员',updatedAt:Date.now()}];
    function mock(channel, fn) { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); }
    mock('pi:team-attention', async () => {
      if (fixture.fail) throw Error('模拟读取失败');
      const snapshot = {needsYou:fixture.needsYou, readyForReview:fixture.readyForReview, counts:{total:fixture.needsYou.length+fixture.readyForReview.length,running:0}};
      if (fixture.arriveDuringRead) {
        // A second thread asks a question while a slow final snapshot is in transit.
        fixture.arriveDuringRead = false;
        fixture.needsYou = [item(12, 'escalation', '并发确认', '是否继续？'), ...fixture.needsYou];
        BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread',id:'thread-12'});
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      return snapshot;
    });
    mock('pi:team-draw-decision-microdiagrams', () => {
      fixture.diagramCalls++;
      return {diagrams:[]};
    });
    mock('pi:team-thread-dispatch', (_event, thread) => {
      const id = thread.slice('thread-'.length);
      fixture.replies.push([id, 'dispatch']);
      if (fixture.failAgain) {
        fixture.failAgain = false;
        fixture.needsYou = [item(id, 'failed', '同步素材目录', '重试后仍未连接')];
        return;
      }
      fixture.needsYou = fixture.needsYou.filter(item => item.id !== id);
    });
    for (const channel of ['pi:team-thread-reply-escalation','pi:team-thread-resolve-permission']) {
      mock(channel, (_event, _thread, id, value) => {
        fixture.replies.push([id,value]);
        fixture.needsYou = fixture.needsYou.filter(item => item.id !== id);
        if (id === '10') fixture.arriveDuringRead = true;
        if (id === fixture.failAfterReply) {
          fixture.needsYou.unshift(item(11, 'failed', '恢复线程失败', '模拟恢复失败'));
          throw Error('模拟恢复失败');
        }
      });
    }
  });
  await open();
  const row = text => box.locator('.ny-row').filter({hasText:text});
  const input = box.getByRole('textbox',{name:'自定义回复'});
  await input.waitFor();
  await check('decisions','light');
  await checkActions();
  assert.deepEqual(await dimensions(), emptySize);
  const compact = button('紧凑列表，方便浏览更多项目');
  await button('卡片视图，显示封面和最近更新时间').click();
  await compact.click();
  await button('刷新收件箱').click();
  await box.locator('.ny-options button[aria-pressed=true]:enabled').waitFor();
  assert.equal(await compact.getAttribute('aria-pressed'), 'true');
  assert.equal(await app.evaluate(() => globalThis.inboxTest.diagramCalls), 0);
  await input.fill('按更新时间排序');
  await compact.click();
  assert.equal(await input.inputValue(),'');
  await compact.click();
  assert.ok(await button('回复并继续').isDisabled());
  await button('刷新收件箱').click();
  await button('恢复草稿').click();
  assert.equal(await input.inputValue(),'按更新时间排序');
  assert.ok(await input.evaluate(el => el === document.activeElement));
  // Background prompts are links only. The inbox must never repeat private tool details.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    for (const kind of ['thread', 'temporary']) {
      window.webContents.send('pi:confirm-request', {
        id: 'qa-' + kind, tool: 'shell', title: 'private-tool-title', message: 'private-tool-command',
        explanation: 'private-tool-reason', owner: { key: kind + ':qa', title: '后台授权 ' + kind, cwd: '/demo/私有项目' },
      });
    }
  });
  await row('后台授权 thread').waitFor();
  await row('后台授权 temporary').waitFor();
  assert.equal(await input.inputValue(), '按更新时间排序');
  for (const kind of ['thread', 'temporary']) {
    await row('后台授权 ' + kind).click();
    const panel = box.locator('.needs-you-item');
    assert.ok((await panel.innerText()).includes(kind === 'thread' ? '私有项目' : '聊天空间'));
    assert.equal(await panel.getByRole('button').count(), 1);
    assert.ok(await button('打开对话').isEnabled());
    assert.ok(!(await box.innerHTML()).includes('private-tool-'));
    assert.equal(await page.locator('dialog[open]').count(), 1);
  }
  await app.evaluate(({BrowserWindow}) => {
    for (const id of ['qa-thread', 'qa-temporary']) BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-dismissed', id);
  });
  for (const kind of ['thread', 'temporary']) await row('后台授权 ' + kind).waitFor({state:'detached'});
  await input.waitFor();
  await input.focus();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-request', {
    id: 'qa-later', owner: { key: 'thread:later', title: '另一条待授权操作' },
  }));
  await row('另一条待授权操作').waitFor();
  assert.equal(await input.inputValue(), '按更新时间排序');
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-dismissed', 'qa-later'));
  await row('组件文档').click();
  // Focusing the first search result without clicking its row should also pin the draft.
  const filter = box.getByRole('searchbox', {name:'搜索收件箱'});
  await filter.fill('首页');
  await input.focus();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-request', {
    id: 'qa-filter', owner: { key: 'thread:filtered', title: '首页待授权' },
  }));
  await row('首页待授权').waitFor();
  assert.equal(await input.inputValue(), '按更新时间排序');
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-dismissed', 'qa-filter'));
  await row('首页待授权').waitFor({state:'detached'});
  await filter.clear();
  await row('组件文档').click();
  await button('仅本次允许').click();
  await check('permission','dark');
  assert.equal(await box.locator('header .ny-batch').count(), 0);
  const batch = box.locator('aside .ny-batch');
  const controls = await batch.locator('button').evaluateAll(btns => btns.map(b => [b.offsetWidth, b.offsetHeight]));
  assert.equal(controls.length, 2);
  assert.ok(controls[0].every((x,i) => Math.abs(x - controls[1][i]) <= 1));
  await checkActions();
  const initialViewport = await page.evaluate(() => [innerWidth, innerHeight]);
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const [width, height] of [[1920,1080],[2560,1440],[1024,700],[720,560]]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:false});
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      const [w,h] = await dimensions();
      assert.ok(w <= width - 32 && h <= height - 32 && w <= 1320 && h <= 880);
      if (width >= 1024) assert.ok(Math.abs(w - 1.5 * h) <= 2, "inbox proportions");
      if (width >= 1920) assert.ok(w > emptySize[0] && h > emptySize[1]);
      assert.ok(await settled(), 'inbox ' + width);
      if (width === 1920) {
        await check('large','dark');
        await checkActions();
      }
    }
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, initialViewport);
    await cdp.detach();
  }
  assert.deepEqual(await dimensions(), emptySize);
  await button('清除选择').click();
  const keepDrafts = button('保留草稿');
  assert.equal(await page.locator('dialog[open]').count(), 1);
  assert.ok(await keepDrafts.evaluate(button => button === document.activeElement));
  assert.ok(await button('确认决定').isDisabled());
  await check('discard','light');
  await page.keyboard.press('Enter');
  await keepDrafts.waitFor({state:'detached'});
  assert.ok(await button('清除选择').evaluate(button => button === document.activeElement));
  await button('批量提交 2').waitFor();
  // Scope the list without granting anything or losing selections outside the filter.
  const category = name => box.getByRole('radio', {name, exact:true});
  await category('待恢复').click();
  assert.equal(await box.locator('.ny-row').count(),3);
  assert.ok(await button('批量提交 2').isDisabled());
  await page.keyboard.press('ArrowRight');
  assert.equal(await category('待审阅').getAttribute('aria-checked'), 'true');
  assert.equal(await box.locator('.ny-row').count(),2);
  await filter.fill('设计系统　审查员 ＃１２');
  assert.equal(await box.locator('.ny-row').count(),1);
  assert.equal(await box.locator('.ny-count').innerText(),'1 / 7');
  await filter.press('ArrowDown');
  assert.ok(await row('导航图标').evaluate(el => el === document.activeElement));
  await box.getByText('建议修改', {exact:true}).waitFor();
  await box.getByText('验证通过', {exact:true}).waitFor();
  await check('review','dark');
  await checkActions();
  await escape();
  assert.equal(await box.locator('.ny-row').count(),2);
  await escape();
  assert.equal(await box.locator('.ny-row').count(),7);
  assert.equal(await box.locator('.ny-chosen').count(),2);
  await row('组件文档').click();
  await filter.fill('组件');
  assert.ok(await button('批量提交 2').isDisabled());
  await filter.clear();
  assert.equal(await box.locator('.ny-row svg').count(),0);
  assert.equal(await box.locator('.ny-chosen').count(),2);
  await box.getByText('docs/components.md', {exact:true}).waitFor();
  await box.getByText('将此对话切换为全自动模式').waitFor();
  await button('确认决定').click();
  await box.getByRole('heading',{name:'授权给「更新组件文档」？'}).waitFor();
  assert.equal(await page.locator('dialog[open]').count(), 1);
  assert.ok(await button('返回待处理').evaluate(el => document.activeElement === el));
  await check('grant-review','dark');
  await checkActions();
  await button('返回待处理').click();
  await button('确认决定').waitFor();
  assert.ok(await button('确认决定').evaluate(el => document.activeElement === el));
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length),0);
  await row('新版首页').click();
  assert.equal(await input.inputValue(),'按更新时间排序');
  await button('回复并继续').click();
  await row('新版首页').waitFor({state:'detached'});
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies[0][1].reply),'按更新时间排序');
  await row('组件文档').click();
  await page.keyboard.press('ArrowDown');
  await button('审阅计划').waitFor();
  await row('同步素材').click();
  await button('查看原始错误').click();
  await check('error','light');
  await filter.fill('no such item');
  await button('显示全部事项').click();
  await row('导航图标').click();
  await button('查看改动').waitFor();
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(400,400);
    win.setContentSize(620,580);
  });
  await button('返回列表').click();
  await category('待回应').click();
  await filter.fill('无此人');
  await button('显示全部事项').click();
  assert.ok(await filter.evaluate(el => el === document.activeElement));
  assert.equal(await category('全部').getAttribute('aria-checked'), 'true');
  await filter.fill('发布前');
  await filter.press('Enter');
  await box.locator('.ny-heading h3:focus').waitFor();
  await check('narrow','dark');
  await checkActions();
  await escape();
  await row('发布前').and(page.locator(':focus')).waitFor();
  await filter.clear();
  // Never show a second operation in place of one dismissed by another window.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-request', {
    id:'qa-resolved', owner:{key:'thread:resolved', title:'即将关闭的请求'},
  }));
  await row('即将关闭的请求').click();
  await button('打开对话').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('pi:confirm-dismissed', 'qa-resolved'));
  await box.locator('.ny-row[aria-current=true]:focus').waitFor();
  assert.equal(await button('返回列表').count(),0);
  await escape();
  await box.waitFor({state:'detached'});
  await app.evaluate(() => {globalThis.inboxTest.fail = true;});
  await open();
  await button('重新加载').waitFor();
  const errorSize = await dimensions();
  await app.evaluate(() => {globalThis.inboxTest.fail = false;});
  await button('重新加载').click();
  await row('组件文档').waitFor();
  assert.deepEqual(await dimensions(), errorSize);
  await escape();
  await box.waitFor({state:'detached'});
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1250,800));
  await page.waitForFunction(() => innerWidth > 710);
  await open();
  await row('组件文档').click();
  await button('拒绝').click();
  await row('同步素材').click();
  assert.equal(await box.locator('.ny-options').count(), 0);
  await button('查看原始错误').click();
  await box.locator('.ny-error-details pre').waitFor();
  await button('收起原始错误').click();
  await button('重新执行').click();
  await button('确认重新执行').waitFor();
  await button('取消选择').click();
  assert.equal(await button('确认重新执行').count(), 0);
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length), 1);
  await button('重新执行').click();
  await app.evaluate(() => { globalThis.inboxTest.needsYou.find(item => item.id === '4').content = '新的失败原因'; });
  await button('批量提交 2').click();
  await box.getByRole('alert').waitFor();
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length),1);
  await button('重新执行').click();
  await button('批量提交 2').click();
  await row('同步素材').waitFor({state:'detached'});
  assert.deepEqual(await app.evaluate(() => globalThis.inboxTest.replies.slice(1)),[['2','deny'],['4','dispatch']]);
  await app.evaluate(() => {
    const fixture = globalThis.inboxTest;
    fixture.last = fixture.needsYou.find(item => item.id === '5');
    fixture.failAgain = true;
  });
  await row('整理本周').click();
  assert.equal(await box.locator('.ny-options').count(), 0);
  const subject = box.locator('.ny-heading h3');
  assert.ok(await subject.evaluate(el =>
    el.scrollWidth > el.clientWidth && el.clientWidth === el.parentElement.clientWidth
    && el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1
    && getComputedStyle(el).textOverflow === 'ellipsis'), 'A long subject gets the full line');
  await subject.hover();
  const fullTitle = box.getByRole('tooltip');
  await fullTitle.waitFor();
  assert.equal(await fullTitle.innerText(), await subject.textContent());
  await page.mouse.move(0, 0);
  await fullTitle.waitFor({state:'hidden'});
  await box.locator('.needs-you-footer').getByRole('button', {name:'打开对话'}).waitFor();
  await button('恢复执行').dblclick();
  await button('确认恢复执行').waitFor();
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length), 3);
  await button('取消选择').click();
  await button('恢复执行').click();
  await button('确认恢复执行').click();
  await row('同步素材').waitFor();
  await button('重新执行').waitFor();
  assert.equal(await button('确认重新执行').count(), 0);
  const resized = await dimensions();
  // Track every layout change through empty, populated, filtered and last-item states.
  await box.evaluate(el => {
    window.inboxSizes = [];
    const observer = new ResizeObserver(() => window.inboxSizes.push([el.offsetWidth, el.offsetHeight]));
    observer.observe(el);
  });
  await app.evaluate(() => {
    const fixture = globalThis.inboxTest;
    fixture.needsYou = [];
    fixture.readyForReview = [];
  });
  await button('刷新收件箱').click();
  await box.getByText('暂无待处理事项').waitFor();
  assert.deepEqual(await dimensions(), resized);
  await app.evaluate(() => { globalThis.inboxTest.needsYou = [globalThis.inboxTest.last]; });
  await button('刷新收件箱').click();
  await row('整理本周').click();
  await filter.fill('no such item');
  await button('显示全部事项').click();
  await button('恢复执行').click();
  await button('确认恢复执行').click();
  await box.getByText('暂无待处理事项').waitFor();
  assert.deepEqual(await box.evaluate(() => window.inboxSizes), [resized]);
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].setContentSize(420,580);
    const fixture = globalThis.inboxTest;
    fixture.needsYou = ['7','8'].map(id => ({
      ...fixture.last, id, kind:'permission_request', threadId:'thread-' + id, threadTitle:'检查资源 ' + id,
      content:'核对目录。', payload:{toolName:'shell',command:'ls ' + 'folder/'.repeat(60)},
    }));
  });
  await button('刷新收件箱').click();
  for (const id of ['7','8']) {
    await row('检查资源 ' + id).click();
    await button(id === '7' ? '仅本次允许' : '此对话始终允许').click();
    const choices = box.locator('.ny-options button');
    assert.equal(await choices.evaluateAll(items => new Set(items.map(item => item.offsetLeft)).size), 1);
    assert.ok(await settled());
    await checkActions(true);
    await button('返回列表').click();
  }
  await button('批量提交 2').waitFor();
  await check('narrow-batch','light');
  const before = await app.evaluate(() => globalThis.inboxTest.replies.length);
  await button('批量提交 2').click();
  await button('确认并核对下一项').dblclick({position:{x:8,y:8}});
  await box.getByRole('heading', {name: '授权给「检查资源 8」？'}).waitFor();
  const scope = box.locator('.ny-operation strong');
  assert.equal(await scope.innerText(), '此对话始终允许');
  assert.ok(await scope.evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.ny-scroll').getBoundingClientRect().bottom));
  assert.ok(await settled());
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length), before);
  await escape();
  await button('批量提交 2').waitFor();
  assert.ok(await button('批量提交 2').evaluate(el => document.activeElement === el));
  assert.equal(await box.locator('.ny-chosen').count(), 2);
  await button('清除选择').click();
  await batch.waitFor({state:'detached'});
  assert.equal(await box.locator('.ny-chosen').count(), 0);
  await row('检查资源 7').click();
  await button('仅本次允许').click();
  await button('确认决定').click();
  await button('返回待处理').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.inboxTest.needsYou[0].payload.command = 'ls docs';
    BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread', id:'thread-7'});
  });
  await box.getByRole('alert').waitFor();
  await box.getByText('ls docs', {exact:true}).waitFor();
  assert.ok(await button('确认决定').isDisabled());
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.length), before);
  await button('仅本次允许').click();
  await button('返回列表').click();
  await row('检查资源 8').click();
  await button('本轮允许').click();
  await button('返回列表').click();
  await button('批量提交 2').click();
  await button('确认并核对下一项').click();
  await button('确认并提交 2 项').click();
  await box.getByText('暂无待处理事项').waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.inboxTest.replies.slice(-2)),[['7','allow_once'],['8','allow_turn']]);
  // A reply can be recorded before the subsequent dispatch fails. Never retry it automatically.
  await app.evaluate(() => {
    const fixture = globalThis.inboxTest;
    fixture.failAfterReply = '9';
    fixture.needsYou = ['9','10'].map(id => ({
      ...fixture.last, id, kind:'escalation', threadId:'thread-' + id, threadTitle:'补充说明 ' + id,
      content:'如何继续？', payload:{},
    }));
  });
  await button('刷新收件箱').click();
  for (const id of ['9','10']) {
    await row('补充说明 ' + id).click();
    await input.fill('回复 ' + id);
    await button('返回列表').click();
  }
  await button('批量提交 2').click();
  await box.getByRole('alert').waitFor();
  assert.ok(await button('重新加载').evaluate(el => document.activeElement === el));
  await row('恢复线程失败').waitFor();
  assert.equal(await row('补充说明 9').count(), 0);
  assert.deepEqual(await app.evaluate(() => globalThis.inboxTest.replies.slice(-1)), [['9',{reply:'回复 9',resume:true}]]);
  await row('补充说明 10').click();
  assert.equal(await input.inputValue(), '回复 10');
  await button('重新加载').click();
  await box.getByRole('alert').waitFor({state:'detached'});
  await box.locator('textarea[name=inbox-reply]:enabled').waitFor();
  // A transient read error should clear automatically on recovery without losing a valid draft.
  await app.evaluate(() => { globalThis.inboxTest.fail = true; });
  await button('刷新收件箱').click();
  await box.getByRole('alert').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.inboxTest.fail = false;
    BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread',id:'thread-10'});
  });
  await box.getByRole('alert').waitFor({state:'detached'});
  assert.equal(await input.inputValue(), '回复 10');
  // If a question changes, its old reply must be discarded with visible feedback.
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.inboxTest.needsYou.find(item => item.id === '10').content = '新的问题';
    BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread',id:'thread-10'});
  });
  await box.getByRole('alert').filter({hasText:'相关选择已清除'}).waitFor();
  assert.equal(await input.inputValue(), '');
  assert.ok(await button('回复并继续').isDisabled());
  await input.fill('更新后的答复');
  await button('回复并继续').click();
  await row('并发确认').waitFor();
  assert.equal(await row('补充说明 10').count(), 0);
  assert.equal(await box.getByRole('alert').count(), 0);
  assert.deepEqual(await app.evaluate(() => globalThis.inboxTest.replies.filter(([id]) => id === '10')), [['10',{reply:'更新后的答复',resume:true}]]);
  await row('并发确认').click();
  await input.fill('暂不发送');
  await button('返回列表').click();
  await button('清除选择').click();
  await escape();
  await row('并发确认').click();
  assert.equal(await input.inputValue(), '暂不发送');
  await button('返回列表').click();
  await button('清除选择').click();
  await button('确认清除').click();
  await box.locator('.ny-row[aria-current=true]:focus').waitFor();
  await row('并发确认').click();
  assert.equal(await input.inputValue(),'');
  assert.equal(await app.evaluate(() => globalThis.inboxTest.replies.some(([id]) => id === '12')),false);
  await button('返回列表').click();
  await escape();
  await box.waitFor({state:'detached'});
  assert.deepEqual(errors, []);
  console.log('Inbox geometry, private prompt links, live updates, inline authorization, replies, search, keyboard, narrow mode, retry, stale choices and batch submit passed.');
} catch (cause) {
  console.error(await page?.locator('.needs-you-dialog').first().innerText({timeout:500}).catch(()=>null));
  throw cause;
} finally {
  await app?.close().catch(() => {});
  await rm(profile,{recursive:true,force:true});
}
