// The renderer gets workspace-relative locations and plain, bounded previews only.
// Debugging never requires loading a language service or evaluating user expressions.
const fs = require('node:fs');
const path = require('node:path');
const { redactString } = require('../logs/index.cjs');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');

const pageSource = /\.(?:[cm]?[jt]sx?|vue)$/i;
const languages = { browser: pageSource, electron: pageSource, node: /\.[cm]?[jt]s$/i, python: /\.pyw?$/i,
  java: /\.java$/, 'java-attach': /\.java$/, 'spring-boot': /\.java$/ };
const sensitive = /password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$/i;

function validFile(root, raw) {
  if (typeof raw !== 'string' || !raw || raw.includes('\0') || path.isAbsolute(raw) || path.win32.isAbsolute(raw)
    || raw.split(/[\\/]/).some(part => part === '..' || part === '.pi')) {
    throw new Error('请选择项目内的相对路径');
  }
  const file = workspaceFile(root, raw);
  assertNotProtected(file, { projectRoot: root });
  if (!fs.statSync(file).isFile()) throw new Error('请选择可调试的源码文件');
  return file;
}

function relative(root, file) {
  const name = path.relative(root, file);
  return name === '..' || name.startsWith('..' + path.sep) || path.isAbsolute(name) ? '' : name.split(path.sep).join('/');
}

function safeVariables(variables, password) {
  return variables.slice(0, 80).map(({ name, value }) => ({
    name: String(name).slice(0, 100),
    value: sensitive.test(name) || (password && String(value).includes(password))
      ? '[已隐藏]' : redactString(String(value).slice(0, 1024)).slice(0, 320),
  }));
}

async function createDebugger(options) {
  const { config, log, update } = options;
  const root = fs.realpathSync(options.root);
  const { kind } = config;
  const password = options.spring && (options.spring.env.JASYPT_ENCRYPTOR_PASSWORD || process.env.JASYPT_ENCRYPTOR_PASSWORD);
  if (!Object.hasOwn(languages, kind)) throw new Error('此配置没有可用的调试器');
  let entry = '';
  if (kind === 'electron') {
    entry = require('./configs.cjs').resolveLaunch(root,config).file;
    assertNotProtected(entry, { projectRoot: root });
  } else if (kind !== 'java-attach' && kind !== 'browser' && kind !== 'spring-boot') {
    entry = validFile(root, config.entry);
    if (!languages[kind].test(entry)) throw new Error('源码文件与调试器不匹配');
  }
  const filterPoints = (points = []) => {
    if (!Array.isArray(points) || points.length > 500) throw new Error('最多可设置 500 个断点');
    const selected = new Map();
    for (const p of points) {
      if (!Number.isSafeInteger(p?.line) || p.line <= 0 || p.line > 2147483647 || !languages[kind].test(p.path)) continue;
      try {
        const file = validFile(root, p.path);
        const name = relative(root, file);
        selected.set(name + ':' + p.line, { path: name, line: p.line });
      } catch { /* Deleted or moved files stay unbound. */ }
    }
    return [...selected.values()];
  };
  let closed = false, frameCount = 0;
  const context = {
    ...options, entry, root, points: filterPoints(options.points),
    relative: file => relative(root, file),
    update(patch) {
      if (closed) return;
      if (patch.stack) frameCount = patch.stack.length;
      if (patch.capture) patch.capture = require('./pause-capture.cjs').safeCapture(patch.capture, password);
      if (patch.variables) patch.variables = safeVariables(patch.variables, password);
      update(patch);
    },
    report(message) { if (!closed) log('\n[调试] ' + redactString(message).slice(0, 1024) + '\n'); },
  };
  const factory = kind === 'browser' ? require('./debug-browser.cjs').startBrowser
    : kind === 'electron' ? require('./debug-electron.cjs').startElectron
    : kind === 'node' ? require('./debug-node.cjs').startNode
    : kind === 'python' ? require('./debug-python.cjs').startPython
    : require('./debug-java.cjs').startJava;
  const driver = await factory(context);
  return {
    getJavaClasspath() { return !closed && driver.getJavaClasspath ? driver.getJavaClasspath() : []; },
    control(action, frameIndex) {
      if (closed) throw new Error('调试已结束');
      if (action === 'capture-entry' && !['java', 'java-attach', 'spring-boot'].includes(kind)) throw new Error('需要 Java 会话');
      if ((action === 'frame' || action === 'capture-entry') && (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= frameCount)) {
        throw new Error('调用栈位置无效');
      }
      if (kind === 'browser' && (action === 'focus' || action === 'reload')) return driver.control(action);
      if (!['resume', 'next', 'step', 'out', 'pause', 'frame', 'capture-entry'].includes(action)) throw new Error('无效的调试操作');
      return driver.control(action, frameIndex);
    },
    selectTarget(id) {
      if (closed || !driver.selectTarget || typeof id !== 'string' || !id || id.length > 160) {
        throw new Error('调试目标已失效');
      }
      return driver.selectTarget(id);
    },
    change(points) { if (!closed) return driver.change(filterPoints(points)); },
    close() { if (!closed) { closed = true; return driver.close(); } },
  };
}

module.exports = { createDebugger };
