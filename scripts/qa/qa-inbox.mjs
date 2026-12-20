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
  ({ app, page } = await launchTestDesktop(profile, profile + '/data', 1320, 840));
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
  await app.evaluate(({ipcMain}) => {
    const fixture = globalThis.inboxTest = { replies: [], fail:false };
    const item = (id,kind,threadTitle,content,payload={},project='Weave') => ({
      id:String(id),kind,threadId:'thread-' + id,threadTitle,threadSeqNo:41-id,content,payload,workspace:'/demo/'+project,
      createdAt:Date.now() - id*180000,botName:'设计助手',
    });
    fixture.needsYou = [
      item(1,'escalation','确认新版首页的布局','首页的导航已完成。最近打开的项目应该按哪种方式展示？',{options:['卡片视图，显示封面和最近更新时间','紧凑列表，方便浏览更多项目']}),
      item(2,'permission_request','更新组件文档','需要读取项目说明，核对组件名称。',{toolName:'read',path:'docs/components.md'},'设计系统'),
      item(3,'plan_proposal','审阅发布前检查计划','发布前还有三项检查。',{nodes:['核对变更','运行构建','检查安装包'].map(title=>({title}))}),
      item(4,'failed','同步素材目录','ETIMEDOUT\n'+'X'.repeat(400),{},'素材库'),
      item(5,'interrupted','继续整理本周的反馈','上一次执行已中断。'),
      item(6,'relay_cap','检查协作进度','达到本轮接力上限。'),
    ];
    fixture.readyForReview = [{threadId:'r',seqNo:12,title:'完善导航图标',workspace:'/demo/设计系统',branchName:'design/icons',changedFiles:4,addedLines:67,removedLines:12,verifyStatus:'passed',updatedAt:Date.now()}];
    function mock(channel, fn) { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); }
    mock('pi:team-attention', () => {
      if (fixture.fail) throw Error('模拟读取失败');
      return {needsYou:fixture.needsYou, readyForReview:fixture.readyForReview, counts:{total:fixture.needsYou.length+fixture.readyForReview.length,running:0}};
    });
    mock('pi:team-draw-decision-microdiagrams', () => ({diagrams:[]}));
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
      });
    }
  });
  await open();
  const row = text => box.locator('.ny-row').filter({hasText:text});
  const input = box.getByRole('textbox',{name:'自定义回复'});
  await input.waitFor();
  await check('decisions','light');
  assert.deepEqual(await dimensions(), emptySize);
  await input.fill('按更新时间排序');
  await row('组件文档').click();
  await button('仅本次允许').click();
  await check('permission','dark');
  assert.equal(await box.locator('header .ny-batch').count(), 0);
  const batch = box.locator('aside .ny-batch');
  const controls = await batch.locator('button').evaluateAll(btns => btns.map(b => [b.offsetWidth, b.offsetHeight]));
  assert.equal(controls.length, 2);
  assert.ok(controls[0].every((x,i) => Math.abs(x - controls[1][i]) <= 1));
  assert.equal(await batch.evaluate(el => el.offsetTop), await box.locator('.needs-you-footer').evaluate(el => el.offsetTop));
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
      if (width === 1920) await check('large','dark');
    }
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, initialViewport);
    await cdp.detach();
  }
  assert.deepEqual(await dimensions(), emptySize);
  await button('清除选择').click();
  await page.locator('.confirm-cancel').click();
  await page.locator('.confirm-native-dialog').waitFor({state:'detached'});
  await button('批量提交 2').waitFor();
  const filter = box.getByRole('textbox', {name:'搜索收件箱'});
  await filter.fill('组件');
  assert.ok(await button('批量提交 2').isDisabled());
  await filter.clear();
  assert.equal(await box.locator('.ny-row svg').count(),0);
  assert.equal(await box.locator('.ny-chosen').count(),2);
  await box.getByText('docs/components.md', {exact:true}).waitFor();
  await box.getByText('将此画板切换为全自动模式').waitFor();
  await button('确认决定').click();
  await page.getByRole('button',{name:'返回待处理'}).click();
  await button('确认决定').waitFor();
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
  const search = box.getByRole('textbox',{name:'搜索收件箱'});
  await search.fill('no such item');
  await button('显示全部事项').click();
  await row('导航图标').click();
  await button('查看改动').waitFor();
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(400,400);
    win.setContentSize(620,580);
  });
  await button('返回列表').click();
  await row('发布前').click();
  await check('narrow','dark');
  await escape();
  await row('发布前').waitFor();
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
  await button('恢复执行').click();
  await button('确认执行').click();
  await row('同步素材').waitFor();
  await button('重新执行').waitFor();
  assert.ok(await button('确认执行').isDisabled());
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
  await search.fill('no such item');
  await button('显示全部事项').click();
  await button('恢复执行').click();
  await button('确认执行').click();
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
    await button('仅本次允许').click();
    const choices = box.locator('.ny-options button');
    assert.equal(await choices.evaluateAll(items => new Set(items.map(item => item.offsetLeft)).size), 1);
    assert.ok(await settled());
    await button('返回列表').click();
  }
  await button('批量提交 2').waitFor();
  await check('narrow-batch','light');
  await button('清除选择').click();
  await batch.waitFor({state:'detached'});
  assert.equal(await box.locator('.ny-chosen').count(), 0);
  await escape();
  await box.waitFor({state:'detached'});
  assert.deepEqual(errors, []);
  console.log('Fixed inbox geometry, decisions, permission cancellation, replies, search, keyboard, narrow mode, retry, stale choices and batch submit passed.');
} catch (cause) {
  console.error(await page?.locator('.needs-you-dialog').first().innerText({timeout:500}).catch(()=>null));
  throw cause;
} finally {
  await app?.close().catch(() => {});
  await rm(profile,{recursive:true,force:true});
}
