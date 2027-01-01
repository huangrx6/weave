const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { attachNode } = require('./debug-node.cjs');
const { attachWindows } = require('./debug-electron-targets.cjs');
const { workspaceFile } = require('../workspace/index.cjs');
const { reservedElectronArgument } = require('./configs.cjs');

const run = promisify(execFile);

function executable({ root, cwd, config }) {
  if (config.args.some(reservedElectronArgument)) {
    throw new Error('请移除覆盖调试端口、运行方式或隔离目录的 Electron 参数');
  }
  if (config.runtime) return config.runtime;
  // Resolve the binary itself. Requiring electron from the project could run
  // unreviewed package JavaScript inside Weave's main process.
  const binary = process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron'
    : process.platform === 'win32' ? 'electron.exe' : 'electron';
  for (const directory of new Set([cwd, root])) {
    try {
      const file = workspaceFile(root, path.join(directory, 'node_modules/electron/dist', binary));
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* no local Electron install at this level */ }
  }
  throw new Error('找不到项目内的 Electron，请安装项目依赖或指定 Electron 可执行文件的完整路径。');
}

// A project can print arbitrary text to stderr. Verify the claimed loopback
// socket belongs to this exact child before opening either WebSocket.
async function ownsPort(child, endpoint) {
  const { port } = new URL(endpoint);
  const pid = child.pid;
  if (!pid || pid === process.pid || !port || child.exitCode !== null || child.signalCode !== null) return false;
  const options = { timeout: 3000, windowsHide: true };
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:LISTEN', '-Fn'], options);
    return stdout.split('\n').includes('n127.0.0.1:' + port);
  }
  if (process.platform === 'win32') {
    const { stdout } = await run(path.join(process.env.SystemRoot, 'System32/netstat.exe'), ['-ano', '-p', 'tcp'], options);
    return stdout.split('\n').some(line => {
      const [type, local, , state, owner] = line.trim().split(/\s+/);
      return type === 'TCP' && local === '127.0.0.1:' + port && state === 'LISTENING' && Number(owner) === pid;
    });
  }
  const proc = '/proc/' + pid;
  const sockets = await fs.promises.readFile(proc + '/net/tcp', 'utf8');
  const address = '0100007F:' + Number(port).toString(16).toUpperCase().padStart(4, '0');
  const row = sockets.split('\n').map(line => line.trim().split(/\s+/)).find(parts => parts[1] === address && parts[3] === '0A');
  if (!row) return false;
  const descriptors = await fs.promises.readdir(proc + '/fd');
  const links = await Promise.all(descriptors.map(fd => fs.promises.readlink(proc + '/fd/' + fd).catch(() => '')));
  return links.includes('socket:[' + row[9] + ']');
}

async function startElectron(context) {
  const { entry, config, signal, spawn, report, log, update } = context;
  const exe = executable(context);
  signal?.throwIfAborted();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-electron-debug-')));
  const profile = path.join(dir, 'user-data');
  const preload = path.join(dir, 'navigation.cjs');
  let child, closed = false, rendererReady = false, timeout, closeWindows, pendingDisconnect;
  let points = context.points || [];
  const main = { id: 'main', name: '主进程', state: {} };
  const targets = new Map([[main.id, main]]);
  let selected = main.id;

  function publish() {
    if (closed) return;
    if (!targets.has(selected)) selected = [...targets.values()].find(item => item.state.paused)?.id || main.id;
    const state = targets.get(selected).state;
    update({
      targets: [...targets.values()].map(({ id, name, state }) => ({ id, name, paused: !!state.paused, verified: state.verified || [] })),
      targetId: selected,
      paused: !!state.paused, verified: state.verified || [], stack: state.stack || [],
      frameIndex: state.frameIndex || 0, variables: state.variables || [],
    });
  }

  function patch(target, state) {
    if (closed) return;
    Object.assign(target.state, state);
    if (!targets.has(target.id)) return;
    if (state.paused && !targets.get(selected)?.state.paused) selected = target.id;
    if (state.paused === false && selected === target.id) {
      selected = [...targets.values()].find(item => item.state.paused)?.id || selected;
    }
    if (target === main && typeof state.paused === 'boolean') monitor();
    publish();
  }

  function monitor() {
    clearTimeout(timeout);
    if (!rendererReady && !main.state.paused) {
      timeout = setTimeout(() => fail(new Error('等待 Electron 窗口调试器超时，请检查可执行文件和应用入口。')), 20000);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearTimeout(pendingDisconnect);
    signal?.removeEventListener('abort', close);
    closeWindows?.();
    main.driver?.close();
    targets.clear();
  }

  function fail(error) {
    if (closed) return;
    close();
    if (context.finish) void context.finish('failed', error);
    else { report(error.message); child.kill(); }
  }

  function disconnected(error) {
    // Electron tears down both sockets just before emitting the process exit.
    // Prefer the child's real exit code to a spurious connection error.
    if (!closed && !pendingDisconnect) pendingDisconnect = setTimeout(() => fail(error), 750);
  }

  function ready() {
    rendererReady = true;
    clearTimeout(timeout);
    fs.writeFileSync(path.join(dir, 'attached'), '', { flag: 'wx' });
  }

  async function connect(endpoint, renderer) {
    try {
      if (!await ownsPort(child, endpoint)) throw new Error('ownership');
    } catch {
      if (!closed) fail(new Error('无法确认调试端口属于本次启动的 Electron 进程。请直接指定 Electron 二进制文件。'));
      return;
    }
    if (closed || child.exitCode !== null || child.signalCode !== null) return;
    if (renderer) {
      closeWindows = attachWindows({ context, endpoint, targets, publish, patch, getPoints: () => points, ready, fail: disconnected });
    } else main.driver.connect(endpoint);
  }

  try {
    fs.copyFileSync(path.join(__dirname, 'debug-electron-preload.cjs'), preload);
    child = spawn(exe, [
      '--inspect-brk=127.0.0.1:0', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      '--user-data-dir=' + profile, entry, ...config.args,
    ], {
      silent: true, env: {
        ELECTRON_RUN_AS_NODE: undefined, ELECTRON_NO_ATTACH_CONSOLE: undefined,
        NODE_OPTIONS: '--require=' + JSON.stringify(preload), NODE_INSPECT_RESUME_ON_START: undefined,
      },
    });
    child.once('exit', close);
    child.once('close', () => {
      close();
      void fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => report('本次调试的临时目录清理失败。'));
    });
    signal?.addEventListener('abort', close, { once: true });
    main.driver = attachNode(child, {
      ...context, update: state => patch(main, state), finish: (_state, error) => disconnected(error),
      // Release Chromium's parallel connection as soon as the main V8 context ends.
      onContextDestroyed: close,
    });
    monitor();
    publish();
    child.stdout.setEncoding('utf8').on('data', log);
    let inspector, chromium, partial = '';
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (closed) return;
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop().slice(-8192);
      for (const line of lines) {
        const node = /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\da-f-]{36})$/.exec(line);
        const browser = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]{36})$/.exec(line);
        if (!inspector && node) {
          inspector = true;
          void connect(node[1], false).catch(fail);
        } else if (!chromium && browser && inspector) {
          chromium = true;
          void connect(browser[1], true).catch(fail);
        } else if (line && !/^(?:Debugger (?:attached|listening|ending)|DevTools listening|For help, see: https:\/\/nodejs\.org|Waiting for the debugger)/.test(line)) {
          log(line + '\n');
        }
      }
    });
  } catch (error) {
    close();
    if (child) child.kill();
    else fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  return {
    close,
    async change(next) {
      points = next;
      await Promise.all([...targets.values()].map(target => target.driver.change(next)));
    },
    selectTarget(id) {
      if (closed || !targets.has(id)) throw new Error('目标窗口已关闭');
      selected = id;
      publish();
    },
    control(action, index) {
      if (closed) throw new Error('调试已结束');
      return targets.get(selected).driver.control(action, index);
    },
  };
}

module.exports = { startElectron };
