// Run against a built renderer. This fixture never executes a user's workspace.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-local');
await mkdir(out,{recursive:true});
const sandbox = await mkdtemp(path.join(out,'desktop-'));
const profile = path.join(sandbox,'profile');
await mkdir(profile);
const cwd = path.join(sandbox,'atlas-commerce');
await mkdir(cwd);
execFileSync('git',['init','-q','-b','main'],{cwd});
await writeFile(path.join(cwd,'server.cjs'), [
  'function approveRefund(paid, refunded, requested) {',
  '  const available = paid - refunded;',
  '  if (requested > available) {',
  '    throw new RangeError("Refund exceeds balance");',
  '  }',
  '  return requested;',
  '}',
  '',
  'const result = approveRefund(120, 40, 80);',
  'console.log("REFUND", result);',
  '',
].join('\n'));
await writeFile(path.join(cwd,'package.json'), JSON.stringify({name:'atlas-commerce', scripts:{test:'node server.cjs'}}));
await writeFile(path.join(cwd,'example.cjs'), '// repeated lines\ncheck();\ncheck();\n');
let app, page;
const errors = [];
try {
  ({app,page} = await launchProjectDesktop(cwd, profile, 1440, 920, { extraArgs: ['--weave-qa-hidden'] }));
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 45000 });
  const db = new DatabaseSync(path.join(profile,'studio.sqlite'));
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(cwd, 'Atlas Commerce', now, now);
  db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,isolation,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run('studio-demo',cwd,1,'退款测试','验证边界','ready','answered','standalone','workspace',now,now);
  const post = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,?,?)');
  post.run('q1','studio-demo',1,'user_message','退款刚好等于余额时允许通过。','{}',1,now);
  const patch = ['diff --git a/server.cjs b/server.cjs','--- a/server.cjs','+++ b/server.cjs','@@ -2,3 +2,3 @@',
    '   const available = paid - refunded;', '-  if (requested >= available) {', '+  if (requested > available) {',
    '     throw new RangeError("Refund exceeds balance");',''].join('\n');
  post.run('r1','studio-demo',2,'agent_turn','已调整退款上限判断。',JSON.stringify({userEventId:'q1',steps:[
    {kind:'tool',id:'e0',name:'edit',status:'completed',arguments:{path:'example.cjs'},patch:'@@ -2 +2 @@\n-before();\n+check();'},
    {kind:'tool',id:'e1',name:'edit',status:'completed',arguments:{path:'server.cjs'},patch},
  ]}),1,now+1);
  db.close();
  const view = async route => {
    await page.evaluate(data => localStorage.setItem('pi-studio:spatial-nav:v2',JSON.stringify(data)),{cwd,...route});
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({state:'hidden'});
  };
  const memory = async label => {
    const sample = await app.evaluate(({app,BrowserWindow}) => {
      const pid = BrowserWindow.getAllWindows()[0].webContents.getOSProcessId();
      const metric = app.getAppMetrics().find(item => item.pid === pid);
      return metric ? Math.round(metric.memory.workingSetSize / 1024) : undefined;
    });
    console.log('Main renderer working set (MiB)',label,sample);
  };
  const button = name => page.getByRole('button',{name,exact:true});
  const snapshot = async name => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({scale:'css', path:path.join(out,name+'.png')});
  };
  const state = () => page.evaluate(cwd => window.piApi.devStudio({action:'state',cwd}),cwd);
  await view({level:'project'});
  const openThread = button('打开对话 退款测试');
  const checkGallery = async () => {
    await openThread.waitFor();
    assert.equal(await button('打开开发').count(), 0);
    assert.equal(await button('项目文件').count(), 0);
    assert.ok(await page.locator('.spatial-inbox-btn').isVisible());
  };
  await checkGallery();
  await memory('project');
  await openThread.click();
  const studioTab = page.getByRole('tab', { name: '开发', exact: true });
  await studioTab.waitFor();
  const more = button('更多线程操作');
  await more.waitFor();
  assert.deepEqual(await page.locator('.spatial-header-slot.is-right > button:visible').evaluateAll(buttons =>
    buttons.map(button => button.getAttribute('aria-label'))), ['摘要', '更多线程操作']);
  await more.click();
  const threadMenu = page.getByRole('menu', { name: '对话操作', exact: true });
  await threadMenu.waitFor();
  const actions = threadMenu.getByRole('menuitem');
  assert.deepEqual(await actions.allTextContents(), ['重命名对话', 'AI 命名', '归档对话', '删除对话']);
  assert.equal(await actions.locator('svg').count(), await actions.count());
  assert.ok(await actions.evaluateAll(items => items.every((item, index) =>
    item.offsetLeft === items[0].offsetLeft && item.offsetWidth === items[0].offsetWidth && item.scrollWidth <= item.clientWidth &&
    (!index || item.offsetTop >= items[index - 1].offsetTop + items[index - 1].offsetHeight))));
  await threadMenu.screenshot({ path: path.join(out, 'thread-menu.png'), scale: 'css', animations: 'disabled' });
  await page.keyboard.press('Escape');
  await threadMenu.waitFor({ state: 'hidden' });
  await button('后退').click();
  await checkGallery();
  await runPaletteCommand(page, '打开开发');
  await page.locator('.dev-studio .ds-toolbar .pi-select-trigger').waitFor();
  assert.equal(await page.locator('.spatial-file-trigger').count(), 0, 'the workbench already has a file tree');
  assert.equal((await state()).runs.length,0);
  await snapshot('project');
  await memory('studio start');
  await button('更多开发操作').click();
  await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitem', { name: '启动配置', exact: true }).click();
  await button('新建配置').click();
  const modal = page.locator('dialog[open] .ds-dialog');
  await modal.getByLabel('名称',{exact:true}).fill('运行示例');
  await modal.getByRole('textbox',{name:'Shell 命令'}).fill('node server.cjs');
  await snapshot('config');
  await button('保存配置').click();
  await button('运行').click();
  await button('确认运行').click();
  await page.locator('.ds-output pre').filter({hasText:'REFUND 80'}).waitFor();
  console.log('Created a config and ran it from the project.');
  await view({level:'board',threadId:'studio-demo',tab:'chat'});
  await studioTab.click();
  await page.locator('.t2-thread-tabs [aria-label="开发"][aria-selected="true"]').waitFor();
  await more.click();
  await threadMenu.waitFor();
  assert.equal(await threadMenu.getByRole('menuitem', { name: '打开开发' }).count(), 0);
  assert.equal(await threadMenu.getByRole('menuitem', { name: '项目文件' }).count(), 0);
  await more.click();
  await page.locator('.collab-leader[data-thread-id]').click();
  await page.getByRole('button', { name: /^查看本轮补丁 example\.cjs/ }).click();
  await button('在开发中打开 example.cjs').click();
  await page.locator('.dev-source .active-line-number').filter({hasText:/^1$/}).waitFor();
  await page.locator('.dev-source .view-line').filter({hasText:'repeated lines'}).first().waitFor();
  assert.equal((await state()).points.length, 0, 'ambiguous context only opens the file');
  await view({level:'board',threadId:'studio-demo',tab:'chat'});
  await page.getByRole('button', { name: /^查看本轮补丁 server\.cjs/ }).click();
  await snapshot('turn');
  await button('在开发中打开 server.cjs').click();
  await page.locator('.dev-source .active-line-number').filter({hasText:/^3$/}).waitFor();
  assert.equal(await page.locator('.ds-inspector').count(), 0);
  assert.equal((await state()).points.length, 0);
  await snapshot('round');
  await memory('turn change');
  await button('更多文件操作').click();
  await page.getByRole('menuitem', {name:'在此调试',exact:true}).click();
  await button('确认调试').click();
  await page.locator('.ds-controls[data-paused=true]').waitFor();
  await page.locator('.ds-var').filter({hasText:'available'}).waitFor();
  await page.locator('.dev-source .monaco-editor').waitFor();
  assert.equal((await state()).runs[0].stack[0].line,3);
  await snapshot('debug');
  await memory('paused');
  console.log('Paused on line 3 with locals in thread.');
  // Switching the launch target cannot repurpose F5 to resume a different service.
  await page.locator('.ds-toolbar .pi-select-trigger').click();
  await page.getByRole('option').filter({hasText:'npm run test'}).first().click();
  await button('调试').waitFor();
  assert.equal(await button('停止').isDisabled(),true);
  assert.equal((await state()).runs.find(run => run.debug).state,'paused');
  await page.locator('.ds-toolbar .pi-select-trigger').click();
  await page.getByRole('option').filter({hasText:'server.cjs'}).first().click();
  await button('继续调试').waitFor();
  await page.keyboard.press('F10');
  await page.waitForFunction(async cwd => (await window.piApi.devStudio({cwd,action:'state'})).runs[0]?.stack?.[0]?.line === 6,cwd);
  await page.locator('.ds-frame[aria-pressed=true]').filter({hasText:'approveRefund6'}).waitFor();
  await page.locator('.ds-draft').click();
  const included = modal.locator('label').filter({hasText:'requested'});
  const removed = modal.locator('label').filter({hasText:'refunded'});
  await included.click();
  await removed.click();
  await removed.click();
  const draft = await modal.locator('pre').innerText();
  assert.match(draft,/requested = 80/);
  assert.doesNotMatch(draft,/refunded/);
  assert.match(draft,/server.cjs:6/);
  await snapshot('draft');
  await button('放入草稿').click();
  await page.locator('.t2-thread-body[data-view=chat]').waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea,[contenteditable=true]')].some(el =>
    (el.value ?? el.textContent).includes('requested = 80') && !(el.value ?? el.textContent).includes('refunded =')));
  await button('返回暂停位置').click();
  await page.locator('.ds-controls[data-paused=true]').waitFor();
  assert.equal((await state()).runs[0].stack[0].line,6);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setSize(win.getMinimumSize()[0], 710);
  });
  await page.waitForFunction(() => {
    const source = document.querySelector('.dev-source');
    const inspector = document.querySelector('.ds-inspector');
    const editor = source?.querySelector('.monaco-editor');
    return innerWidth < 1050 && source && inspector && editor &&
      source.getBoundingClientRect().right <= inspector.getBoundingClientRect().left + 1 &&
      Math.abs(editor.clientWidth - source.clientWidth) <= 1;
  });
  assert.ok(await page.locator('.ds-toolbar [aria-label="继续调试"]').getAttribute('data-primary') === 'true');
  await snapshot('compact');
  await button('继续调试').click();
  await page.locator('.ds-output pre').filter({hasText:'REFUND 80'}).waitFor();
  await page.waitForFunction(async cwd => (await window.piApi.devStudio({cwd,action:'state'})).runs[0]?.state === 'done',cwd);
  assert.equal((await state()).runs[0].exitCode,0);
  await page.locator('.ds-toolbar .pi-select-trigger').click();
  await page.getByRole('option').filter({hasText:'运行示例'}).first().click();
  await page.locator('.dev-source .monaco-editor .view-lines').click({position:{x:45,y:12}});
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('// editor draft');
  await page.locator('.dev-tab i').waitFor();
  await button('运行').click();
  await button('按磁盘版本运行').click();
  await page.waitForFunction(async cwd => {
    const rows = (await window.piApi.devStudio({cwd,action:'state'})).runs;
    return rows.length === 3 && rows[0].state === 'done';
  },cwd);
  assert.doesNotMatch(await readFile(path.join(cwd,'server.cjs'),'utf8'), /editor draft/);
  await button('运行').click();
  await button('保存并运行').click();
  await page.waitForFunction(async cwd => {
    const rows = (await window.piApi.devStudio({cwd,action:'state'})).runs;
    return rows.length === 4 && rows[0].state === 'done';
  },cwd);
  assert.match(await readFile(path.join(cwd,'server.cjs'),'utf8'), /editor draft/);
  assert.deepEqual(errors,[]);
  console.log('F10, selective draft, back to pause and resume passed.');
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1150),errors);
    await page.screenshot({scale:'css', path:path.join(out,'failed.png')});
  }
  throw error;
} finally {
  if (app) {
    await page.evaluate(async cwd => {
      const api = window.piApi;
      const state = await api.devStudio({cwd,action:'state'});
      for (const run of state.runs) if (['starting','running','paused'].includes(run.state)) await api.devStudio({cwd,action:'stop',id:run.id});
    },cwd).catch(()=>{});
    await app.close();
  }
  await rm(sandbox,{recursive:true,force:true});
}
