const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');
const { redact } = require('./output.cjs');
const { validateArgs, compareInputs } = require('./trial.cjs');

const lifetime = 15 * 60 * 1000;

function readSource(root, file) {
  const full = workspaceFile(root,file);
  assertNotProtected(full,{projectRoot:root});
  const stat = fs.statSync(full);
  if (!stat.isFile() || stat.size > 256*1024) throw Error('断点试算要求 256 KB 以内的项目源码');
  const text = fs.readFileSync(full,'utf8');
  if (text.includes('\0') || text.includes('\uFFFD')) throw Error('无法准确读取暂停位置的源码');
  return text;
}

function createPauseTrials({root,findRun,assertRoot}) {
  // Owned by one window/worktree. The page can supply B but cannot substitute
  // the baseline, source, JDI descriptor, locals or dependency context.
  const cases = new Map();
  function drop(id) {
    const item = cases.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    item.abort.abort();
    cases.delete(id);
  }
  function selected(request) {
    const run = findRun(request.id);
    const {state,stack,pauseId,targetId,frameIndex,capture} = run.data;
    const frame = stack?.[frameIndex || 0];
    if (!run.active || state !== 'paused' || !capture || !pauseId || request.pauseId !== pauseId ||
        request.frame !== (frameIndex || 0) || request.targetId !== targetId || !frame?.path || request.path !== frame.path) {
      throw Error('暂停点或调用栈已变化，请重新选择');
    }
    return {run,capture,frame,pauseId};
  }
  async function handle(request) {
    assertRoot();
    if (request.action === 'drop') { drop(request.snapshotId); return {}; }
    if (request.action === 'entry' || request.action === 'capture') {
      const {run,capture,frame,pauseId} = selected(request);
      if (request.action === 'entry') {
        if (!['java','java-attach','spring-boot'].includes(run.data.kind)) throw Error('该运行时不支持入口录制');
        await run.control('capture-entry',request.frame,request.targetId);
        return {armed:true};
      }
      const fromEntry = request.fromEntry === true;
      const params = fromEntry ? capture.entry : capture.params;
      if (!params) throw Error('此次调用没有记录入口值');
      const missing = params.find(p => p.missing);
      if (missing) throw Error(missing.name + ' 无法完整读取，不能作为原始参数');
      const source = readSource(root,frame.path);
      const pause = {...capture,params,line:frame.line,fromEntry,locals:fromEntry ? [] : capture.locals};
      delete pause.entry;
      const id = randomUUID();
      const snapshot = {id,runId:request.id,path:frame.path,pauseId,frame:request.frame,method:pause.method,
        owner:pause.owner,descriptor:pause.descriptor,line:frame.line,params,fromEntry,source};
      const args = params.map(p => p.value);
      validateArgs(args);
      if (cases.size >= 3) drop(cases.keys().next().value);
      const item = {pause,snapshot,args,classpath:run.getJavaClasspath?.() || [],needs:new Map(),abort:new AbortController(),timer:setTimeout(()=>drop(id),lifetime).unref()};
      cases.set(id,item);
      return {snapshot};
    }
    const item = cases.get(request.snapshotId);
    if (!item) throw Error('断点副本已失效，请重新采集');
    const {pause,snapshot,args,abort} = item;
    if (request.action === 'replay') {
      const plan = item.plan;
      item.plan = undefined;
      if (!plan || plan.token !== request.token || plan.expires < Date.now()) throw Error('请重新核对回放配置');
      if (item.replaying) throw Error('隔离回放尚未结束');
      if (readSource(root,snapshot.path) !== snapshot.source) throw Error('源码已变化，请重新编译并采集');
      item.replaying = true;
      try {
        const value = await require('./trial-replay.cjs').executeReplay(plan,abort.signal);
        if (plan.preview.auto) {
          for (const {need} of [value.replay.base,value.replay.current]) {
            if (need && item.needs.size < 32) item.needs.set(need.key, need);
          }
          value.replay.auto = true;
        }
        return value;
      }
      finally { item.replaying = false; }
    }
    validateArgs(request.args);
    if (request.args.length !== args.length) throw Error('参数数量与暂停点不匹配');
    if (request.action === 'plan') {
      if (!snapshot.path.endsWith('.java')) throw Error('当前仅支持 Java 测试入口');
      if (readSource(root,snapshot.path) !== snapshot.source) throw Error('源码已变化，请重新编译并采集');
      if (request.stubs !== undefined && (!Array.isArray(request.stubs) || request.stubs.length > 16))
        throw Error('最多配置 16 个本次回放的依赖响应');
      item.plan = undefined;
      const plan = await require('./trial-replay.cjs').prepareReplay(root,snapshot,[args,request.args],{
        classpath:item.classpath,needs:item.needs,stubs:request.stubs,signal:abort.signal,
      });
      if (abort.signal.aborted) throw Error('断点副本已关闭');
      item.plan = plan;
      return {plan:plan.preview};
    }
    if (request.action !== 'compare') throw Error('未知的断点试算操作');
    const result = await compareInputs(snapshot,pause,args,request.args);
    if (abort.signal.aborted) throw Error('断点副本已关闭');
    return result;
  }
  return {
    async request(input) {
      try { return await handle(input); }
      catch (e) { return {error: e.code ? '请检查项目源码和试算环境' : redact(e.message).slice(0,400)}; }
    },
    close() { for (const id of cases.keys()) drop(id); },
  };
}
module.exports = {createPauseTrials};
