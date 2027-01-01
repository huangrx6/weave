const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bridge } = require('./debug-bridge.cjs');
const { pipeOutput } = require('./output.cjs');
const { workspaceFile, assertNotProtected, SEARCH_IGNORED_DIRS } = require('../workspace/index.cjs');

// Use JDI from the user's JDK. Standalone files are built with line and local
// variable tables. Spring runs use the module's compiled classes and dependencies.
function describe(root, file) {
  const name = path.basename(file, '.java');
  if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) throw new Error('Java 源文件名无效');
  const fd = fs.openSync(file, 'r');
  let pkg;
  try {
    const buffer = Buffer.alloc(65536);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const source = buffer.toString('utf8', 0, length).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
    pkg = source.match(/^\s*package\s+([\p{L}\p{N}_$.]+)\s*;/mu)?.[1];
  } finally { fs.closeSync(fd); }
  const type = pkg ? pkg + '.' + name : name;
  const suffix = type.replaceAll('.', path.sep) + '.java';
  let base = path.dirname(file);
  if (file.endsWith(path.sep + suffix)) base = file.slice(0, -suffix.length);
  if (path.relative(root, base).startsWith('..')) base = root;
  return { type, base };
}

// Attached projects commonly have a separate source root per Maven or Gradle
// module. Read direct children only, without starting a project-wide index.
async function moduleRoots(root) {
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  const modules = entries.filter(item => item.isDirectory() && !item.name.startsWith('.') &&
    !SEARCH_IGNORED_DIRS.has(item.name)).slice(0, 96).map(item => item.name);
  const roots = [];
  for (const dir of ['', ...modules]) {
    for (const kind of ['main', 'test']) {
      const base = path.join(root, dir, 'src', kind, 'java');
      if (fs.existsSync(base)) roots.push(base);
    }
  }
  return roots;
}

function compile(spawn, exe, dir, sources, sourceRoot) {
  const compiler = path.join(path.dirname(exe), process.platform === 'win32' ? 'javac.exe' : 'javac');
  const args = ['-g', '-proc:none', '-encoding', 'UTF-8', '-classpath', dir, '-d', dir];
  if (sourceRoot) args.push('-sourcepath', sourceRoot);
  const compilerProcess = spawn(compiler, [...args, ...sources], { ephemeral: true });
  return new Promise((resolve, reject) => {
    compilerProcess.once('error', reject);
    compilerProcess.once('close', code => code === 0 ? resolve() : reject(new Error('Java 编译失败，请检查 JDK 和源码。依赖构建工具的项目请使用附加模式。')));
  });
}

function launchTarget(context, exe, dir, type) {
  const { spring } = context;
  const args = spring?.args ?? [...(context.config.vmArgs || []), '-classpath', dir, type, ...context.config.args];
  const password = spring && (spring.env.JASYPT_ENCRYPTOR_PASSWORD || process.env.JASYPT_ENCRYPTOR_PASSWORD);
  const child = context.spawn(exe, ['-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:0',
    ...args], { silent: true, env: spring?.env });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('等待本机 JVM 调试端口超时'));
    }, 15000);
    child.once('error', reject);
    child.once('close', () => { clearTimeout(timer); reject(new Error('目标 JVM 已退出')); });
    let banner = '', listening = false;
    pipeOutput(child.stderr, text => context.log(text, 'stderr'), password);
    pipeOutput(child.stdout, text => {
      if (listening) return context.log(text, 'stdout');
      banner = (banner + text).slice(-4096);
      const match = banner.match(/^Listening for transport dt_socket at address: (\d+)\r?\n/m);
      if (!match) return;
      clearTimeout(timer);
      listening = true;
      const extra = banner.replace(match[0], '');
      if (extra) context.log(extra, 'stdout');
      resolve({ port: Number(match[1]), child });
    }, password);
  });
}

async function startJava(context) {
  const { entry, root, config, spawn } = context;
  const attach = config.kind === 'java-attach';
  const exe = config.runtime || 'java';
  if (attach && (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)) throw new Error('请指定本机 JVM 的调试端口');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-jdi-'));
  const cleanup = () => {
    try { fs.rmSync(tmp, { force: true, recursive: true, maxRetries: 2 }); }
    catch (error) { context.report('无法清理 JDI 临时目录 ' + error.message); }
  };
  try {
    // Electron's ASAR cannot be opened by javac. Materialize the source in a
    // private per-session directory and never place .class files in the project.
    const helper = path.join(tmp, 'WeaveJdi.java');
    fs.writeFileSync(helper, fs.readFileSync(path.join(__dirname, 'debug-java.java')));
    const modules = attach ? await moduleRoots(root) : context.spring?.sourceRoots || [];
    const classes = new Map(), roots = new Set();
    const resolved = new Map();
    function remember(file) {
      file = workspaceFile(root, file);
      assertNotProtected(file, { projectRoot: root });
      const { type, base } = describe(root, file);
      classes.set(type, context.relative(file));
      roots.add(base);
      return type;
    }
    const main = attach ? '' : context.spring ? config.mainClass : remember(entry);
    const out = path.join(tmp, 'application');
    if (entry) fs.mkdirSync(out);
    await compile(spawn, exe, tmp, [helper]);
    if (entry) await compile(spawn, exe, out, [entry], [...roots][0]);
    const target = attach ? { port: config.port } : await launchTarget(context, exe, out, main);
    const driver = spawn(exe, ['--add-modules', 'jdk.jdi', '-cp', tmp, 'WeaveJdi', String(target.port), main],
      { silent: true, ephemeral: !attach });
    driver.once('error', error => context.report(error.message));
    driver.once('close', code => {
      if (code !== 0 && target.child?.exitCode === null) target.child.kill();
      cleanup();
    });
    // Keep private VM metadata out of the debugger update/log channels.
    // The replay planner must still validate every artifact before use.
    let classpath = [];
    const session = bridge({
      ...context, child: driver,
      receiveClasspath(paths) {
        if (classpath.length || !Array.isArray(paths) || paths.length > 1024) return;
        if (paths.every(file => typeof file === 'string' && file.length <= 4096 &&
          path.isAbsolute(file) && !/[\x00-\x1f]/.test(file))) classpath = paths;
      },
      encode(points) {
        const positions = [];
        classes.clear();
        roots.clear();
        resolved.clear();
        if (entry) remember(entry);
        for (const point of points) {
          const type = remember(point.path);
          positions.push(type + ':' + point.line);
        }
        return 'points ' + positions.join(' ');
      },
      resolve(type) {
        const top = type.split('$')[0];
        if (classes.has(top)) return classes.get(top);
        if (resolved.has(top)) return resolved.get(top);
        if (!/^[\p{L}\p{N}_.]+$/u.test(top)) return '';
        const candidates = new Set();
        for (const base of new Set([...roots, ...modules])) {
          const file = path.join(base, top.replaceAll('.', path.sep) + '.java');
          if (!fs.existsSync(file)) continue;
          try {
            const target = workspaceFile(root, file);
            assertNotProtected(target, { projectRoot: root });
            candidates.add(context.relative(target));
          } catch { /* library frame without workspace source */ }
        }
        // Prefer leaving a frame unlinked over navigating to a different module.
        const match = candidates.size === 1 ? [...candidates][0] : '';
        resolved.set(top, match);
        return match;
      },
    });
    return { ...session, getJavaClasspath: () => classpath.slice() };
  } catch (error) { cleanup(); throw error; }
}

module.exports = { startJava };
