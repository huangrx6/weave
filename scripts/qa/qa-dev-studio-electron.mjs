// The child is a separate, disposable Electron application. Each stop must
// target this child, never the desktop hosting the inspector.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import electronPath from 'electron';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-web');
const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(),'weave-dual-')));
const cwd = path.join(sandbox,'invoice-desktop');
const profile = path.join(sandbox,'profile');
const write = (file,text) => writeFile(path.join(cwd,file),text);
const errors = [];
let app, page;
try {
  await mkdir(out,{recursive:true});
  await mkdir(cwd);
  await mkdir(profile);
  execFileSync('git',['init','-q','-b','main'],{cwd});
  await write('package.json',JSON.stringify({name:'invoice-desktop',main:'desktop.cjs',devDependencies:{electron:'*'}}));
  await write('desktop.cjs',[
    "const { app, BrowserWindow } = require('electron');",
    'let window;',
    'async function start() {',
    '  const width = Number(process.env.INVOICE_WIDTH);',
    '  window = new BrowserWindow({ width, height: 470, show: false });',
    "  await window.loadFile('invoice.html');",
    "  console.log('WINDOW_READY');",
    '}',
    'app.whenReady().then(start);',
    '',
  ].join('\n'));
  await write('invoice.html','<meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><output></output><script src="invoice.js"></script>');
  await write('invoice.js',[
    'function discount(price, amount) {',
    '  const after = price - amount;',
    '  if (after < 0) return 0;',
    '  return after;',
    '}',
    'document.querySelector("output").textContent = discount(80, 10);',
    '',
  ].join('\n'));
  ({app,page} = await launchProjectDesktop(cwd,profile,1420,900));
  page.on('pageerror',event=>errors.push(event.message));
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(cwd => localStorage.setItem('pi-studio:spatial-nav:v2',JSON.stringify({level:'project',cwd,tab:'code'})),cwd);
  await page.reload();
  const button = name=>page.getByRole('button',{name,exact:true});
  const getState=()=>page.evaluate(cwd=>window.piApi.devStudio({cwd,action:'state'}),cwd);
  const capture = name=>page.screenshot({path:path.join(out,name+'.png'),scale:'css',animations:'disabled'});
  const targets = page.locator('.ds-debug-window .pi-select-trigger');
  await page.locator('.ds-toolbar .pi-select-trigger').filter({hasText:'Electron'}).waitFor();
  const snapshot = await getState();
  assert.equal(snapshot.runs.length,0);
  for (const [path,line] of [['desktop.cjs',5],['invoice.js',3]]) {
    await page.locator('.dev-tree [role=treeitem][title="'+path+'"]').click();
    await page.locator('.dev-tab[data-active=true]').filter({hasText:path}).waitFor();
    await page.locator('.dev-source .line-numbers').filter({hasText:new RegExp('^'+line+'$')}).first().click();
    await page.locator('.studio-source-pending').first().waitFor();
  }
  await button('更多开发操作').click();
  await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitem', { name: '启动配置', exact: true }).click();
  const dialog = page.locator('dialog[open] .ds-dialog');
  await dialog.getByRole('textbox',{name:/Electron 可执行文件/}).fill(electronPath);
  await dialog.getByRole('button', { name: '参数与环境' }).click();
  await dialog.getByRole('textbox', { name: '环境变量 · 每行一个' }).fill('INVOICE_WIDTH=700');
  await button('仅调试这次').click();
  await button('确认调试').click();
  await page.locator('.ds-var').filter({hasText:'width'}).waitFor({timeout:18000});
  const main=(await getState()).runs[0];
  assert.equal(main.targetId,'main');
  assert.equal(main.stack[0].path,'desktop.cjs');
  assert.equal(main.stack[0].line,5);
  assert.ok(main.variables.some(v=>v.name==='width' && v.value==='700'));
  await capture('electron-main');
  console.log('Main process paused on desktop.cjs:5');
  await button('继续调试').click();
  await page.locator('.ds-var').filter({hasText:'after'}).waitFor({timeout:18000});
  const child=(await getState()).runs[0];
  assert.notEqual(child.targetId,main.targetId);
  assert.equal(child.stack[0].path,'invoice.js');
  assert.equal(child.stack[0].line,3);
  assert.ok(child.variables.some(v=>v.name==='after' && v.value==='70'));
  await page.locator('.ds-point').filter({hasText:'desktop.cjs:5'}).filter({hasText:'主进程'}).waitFor();
  await page.locator('.ds-point').filter({hasText:'invoice.js:3'}).filter({hasText:'已绑定'}).waitFor();
  await capture('electron-window');
  await targets.click();
  await page.getByRole('option').filter({hasText:'主进程'}).first().click();
  await page.locator('.ds-waiting').waitFor();
  assert.equal((await getState()).runs[0].targetId,'main');
  assert.equal(await page.locator('.ds-var').count(),0);
  await page.locator('.ds-waiting').click();
  await page.locator('.ds-var').filter({hasText:'after'}).waitFor();
  assert.equal((await getState()).runs[0].targetId,child.targetId);
  await button('单步跳过').click();
  await page.locator('.ds-frame').filter({hasText:'discount4'}).waitFor();
  await button('继续调试').click();
  await page.locator('.ds-output pre').filter({hasText:'WINDOW_READY'}).waitFor();
  await button('停止').click();
  for (let attempt=0;attempt<50 && (await getState()).runs[0].state!=='stopped';attempt++) await delay(100);
  assert.equal((await getState()).runs[0].state,'stopped');
  assert.deepEqual(errors,[]);
  console.log('PASS renderer breakpoint, selecting both targets, isolated variables, step, resume and stop.');
} catch(error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1000),errors);
    await page.screenshot({path:path.join(out,'electron-failed.png'),scale:'css'}).catch(()=>{});
  }
  throw error;
} finally {
  if (app) {
    await page.evaluate(async cwd=>{
      const state=await window.piApi.devStudio({cwd,action:'state'});
      for (const r of state.runs) if (['starting','running','paused'].includes(r.state)) {
        await window.piApi.devStudio({cwd,action:'stop',id:r.id});
      }
    },cwd).catch(()=>{});
    await app.close();
  }
  await rm(sandbox,{recursive:true,force:true});
}
