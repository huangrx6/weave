require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { normalizeConfig, discoverConfigs, resolveLaunch } = require('../../electron/main/domains/dev-studio/configs.cjs');
const { createRuntime } = require('../../electron/main/domains/dev-studio/runtime.cjs');

const web = {id:'localhost',name:'本机页面',kind:'browser',entry:'http://localhost:5173',args:[],dir:'.'};
const desktop = {id:'desktop',name:'桌面程序',kind:'electron',entry:'.',args:[],dir:'.'};

function fixture(t) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'weave-pages-')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  return cwd;
}

test('launch validation accepts only literal local development origins without credentials', () => {
  assert.equal(normalizeConfig(web).entry,'http://localhost:5173/');
  for (const entry of ['https://127.0.0.1:4433/path','http://[::1]:4200/path','http://localhost/']) {
    assert.equal(normalizeConfig({...web,entry}).entry,entry);
  }
  for (const entry of ['app:example','file:///src/app.html','http://host.local','http://localhost.example/',
    'http://127.1/', 'http://localhost:0', 'http://localhost:65536','http://0.0.0.0/', 'http://[::]/',
    'http://user:password@localhost:5180','http://localhost/path?a=1','http://localhost/#secret',
    'http://localhost:5630@host.local/', 'http://localhost\\other/','http://localhost:5000/\nhello']) {
    assert.throws(()=>normalizeConfig({...web,entry}),/本机 HTTP/);
  }
  for (const fields of [{port:4040},{runtime:'node'},{args:['hello']},{dir:'../'}]) {
    assert.throws(()=>normalizeConfig({...web,...fields}));
  }
});

test('Electron discovery is read-only, directory-scoped and excludes missing main entries', async t => {
  const root = fixture(t);
  const app = path.join(root,'ui');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({main:'main.cjs',devDependencies:{electron:'*'}}));
  const find = async () => (await discoverConfigs(root)).find(c => c.kind==='electron');
  assert.equal(await find(),undefined);
  fs.writeFileSync(path.join(app,'main.cjs'),"throw new Error('must never run on discovery')");
  const found = await find();
  assert.equal(found.dir,'ui');
  assert.equal(found.entry,'ui');
  assert.equal(found.source,'package.json');
  assert.deepEqual(resolveLaunch(root,found),{cwd:app,file:app});
  assert.equal(resolveLaunch(root,desktop).file,root);
  assert.throws(()=>normalizeConfig({...desktop,entry:'../app'}));
  for (const arg of ['--user-data-dir=/tmp','--remote-debugging-port=9000','--inspect-brk=9010','--no-sandbox','-r=foo']) {
    assert.throws(()=>normalizeConfig({...desktop,args:[arg]}),/保留参数/);
  }
});

test('browser and Electron targets require explicit debugging and cannot join service groups',async t=>{
  const cwd=fixture(t);
  const runtime=createRuntime({cwd,database:{getSetting:()=>({}),setSetting(){}},assertOpen(){},changed(){}});
  t.after(()=>runtime.dispose());
  for (const config of [web,desktop]) {
    await runtime.request({action:'save',config});
    await assert.rejects(runtime.request({action:'start',config}),/仅支持调试/);
    await assert.rejects(runtime.request({action:'save',config:{...config,kind:'group',id:'group',members:[config.id]}}),/组合/);
    assert.equal(runtime.live().length,0);
  }
});
