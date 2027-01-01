// Isolated project and profile. The local server runs through the same toolbar
// as a user project. It serves JS transpiled from TypeScript, never user code.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import ts from 'typescript';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-web');
const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(),'weave-dev-web-')));
const cwd = path.join(sandbox, 'checkout');
const profile = path.join(sandbox,'profile');
const write = (file,text) => writeFile(path.join(cwd,file),text);
const source = [
  'type Order = { paid: number; refunded: number };',
  '',
  'function refund(order: Order, amount: number) {',
  '  const available = order.paid - order.refunded;',
  '  if (amount > available) return "超出余额";',
  '  return "退款成功";',
  '}',
  '',
  'const message = refund({ paid: 120, refunded: 40 }, 80);',
  'console.log("RESULT", message);',
  'document.querySelector("output")!.textContent = message;',
  '',
].join('\n');
let app, page;
const errors = [];
try {
  await mkdir(out,{recursive:true});
  await mkdir(path.join(cwd,'src'),{recursive:true});
  await mkdir(profile);
  execFileSync('git',['init','-q','-b','main'],{cwd});
  await write('src/checkout.ts',source);
  const compiled = ts.transpileModule(source,{
    fileName:'checkout.ts',compilerOptions:{target:ts.ScriptTarget.ES2022, inlineSourceMap:true,inlineSources:true},
  }).outputText;
  await write('src/checkout.js',compiled);
  await write('server.cjs',[
    "const server = require('node:http').createServer((req,res)=>{",
    "  if (req.url === '/src/checkout.js') {",
    "    res.setHeader('Content-Type','text/javascript');",
    "    res.end(require('node:fs').readFileSync('./src/checkout.js'));",
    "  } else {",
    "    res.setHeader('Content-Type','text/html;charset=utf-8');",
    "    res.setHeader('Content-Security-Policy',\"default-src 'self'\");",
    "    res.end('<title>退款</title><output></output><script src=/src/checkout.js></script>');",
    "  }",
    "});",
    "server.listen(0,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:' + server.address().port + '/checkout/'));",
  ].join('\n'));
  ({app,page}=await launchProjectDesktop(cwd,profile,1440,900));
  page.on('pageerror',e=>errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(cwd => localStorage.setItem('pi-studio:spatial-nav:v2',JSON.stringify({level:'project',cwd,tab:'code'})),cwd);
  await page.reload();
  const button = name => page.getByRole('button',{name,exact:true});
  const capture = name => page.screenshot({path:path.join(out,name+'.png'),scale:'css',animations:'disabled'});
  const tree = file => page.locator('.dev-tree [role=treeitem][title="'+file+'"]');
  const getState = () => page.evaluate(cwd=>window.piApi.devStudio({cwd,action:'state'}),cwd);
  await tree('src').click();
  await tree('src/checkout.ts').click();
  await page.locator('.dev-source .line-numbers').filter({hasText:/^5$/}).first().click();
  await page.locator('.studio-source-pending').first().waitFor();
  await button('运行').click();
  await button('确认运行').click();
  await button('调试网页').click();
  const dialog = page.locator('dialog[open] .ds-dialog');
  const address = await dialog.getByRole('textbox',{name:'本机页面地址'}).inputValue();
  assert.match(address,/^http:\/\/127\.0\.0\.1:\d+\/checkout\/$/);
  assert.equal((await getState()).runs.length,1);
  await button('仅调试这次').click();
  await button('确认调试').click();
  const paused = page.locator('.ds-controls[data-paused=true]');
  await paused.waitFor();
  await page.locator('.ds-var').filter({hasText:'available'}).waitFor();
  const first = (await getState()).runs[0];
  assert.equal(first.kind,'browser');
  assert.equal(first.stack[0].path,'src/checkout.ts');
  assert.equal(first.stack[0].line,5);
  assert.ok(first.variables.some(item => item.name === 'available' && item.value === '80'));
  assert.ok(first.verified.some(p => p.line === 5 && p.path === 'src/checkout.ts'));
  assert.equal(await button('运行').count(),0);
  const pagePid = () => app.evaluate(({BrowserWindow},address) =>
    BrowserWindow.getAllWindows().find(win=>win.webContents.getURL()===address)?.webContents.getOSProcessId(),address);
  assert.ok(first.pid > 0);
  assert.equal(first.pid,await pagePid());
  if (process.platform !== 'win32') {
    await button('更多开发操作').click();
    await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitemcheckbox', { name: '服务与资源', exact: true }).click();
    const service = page.locator('.ds-service').filter({hasText:'网页 PID ' + first.pid});
    await service.getByText(/[1-9]\d* MiB/).waitFor();
    const sample = (await getState()).runs[0].memoryMB;
    assert.ok(sample > 0);
    console.log('Paused browser renderer RSS (MiB)',sample);
    await capture('browser-services');
    await service.locator('.ds-frame').click();
    await paused.waitFor();
  }
  await capture('browser-paused');
  console.log('TypeScript first load mapped to checkout.ts:5, available=80');
  await button('单步跳过').click();
  await page.locator('.ds-frame[aria-pressed=true]').filter({hasText:'refund6'}).waitFor();
  await button('继续调试').click();
  await page.locator('.ds-output pre').filter({hasText:'退款成功'}).waitFor();
  await paused.waitFor({state:'hidden'});
  const preferences = await app.evaluate(({BrowserWindow},address)=>{
    const child=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL()===address);
    const opts=child.webContents.getLastWebPreferences();
    return [opts.nodeIntegration,opts.contextIsolation,opts.sandbox,!!opts.preload,child.webContents.session.isPersistent()];
  },address);
  assert.deepEqual(preferences,[false,true,true,false,false]);
  await button('重新加载').click();
  await paused.waitFor();
  assert.equal((await getState()).runs[0].stack[0].line,5);
  await button('继续调试').click();
  await paused.waitFor({state:'hidden'});
  await write('src/checkout.ts',source.replace('amount >','amount >='));
  await button('清空输出').click();
  await page.locator('.ds-output pre').filter({hasText:'等待输出'}).waitFor();
  await button('重新加载').click();
  await page.locator('.ds-output pre').filter({hasText:'退款成功'}).waitFor();
  assert.equal((await getState()).runs[0].state,'running');
  assert.equal((await getState()).runs[0].verified.length,0);
  const lastPid = await pagePid();
  assert.ok(lastPid > 0);
  assert.equal((await getState()).runs[0].pid,lastPid);
  await button('停止').click();
  for (let attempt=0;attempt<50 && (await getState()).runs[0].state!=='stopped';attempt++) await delay(100);
  assert.equal((await getState()).runs[0].state,'stopped');
  const alive = () => app.evaluate(({app},pid)=>app.getAppMetrics().some(metric=>metric.pid===pid),lastPid);
  for (let attempt=0;attempt<50 && await alive();attempt++) await delay(100);
  assert.equal(await alive(),false,'the isolated renderer should be released');
  assert.equal((await getState()).runs[0].memoryMB,undefined);
  assert.equal((await getState()).runs[1].state,'running');
  assert.equal(await app.evaluate(({BrowserWindow},address)=>BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL()===address).length,address),0);
  await button('停止').click();
  for (let attempt=0;attempt<50 && (await getState()).runs[1].state!=='stopped';attempt++) await delay(100);
  assert.equal((await getState()).runs[1].state,'stopped');
  assert.deepEqual(errors,[]);
  console.log('PASS browser isolation, step, reload, stale sources, independent stop.');
} catch(error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-900),errors);
    await page.screenshot({path:path.join(out,'web-failed.png'),scale:'css'}).catch(()=>{});
  }
  throw error;
} finally {
  if (app) {
    await page.evaluate(async cwd => {
      const state=await window.piApi.devStudio({cwd,action:'state'});
      for (const r of state.runs) if (['starting','running','paused'].includes(r.state)) {
        await window.piApi.devStudio({cwd,action:'stop',id:r.id});
      }
    },cwd).catch(()=>{});
    await app.close();
  }
  await rm(sandbox,{recursive:true,force:true});
}
