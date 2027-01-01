const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Only the bundled helper is launched. Source text, method names and arguments
// travel on stdin, never in Java options, paths or generated source files.
// Length-prefixed groups of base64 fields keep object contents separate
// from framing. Reading a paused value never requires loading its class.
function appendPause(fields, pause, args) {
  const { owner, method, descriptor, line, params, locals } = pause;
  if (typeof owner !== 'string' || !owner || typeof descriptor !== 'string' || !descriptor ||
      !Number.isSafeInteger(line) || line < 1 || method !== fields[1] || !Array.isArray(params) ||
      params.length !== args.length || !Array.isArray(locals) || locals.length > 80) {
    throw new Error('Java 暂停快照不完整，请重新捕获');
  }
  const sensitive = /password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$/i;
  let remaining = 1024;
  function value(v, depth = 0) {
    if (--remaining < 0 || depth > 4) throw new Error('Java 快照过大，请缩小输入');
    if (v === undefined) fields.push('m');
    else if (v === null) fields.push('z');
    else if (typeof v === 'string' && v.length <= 4096) fields.push('s' + v);
    else if (typeof v === 'boolean') fields.push('b' + v);
    else if (Number.isFinite(v)) fields.push('n' + v);
    else if (Array.isArray(v)) {
      fields.push('a' + v.length);
      v.forEach(x => value(x, depth + 1));
    } else if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const entries = Object.entries(v);
      fields.push('o' + entries.length);
      for (const [name, x] of entries) {
        if (name.length > 256 || sensitive.test(name)) throw new Error('请排除敏感或超长字段');
        fields.push(name);
        value(x, depth + 1);
      }
    } else throw new Error('Java 快照的字段类型无效或值过大');
  }
  fields.push('pause', owner, descriptor, String(line), String(!!pause.fromEntry), String(params.length));
  function slot({ name, type, missing, value: v }) {
    if (typeof name !== 'string' || !name || typeof type !== 'string' || !type) throw new Error('Java 暂停快照缺少类型信息');
    fields.push(name, type);
    value(missing || sensitive.test(name) ? undefined : v);
  }
  params.forEach((param, i) => { slot(param); value(args[i]); });
  fields.push(String(locals.length));
  locals.forEach(slot);
}

function encode({ source, name, args = [], pause }) {
  if (typeof source !== 'string' || source.length > 256 * 1024 || !Array.isArray(args) || args.length > 16) {
    throw new Error('Java 试算仅支持 256K 字符以内的源码及最多 16 个参数');
  }
  if (name != null && (typeof name !== 'string' || name.length > 160)) throw new Error('Java 方法名无效');
  const fields = [source, name || ''];
  if (pause) appendPause(fields, pause, args);
  else fields.push(...args.map(arg => {
    if (typeof arg === 'string' && arg.length <= 4096) return 's' + arg;
    if (typeof arg === 'boolean') return 'b' + arg;
    if (Number.isFinite(arg)) return 'n' + arg;
    throw new Error('Java 试算参数需要有限数值、布尔值或不超过 4096 字符的文本');
  }));
  return fields.map(field => Buffer.from(field).toString('base64')).join('\t');
}

function run(dir, input) {
  const { JAVA_HOME, PATH, SystemRoot, TEMP, TMP } = process.env;
  const search = (PATH || '').split(path.delimiter).filter(d => path.isAbsolute(d));
  // Finder lacks the user's shell PATH, and macOS /usr/bin/java can be a stub.
  if (!JAVA_HOME && process.platform === 'darwin' && search[0] === '/usr/bin') {
    search.unshift(path.join(os.homedir(), '.sdkman/candidates/java/current/bin'), '/opt/homebrew/bin', '/usr/local/bin');
  }
  const java = JAVA_HOME && path.isAbsolute(JAVA_HOME)
    ? path.join(JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  const args = ['-Xmx96m', '-Dfile.encoding=UTF-8', '--class-path', dir, '--add-modules=jdk.compiler', 'TrialJava.java'];
  return new Promise((resolve, reject) => {
    const child = execFile(java, args, {
      cwd: dir, env: { JAVA_HOME, PATH: search.join(path.delimiter), SystemRoot, TEMP, TMP }, windowsHide: true,
      timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
    }, (err, stdout) => {
      if (!err) return resolve(stdout);
      if (err.killed) return reject(new Error('Java 试算超时，请缩小输入'));
      if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new Error('Java 试算结果过大'));
      reject(new Error('无法启动 Java 试算，请检查 JDK 11 或更高版本和 JAVA_HOME'));
    });
    child.stdin.on('error', () => {}); // execFile reports launch and early exit errors.
    child.stdin.end(input);
  });
}

async function trialJava(batch) {
  if (!Array.isArray(batch) || batch.length < 1 || batch.length > 2) throw new Error('Java 试算每次仅接受一到两个版本');
  const input = batch.map(encode).join('\n') + '\n';
  // The JVM cannot access an ASAR path. Copy just our helper outside the project.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'weave-trial-java-'));
  try {
    await fs.writeFile(path.join(dir, 'TrialJava.java'), await fs.readFile(path.join(__dirname, 'TrialJava.java')));
    const rows = (await run(dir, input)).trim().split(/\r?\n/);
    if (rows.length !== batch.length) throw new Error('Java 试算未返回所有版本');
    try { return rows.map(row => JSON.parse(row)); }
    catch { throw new Error('Java 试算未返回有效结果'); }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 });
  }
}

module.exports = { trialJava };
