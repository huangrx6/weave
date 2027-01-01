const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { previewGitVersion, runGit } = require('../git/index.cjs');
const { workspaceFile, readFilePreview } = require('../workspace/index.cjs');
const { redact } = require('./output.cjs');

const limit = 256 * 1024;
const fits = text => typeof text === 'string' && text.length <= limit && !text.includes('\0') && Buffer.byteLength(text) <= limit;
let running = 0;

function validateArgs(args) {
  if (!Array.isArray(args) || args.length > 32) throw new Error('需要至多 32 个参数');
  let left = 2048;
  function check(value, depth) {
    if (depth > 12 || --left < 0) throw new Error('请简化试算参数');
    if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return;
    if (typeof value === 'string' && value.length <= 16384) return;
    if (!value || typeof value !== 'object' || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) {
      throw new Error('请输入有效的 JSON 参数');
    }
    for (const key of Object.keys(value)) {
      if (key.length > 256 || ['constructor', '__proto__', 'prototype'].includes(key)) throw new Error('不支持此参数字段');
      check(value[key], depth + 1);
    }
  }
  check(args, 0);
  if (Buffer.byteLength(JSON.stringify(args)) > 32768) throw new Error('参数不能超过 32 KB');
}

function trialPython(batch) {
  // Only the bundled helper is passed to -c. Isolated mode excludes the
  // project, site hooks and PYTHONPATH. User source stays on stdin.
  const helper = fs.readFileSync(path.join(__dirname, 'trial-python.py'), 'utf8');
  const win = process.platform === 'win32';
  const search = (process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir));
  if (!win) search.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  return new Promise((resolve, reject) => {
    const child = execFile(win ? 'python' : 'python3', ['-I', '-S', '-B', '-X', 'utf8', '-c', helper], {
      cwd: os.tmpdir(), timeout: 4500, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      env: { PATH: search.join(path.delimiter), ...(win && { SystemRoot: process.env.SystemRoot }) },
    }, (error, stdout) => {
      if (error) return reject(new Error(error.killed ? 'Python 试算超时' : '无法启动试算，请检查本机 Python 3 环境'));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error('Python 试算未返回有效结果')); }
    });
    child.stdin.on('error', () => {}); // ENOENT / early exit is reported by execFile.
    child.stdin.end(JSON.stringify(batch));
  });
}

async function gitRead(cwd, args, { bytes } = {}) {
  if (bytes > limit) throw new Error('基线过大');
  const { stdout, error } = await runGit(cwd, ['--literal-pathspecs', ...args], {
    maxBuffer: limit, encoding: bytes ? 'buffer' : 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (error) throw error;
  return stdout;
}

async function baseline({ cwd, path: file, baseline, source }) {
  if (baseline !== undefined) return { text: baseline, label: '固定版本' };
  const valid = preview => preview?.kind === 'text' && !preview.truncated && fits(preview.text) && preview.mimeType !== 'inode/symlink';
  try {
    const head = await previewGitVersion(gitRead, cwd, { tree: 'HEAD', path: file });
    if (valid(head)) return { text: head.text, label: 'Git HEAD' };
  } catch { /* No commit for this path. Try the saved file for drafts. */ }
  try {
    const disk = await readFilePreview(cwd, file);
    if (valid(disk) && source !== disk.text) return { text: disk.text, label: '磁盘版本' };
  } catch { /* The editor can still run without a baseline. */ }
}

function clean(result) {
  if (!result || result.error || !Array.isArray(result.steps) || !result.steps.length || result.steps.length > 64) return;
  const safe = value => redact(String(value ?? '').slice(0, 1024));
  return {
    value: safe(result.value), thrown: !!result.thrown, ...(result.stopped && { stopped: true }),
    steps: result.steps.map(step => ({
      line: step.line, kind: step.kind, label: safe(step.label), value: safe(step.value),
      locals: Object.fromEntries(Object.entries(step.locals || {}).slice(0, 32).map(([key, value]) =>
        [key, /password|token|secret|api[_-]?key|credential/i.test(key) ? '***' : safe(value)])),
    })),
  };
}

async function evaluateTrial(request) {
  const { cwd, path: file, source, name, args } = request;
  if (typeof file !== 'string' || file.length > 2048 || /[\\:\0]/.test(file)
    || file.split('/').some(part => !part || part === '..' || part === '.' || part === '.git')) throw new Error('请选择项目内的源码文件');
  if (!fits(source) || (request.baseline !== undefined && !fits(request.baseline))) throw new Error('试算支持 256 KB 以内的文本源码');
  const run = /\.[cm]?[jt]sx?$/i.test(file) ? require('./trial-worker.cjs').trialScript
    : /\.py$/i.test(file) ? trialPython : /\.java$/i.test(file) ? require('./trial-java.cjs').trialJava : null;
  if (!run) throw new Error('请打开 JS、TS、Python 或 Java 源码。其他语言可使用项目运行或调试。');
  const target = workspaceFile(cwd, file);
  if (!fs.statSync(target).isFile()) throw new Error('请选择项目文件');
  if (name === undefined) {
    const [scan] = await run([{ path: file, source }]);
    return scan.error ? { error: redact(scan.error) } : { functions: scan.functions };
  }
  if (!name || typeof name !== 'string' || name.length > 256) throw new Error('请选择要试算的函数');
  validateArgs(args);
  const base = await baseline(request);
  const batch = [{ path: file, source, name, args }];
  if (base && base.text !== source) batch.push({ path: file, source: base.text, name, args });
  const [now, previous] = await run(batch);
  const current = clean(now);
  if (!current) return { error: redact(now?.error || '未能生成试算步骤') };
  if (!base) return { current, note: '没有可用的基线。固定此版后，编辑源码即可对照。' };
  const before = base.text === source ? current : clean(previous);
  return { current, base: before, baseLabel: base.label, note: before ? undefined :
    base.label + ' 无法对照 · ' + redact(previous?.error || '请确认两版函数签名一致') };
}

async function trial(request) {
  if (running >= 2) return { error: '试算繁忙，请稍后重试' };
  running++;
  try { return await evaluateTrial(request); }
  catch (error) { return { error: error.code ? '无法读取项目源码或试算工具' : redact(error.message) }; }
  finally { running--; }
}

// Pause trials hold the source fixed, and change the input. Git comparisons
// hold the input fixed, and change the source. Do not share the same-source
// shortcut across those two modes.
async function compareInputs(snapshot, pause, original, edited) {
  if (running >= 2) return {error:'试算繁忙，请稍后重试'};
  running++;
  try {
    const {path:file,source,method,line} = snapshot;
    const java = /\.java$/i.test(file);
    const run = java ? require('./trial-java.cjs').trialJava : /\.py$/i.test(file) ? trialPython
      : /\.[cm]?[jt]sx?$/i.test(file) ? require('./trial-worker.cjs').trialScript : undefined;
    if (!run) throw Error('此文件暂不支持断点试算');
    let name = method;
    if (!java) {
      const [scan] = await run([{path:file,source}]);
      const matches = scan.functions?.filter(fn => fn.line <= line && fn.endLine >= line &&
        (fn.name === method || fn.name.endsWith('.' + method)) && fn.params.length === original.length &&
        fn.params.every((p,i) => p.name === pause.params[i].name));
      if (matches?.length !== 1) return {error:scan.error || '无法唯一核对暂停函数、参数与源码，未执行试算'};
      name = matches[0].name;
    }
    const batch = [original,edited].map(args => ({path:file,source,name,args,...(java && {pause})}));
    const [a,b] = await run(batch);
    const base = clean(a), current = clean(b);
    const error = !base ? 'A · ' + (a?.error || '无法试算') : !current ? 'B · ' + (b?.error || '无法试算') : '';
    return {base,current,baseLabel:'A 原参',error:error ? redact(error) : undefined};
  } finally { running--; }
}

module.exports = { trial, validateArgs, compareInputs };
