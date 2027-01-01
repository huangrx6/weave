// Opt-in desktop acceptance. This makes one real, potentially billable Weave
// conversation. The default is an empty calendar project. --architecture sends
// selected current Weave source to DeepSeek through read-only workspace tools.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { _electron } from 'playwright-core';

assert.ok(process.argv.includes('--live') && process.env.DEEPSEEK_API_KEY, 'Requires --live and configured DeepSeek access');
const architecture = process.argv.includes('--architecture');
assert.ok(!architecture || !process.argv.some(x => ['--request-updates','--reschedule'].includes(x)));
const sources = [
  'package.json',
  'electron/main/index.cjs',
  'electron/main/services/window/index.cjs',
  'electron/main/ipc/index.cjs',
  'electron/main/core/studio-db.cjs',
  'electron/main/core/db/conversations-repo.cjs',
  'electron/main/core/settings/harness-prompts.cjs',
  'electron/main/domains/usage/runtime.cjs',
  'electron/main/domains/usage/request-events.cjs',
  'electron/main/domains/usage/ipc.cjs',
  'electron/main/domains/coding/request-trace/extension.cjs',
  'electron/main/domains/harness/extension.cjs',
  'electron/main/domains/team/ipc.cjs',
  'electron/main/domains/team/index.cjs',
  'electron/main/domains/team/team-thread-orchestrator.cjs',
  'electron/main/domains/team/team-thread-store.cjs',
  'electron/main/domains/team/team-stream-updates.cjs',
  'electron/main/domains/team/team-turn-context.cjs',
  'electron/main/domains/team/engines/index.cjs',
  'electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs',
  'electron/main/runtime/builtin-registry.cjs',
  'electron/main/runtime/durable-runtime.cjs',
  'electron/main/runtime/durable-storage.cjs',
  'electron/main/runtime/conversations.cjs',
  'electron/main/runtime/conversation-stream-lifecycle.cjs',
  'electron/preload/index.cjs',
  'web/src/main.tsx',
  'web/src/App.tsx',
  'web/src/shell/layout/ShellLayout.tsx',
  'web/src/shell/spatial/ProjectGalleryView.tsx',
  'web/src/features/team/TeamThreadCanvas.tsx',
  'web/src/features/team/TeamTraceBlocks.tsx',
  'web/src/features/team/TeamTurnRequestsDialog.tsx',
  'web/src/features/team/room-trace-text.ts',
];
async function stageSources() {
  const base = await realpath(root);
  for (const relative of sources) {
    const source = path.join(base, relative);
    assert.equal(await realpath(source), source, 'No links in source selection');
    const bytes = await readFile(source);
    assert.doesNotMatch(bytes.toString(), /\/Users\/|\/home\/[\w-]+\/|sk-[\w-]{20,}|Bearer [\w.-]{18,}|-----BEGIN.*PRIVATE KEY|:\/\/[^/ <>]+:[^/ <>]+@|(?:api[-_]?key|token|password|secret)\s*[:=]\s*["'][\w-]{16,}/i,
      'Review source selection before sending');
    const target = path.join(cwd,relative);
    await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,bytes,{flag:'wx',mode:0o400});
  }
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const base = path.join(root, '.qa');
await mkdir(base, {recursive:true});
const out = await mkdtemp(path.join(base, 'weave-progress-'));
// Keep the working directory in the model context free of real project identifiers.
const sandbox = await mkdtemp('/private/tmp/weave-live-');
const profile = path.join(sandbox, 'profile');
const cwd = path.join(sandbox, architecture ? 'Weave' : 'Calendar');
const frames = path.join(out, 'frames');
const model = 'deepseek/deepseek-flash';
const reschedule = process.argv.includes('--reschedule');
const title = architecture ? '分析 Weave 桌面端架构' : reschedule ? '核对例会改期和复盘日期' : '核对月末例会日期';
const question = architecture
  ? '帮我分析一下当前 Weave 的桌面端架构。以我在项目里发一条消息为例，沿源码查清楚消息怎么从界面进入内置引擎、工具执行和中途回复怎么回到界面、每次模型请求的用量在哪里记录。哪些状态由谁维护？指出一个最值得留意的架构风险，给出关键文件和函数。请简明回答。这里是当前工作树的部分源码，只读分析，未提供的部分请标明不确定。'
  : reschedule
  ? '我们准备在 2028 年 2 月最后一个星期二开例会。如果正好撞上闰日，就要改到下个月的第一个星期二。复盘安排在实际开会月份的下一个月的第一个星期五。帮我查查要不要改期，例会和复盘分别是哪天，相隔几天？请用本机 cal 月份 2028 单独查询每个月，先核对 2 月，确定要改期才查新日期，最后按实际开会月份查复盘。不要执行其他命令或读写文件。'
  : '我们每月最后一个星期二开例会。请先查 2028 年 2 月的日历，确认闰日是否会影响安排，再核对 3 月和 4 月，算出这三次会议各隔多少天。请用本机 cal 命令逐月核实，分别单独执行 cal 2 2028、cal 3 2028、cal 4 2028，不使用其他命令，不读写任何文件。最后简短回答。';
const prompt = process.argv.includes('--request-updates')
  ? question + '每查完一个月，先给我发一句简短的公开回复，说说查到了什么，再继续查下一个月。'
  : question;
const env = { ...process.env, PI_WORKSPACE: cwd, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile,'studio.sqlite') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;
delete env.OPENCODE_API_KEY;
let app, page, active;
let phase = 'setup';
const call = (name, ...args) => page.evaluate(([name, args]) => window.piApi[name](...args), [name, args]);
// This isolated profile has one thread, no title generation and no other provider.
// Keep the separate ledger entries even if any request has incomplete usage.
async function requestUsage(expected, start) {
  let ledger;
  for (let i=0;i<20;i++) {
    ledger = await call('usageRequestEvents',{modelKey:model,limit:200});
    if (ledger.items.length >= expected && ledger.items.length) break;
    await wait(350);
  }
  const rows = ledger.items.sort((a,b)=>a.startedAt-b.startedAt || a.finishedAt-b.finishedAt).map((item,i)=>{
    const {inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, cacheHitRatio, usageIncomplete,
      status, stopReason, durationMs, ttftMs, hasTrace} = item;
    const promptTokens = inputTokens+cacheReadTokens+cacheWriteTokens;
    return {number:i+1, startMs:item.startedAt-start, endMs:item.finishedAt-start,
      status,stopReason,hasTrace,usageIncomplete,promptTokens,inputTokens,cacheReadTokens,cacheWriteTokens,
      outputTokens,cacheHitRatio,durationMs,ttftMs};
  });
  return {total:ledger.totalCount,enabled:ledger.collectionEnabled,rows};
}
console.log('QA directory', path.basename(out));
try {
  await mkdir(cwd);
  if (architecture) await stageSources();
  await mkdir(frames);
  app = await _electron.launch({args:[root,'--disable-background-networking'], cwd, env});
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1250,900));
  await page.locator('.spatial-shell').waitFor();
  phase = 'model setup';
  await call('saveConversationTitleSettings', {enabled:false});
  await call('addProvider', {cwd, providerId:'deepseek', name:'DeepSeek', api:'openai-completions', baseUrl:'https://api.deepseek.com'});
  // Install access only in this isolated main process, via Weave's safeStorage store.
  // Do not pass credentials to the renderer, to model tools, or to the report.
  await app.evaluate(async ({app},cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const runtime = await require('./electron/main/domains/models/index.cjs').getStudioModelsRuntime();
    const key = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    if (!key) throw Error('Missing DeepSeek access');
    await runtime.credentials.modify('deepseek', () => ({type:'api_key',key}));
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({cwd,name:'Weave'});
  },cwd);
  await call('addCustomModel',{cwd,providerId:'deepseek',modelId:'deepseek-flash',name:'DeepSeek V4.1 Flash',
    reasoning:true,thinkingLevels:['low','high','max'],contextWindow:1048576,maxTokens:393216});
  await call('setEnabledModels', {cwd,models:[model]});
  await call('setDefaultModel',model,cwd);
  const readers = ['read','ls','find','grep'];
  if (architecture) {
    const id = 'qa-architecture';
    await call('saveToolProfile',{cwd,mode:'create',profile:{id,name:'架构只读',enabled:readers,
      sources:{},extensionMode:'none',mcpMode:'none'}});
    await call('selectToolProfile',{cwd,id,scope:'workspace'});
  }
  const policy = architecture ? {
    preset:'ask',default:'deny',tools:{tool_search:'allow',bash:'deny',write:'deny',edit:'deny'},
    rules:readers.map(tool=>({decision:'allow',match:{tool,pathWithin:'workspace'}})),
  } : {
    preset:'ask',default:'deny',tools:{tool_search:'allow'},
    rules:[2,3,4].map(month=>({decision:'allow',match:{tool:'bash',commandExact:'cal '+month+' 2028'}})),
  };
  await call('permissionPolicySet', {scope:'workspace',cwd,policy});
  if (architecture) {
    for (const [name,target,allowed] of [['read','package.json',true],['ls','.',true],['read','../outside',false],
      ['bash','.',false],['write','package.json',false]]) {
      const result = await call('permissionEvaluate',{scope:'workspace',cwd,policy,call:{name,arguments:{path:target}}});
      assert.equal(result.decision==='allow',allowed,'Permission check for '+name+' '+target);
    }
  }
  phase = 'open project';
  const thread = await call('teamThreadCreate',cwd,{title,prompt,kind:'standalone',launchMode:'direct',
    engineId:'pi-studio',model,permissionMode:'cli_default',isolation:'workspace',autoStart:false});
  assert.equal(thread.engineId,'pi-studio');
  assert.equal(thread.model,model);
  await page.evaluate(()=>localStorage.setItem('pi-studio:spatial-nav:v2',JSON.stringify({level:'desktop'})));
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({state:'hidden'});
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button',{name:'切换空间，Weave',exact:true}).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间',{exact:true}).click();
  }
  await page.locator('.spatial-folder-open').filter({hasText:'Weave'}).first().click();
  await page.locator('.spatial-board-card').filter({hasText:title}).first().click();
  const feed = page.locator('.t2-chat-shell .t2-chat-feed');
  await feed.waitFor();
  await page.mouse.move(40,30);
  await wait(600);
  const clip = await feed.boundingBox();
  assert.ok(clip && clip.width>400);
  const capture = async name => page.screenshot({path:path.join(out,name+'.png'),clip});
  await page.evaluate(id => {
    window.progressPackets = [];
    window.piApi.onTeamStateChanged(event => {
      if (event.id !== id || !event.streamEvent) return;
      const events = event.streamEvent.payload.steps || [];
      const order = events.filter(step=>step.kind!=='thinking').map(step => step.kind==='tool' ? step.name : 'text');
      if (order.join() !== window.progressPackets.at(-1)?.order.join()) window.progressPackets.push({at:Date.now(),order});
    });
  },thread.id);
  // Compare redacted, ordered system blocks in the main process. Never export their contents.
  const audit = await app.evaluateHandle(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { onRequestTrace } = require('./electron/main/domains/coding/request-trace/index.cjs');
    const { PREAMBLE } = require('./electron/main/core/settings/harness-prompts.cjs');
    const systems = new Set();
    const tools = new Set();
    const rounds = [];
    const conversations = new Set();
    let requests = 0, complete = true, defaultPreamble = true;
    const unsubscribe = onRequestTrace(trace => {
      const blocks = trace.messages.filter(m => m.role === 'system').map(m => m.content);
      conversations.add(trace.conversationId);
      requests++;
      complete &&= !trace.truncated && blocks.length > 0;
      defaultPreamble &&= blocks.flat().some(block => block.text?.includes(PREAMBLE));
      systems.add(JSON.stringify(blocks));
      tools.add(JSON.stringify(trace.tools));
      rounds.push({at:trace.createdAt,systemVersions:systems.size,toolVersions:tools.size,
        results:trace.messages.filter(m=>m.role==='toolResult').length});
    });
    return () => {
      unsubscribe();
      return { requests, conversations: conversations.size, complete, defaultPreamble, distinctSystemTexts: systems.size,
        distinctToolLists:tools.size, rounds };
    };
  });
  phase = 'dispatch';
  const start = Date.now();
  const elapsed = () => Date.now()-start;
  async function frame() {
    const name = String(elapsed()).padStart(8,'0')+'.jpg';
    await page.screenshot({clip,type:'jpeg',quality:93,scale:'css',path:path.join(frames,name)});
  }
  await frame();
  active = thread.id;
  console.log('Dispatch',thread.engineId,thread.model);
  await call('teamThreadDispatch',thread.id,{trigger:'initial'});
  phase = 'inference';
  let previous = '', maxNotes = 0;
  const screen = [];
  while (elapsed() < (architecture ? 600000 : 240000)) {
    await frame();
    const seen = await feed.evaluate(el => ({
      notes:el.querySelectorAll('.narrative-journal-note').length,
      groups:[...el.querySelectorAll('.narrative-group-trigger')].map(el=>el.innerText.trim()),
      live:!!el.querySelector('.narrative-live-status,.room-workstream.is-live'),
      answer:!!el.querySelector('.t2-msg-markdown'),
    }));
    const key = JSON.stringify(seen);
    if (key !== previous) {
      previous = key;
      screen.push({ms:elapsed(),...seen});
      console.log(elapsed(),key);
    }
    if (seen.live && seen.notes>maxNotes && seen.groups.length) {
      maxNotes=seen.notes;
      await capture('during-'+maxNotes);
    }
    const state = await page.evaluate(async id => {
      const {thread,events} = await window.piApi.teamThreadGet(id);
      const turn = events.filter(e=>e.kind==='agent_turn').at(-1);
      const p = turn?.payload || {};
      const steps = p.steps || [];
      return {status:thread.internalSubstate,done:!!turn?.resolved && !p.streaming,
        failed:!!(thread.lastError || p.error || p.stopped),model:p.model,engine:thread.engineId,tokens:p.tokens,
        error: String(thread.lastError || '').replace(/(?:sk-|Bearer )[\w.-]+/gi,'[hidden]').slice(0,150),
        order:steps.filter(s=>s.kind!=='thinking').map(s=>s.kind==='tool'?s.name+' '+s.status:'text'),
        pending:events.some(e=>!e.resolved && ['permission_request','escalation'].includes(e.kind))};
    },thread.id);
    if (state.pending || state.failed) throw Error(JSON.stringify(state));
    if (state.done && state.status !== 'working') {
      active = null;
      phase = 'save';
      await wait(450);
      await frame();
      await capture('finished');
      const packets = await page.evaluate(()=>window.progressPackets);
      const systemPrompt = await audit.evaluate(finish => finish());
      await audit.dispose();
      for (const round of systemPrompt.rounds) round.at -= start;
      const usage = await requestUsage(systemPrompt.requests,start);
      console.log('Usage ledger',usage.rows.length,usage.total,'requests');
      console.log('System prompt audit',JSON.stringify(systemPrompt));
      const report = {prompt,...state,systemPrompt,usage,screen,packets:packets.map(({at,order})=>({ms:at-start,order}))};
      if (architecture) {
        report.sources = sources;
        report.publicSteps = await page.evaluate(async id=>{
          const {events}=await window.piApi.teamThreadGet(id);
          const turn=events.filter(e=>e.kind==='agent_turn').at(-1);
          return (turn.payload.steps || []).flatMap(step=>step.kind==='text' ? [{text:step.text}]
            : step.kind==='tool' ? [{tool:step.name,status:step.status,path:step.arguments?.path}] : []);
        },thread.id);
      }
      console.log('Complete',JSON.stringify(state));
      await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
      if (architecture) break;
      const groups = feed.locator('.narrative-group-trigger');
      for (const group of await groups.all()) {
        if ((await group.getAttribute('aria-expanded'))==='false') await group.click();
      }
      await page.mouse.move(30,15);
      await wait(300);
      await capture('details');
      break;
    }
    await wait(120);
  }
  assert.ok(!active,'Live run timed out');
} catch(error) {
  const message = String(error.message).split('\n').slice(0,3).join(' ').replaceAll(process.env.DEEPSEEK_API_KEY,'[hidden]');
  console.error(phase,message.slice(0,460));
  process.exitCode = 1;
} finally {
  if (active) await call('teamThreadStop',active).catch(()=>{});
  await app?.close();
  await rm(sandbox,{recursive:true,force:true});
}
