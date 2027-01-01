const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { shellForPlatform } = require('../terminal/index.cjs');
const { resolveLaunch } = require('./configs.cjs');
const { createOutput, redact, pipeOutput } = require('./output.cjs');
const { javaEnvironment } = require('./java-jar.cjs');
const { prepareSpringLaunch } = require('./spring-launch.cjs');

const windows = process.platform === 'win32';
const reservations = new Map();
const runtimes = { node: 'node', python: windows ? 'python' : 'python3', java: 'java', 'java-jar': 'java' };

function environment(config, additions, ephemeral) {
  const env = { ...process.env };
  // Apply service overrides only to the application, never build tools, javac
  // or JDI. Spring already bundles its variables with its private launch data.
  if (!ephemeral && config.kind !== 'spring-boot') {
    for (const line of config.env || []) {
      const i = line.indexOf('=');
      env[line.slice(0, i)] = line.slice(i + 1);
    }
  }
  Object.assign(env, additions);
  // Finder launches inherit a minimal PATH. Do not run a login shell merely
  // to locate a tool or inspect a project.
  if (!windows) {
    const home = os.homedir();
    const paths = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'),
      path.join(home, '.volta/bin'), path.join(home, '.bun/bin'), path.join(home, 'Library/pnpm')];
    if (env.JAVA_HOME) paths.push(path.join(env.JAVA_HOME, 'bin'));
    const nvm = path.join(home, '.nvm/versions/node');
    try {
      const versions = fs.readdirSync(nvm).filter(item => /^v\d+\.\d+\.\d+$/.test(item));
      versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      if (versions.length) paths.push(path.join(nvm, versions[0], 'bin'));
    } catch { /* nvm is optional */ }
    env.PATH = paths.filter(Boolean).join(path.delimiter);
  }
  if (!ephemeral && config.port && config.kind !== 'java-attach') env.PORT = env.SERVER_PORT = String(config.port);
  return env;
}

function failureMessage(error) {
  if (error.code === 'ENOENT') {
    if (error.syscall?.startsWith('spawn')) {
      const name = path.basename(error.path || '运行时');
      return '找不到 ' + name + '，请安装相应运行时或在启动配置中填写可执行文件的完整路径。';
    }
    return '入口文件或工作目录不存在，请检查启动配置。';
  }
  if (error.code === 'EACCES') return '没有读取或执行权限，请检查文件权限和运行时路径。';
  return error.message || error;
}

async function terminate(child) {
  if (!child.pid) return;
  await terminateGroup(child);
  // Sending SIGKILL or completing taskkill can precede libuv reaping the
  // child. Wait for exit, not close: descendants may still hold the pipes.
  if (child.exitCode === null && child.signalCode === null) {
    await once(child, 'exit', { signal: AbortSignal.timeout(2000) });
  }
}

async function terminateGroup(child) {
  if (windows) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    return new Promise(resolve => {
      execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { timeout: 1500, windowsHide: true }, error => {
        if (error) child.kill();
        resolve();
      });
    });
  }
  // Only signal the dedicated group created here. Never use a PID received
  // from the renderer, a port lookup, a previous run or an attached JVM.
  try {
    process.kill(-child.pid, 'SIGTERM');
    for (let attempt = 0; attempt < 20; attempt++) {
      await delay(50);
      process.kill(-child.pid, 0);
    }
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function listening(port, host) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host });
    function finish(open) {
      socket.destroy();
      resolve(open);
    }
    socket.setTimeout(350, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function checkPort(port) {
  return (await Promise.all(['127.0.0.1', '::1'].map(host => listening(port, host)))).some(Boolean);
}

function createRun({ root, database, config, groupId, groupConfigId, debug, getPoints, changed, assertRoot }) {
  const data = {
    id: randomUUID(), configId: config.id, name: config.name, kind: config.kind, startedAt: Date.now(),
    state: 'starting', debug, groupId, groupConfigId, port: config.port,
  };
  const cancellation = new AbortController();
  const output = createOutput();
  let logVersion = 0;
  const processes = new Set();
  let main, driver, closing;
  let maskError;
  let spring;
  let active = true;

  function log(text, channel) {
    output.append(text, channel);
    logVersion++;
    changed();
  }

  let pauseSequence = 0;
  function update({ paused, stack, variables, verified, frameIndex, targets, targetId, pagePid, capture }) {
    if (!active) return;
    if (config.kind === 'browser' && pagePid !== undefined && pagePid !== data.pid) {
      data.pid = Number.isSafeInteger(pagePid) && pagePid > 0 ? pagePid : undefined;
      delete data.memoryMB;
    }
    if (targets) data.targets = targets.map(item => ({
      id: item.id, name: redact(item.name).slice(0, 100), paused: !!item.paused,
      verified: item.verified || [],
    }));
    if (paused === true) {
      if (data.state !== 'paused' || data.targetId !== targetId || !data.pauseId) data.pauseId = ++pauseSequence;
      data.capture = capture;
    } else if (paused === false) {
      delete data.pauseId;
      delete data.capture;
    }
    if (targetId !== undefined) data.targetId = targetId;
    if (typeof paused === 'boolean') data.state = paused ? 'paused' : 'running';
    if (verified) data.verified = verified;
    if (stack) data.stack = stack.map(frame => ({ ...frame, name: redact(frame.name) }));
    if (variables) data.variables = variables.map(({ name, value }) => ({ name: redact(name), value: redact(value) }));
    if (frameIndex !== undefined) data.frameIndex = frameIndex;
    changed();
  }

  function finish(state = 'done', error) {
    if (!active) return closing;
    active = false;
    cancellation.abort();
    delete data.targets;
    delete data.targetId;
    if (reservations.get(data.port) === data.id) reservations.delete(data.port);
    if (error) {
      const message = String(failureMessage(error));
      data.error = redact(maskError ? maskError(message) : message).slice(0, 1024);
      log('\n' + data.error + '\n');
    }
    data.state = state;
    maskError = undefined;
    delete data.memoryMB;
    delete data.capture;
    delete data.pauseId;
    delete data.variables;
    delete data.stack;
    delete data.verified;
    delete data.frameIndex;
    closing = (async () => {
      try { await driver?.close(); } catch (error) { log(error.message); }
      if (config.kind === 'java-attach' && driver) await delay(120);
      await Promise.all([...processes].map(child => terminate(child).catch(err => log(err.message))));
      processes.clear();
      spring?.dispose();
      main = driver = spring = undefined;
      changed();
    })();
    changed();
    return closing;
  }

  function launch(executable, args, { ephemeral, silent, env, cwd: buildCwd, ...options } = {}) {
    if (!active) throw new Error('已取消启动');
    assertRoot();
    const { cwd } = resolveLaunch(root, config);
    const childEnv = environment(config, env, ephemeral);
    if (config.kind === 'spring-boot' && ephemeral) {
      // Maven, Gradle and the JDI helper are not the application.
      delete childEnv.JASYPT_ENCRYPTOR_PASSWORD;
    }
    const password = (config.kind === 'java-jar' || config.kind === 'spring-boot') && childEnv.JASYPT_ENCRYPTOR_PASSWORD;
    if (password) maskError = message => message.replaceAll(password, '[REDACTED]');
    const child = spawn(executable, args, {
      ...options, cwd: buildCwd || cwd, env: childEnv, windowsHide: true, detached: !windows, stdio: 'pipe',
    });
    processes.add(child);
    child.stdin.on('error', err => { if (active && err.code !== 'EPIPE') log(err.message); });
    if (!silent) {
      for (const stream of ['stdout', 'stderr']) {
        pipeOutput(child[stream], text => log(text, stream), password);
      }
    }
    if (!ephemeral) {
      main = child;
      // In attach mode we own the helper only, never the external JVM.
      if (config.kind !== 'java-attach') data.pid = child.pid;
      child.once('error', err => finish('failed', err));
      // The process may leave descendants holding its pipes open. Reap the
      // detached group on exit and still drain the final output on close.
      child.once('exit', () => {
        if (active && !windows) void terminate(child).catch(err => log(err.message));
      });
      child.once('close', (code, signal) => {
        if (code !== null) data.exitCode = code;
        if (active && data.state === 'starting' && code === 0 && data.port && !debug) {
          finish('failed', '进程退出前未检测到端口 ' + data.port + ' 监听。');
        } else if (active && config.kind === 'command' && (code === 127 || (windows && code === 9009))) {
          finish('failed', '找不到命令，请确认已安装相应工具，并检查 PATH 或使用完整路径。');
        } else if (active) finish(code === 0 ? 'done' : 'failed',
          code === 0 ? undefined : (signal ? '进程被信号 ' + signal + ' 终止' : '进程退出，退出码 ' + code));
      });
      changed();
    }
    child.once('close', () => processes.delete(child));
    return child;
  }

  async function start() {
    try {
      if (!active) return false;
      assertRoot();
      const { cwd, file, command } = resolveLaunch(root, config);
      const port = config.kind === 'java-attach' ? undefined : config.port;
      if (port) {
        if (reservations.has(port)) throw new Error('端口 ' + port + ' 已被其他运行目标占用，请更换端口后再试。');
        reservations.set(port, data.id);
        if (await checkPort(port)) throw new Error('端口 ' + port + ' 已被占用，请更换端口后再试。');
      }
      if (!active) return false;
      if (config.kind === 'spring-boot') {
        spring = await prepareSpringLaunch({ root, config, database, spawn: launch, log, signal: cancellation.signal });
        if (!active) { spring.dispose(); spring = undefined; return false; }
      }
      if (debug) {
        const points = getPoints();
        driver = await require('./debug.cjs').createDebugger({
          root, cwd, config, points, spawn: launch, spring, log, update, finish, signal: cancellation.signal,
        });
        if (!active) { await driver.close(); return false; }
        if (points !== getPoints()) await driver.change(getPoints());
      } else {
        let task;
        if (config.kind === 'command') task = launch(command, [], { shell: shellForPlatform() });
        else if (spring) task = launch(spring.exe, spring.args, { env: spring.env });
        else if (config.kind === 'java-jar') {
          const env = await javaEnvironment(config, database);
          task = launch(config.runtime || runtimes[config.kind], [...config.vmArgs, '-jar', file, ...config.args], { env });
        } else {
          const options = config.kind === 'java' ? config.vmArgs : config.runtimeArgs;
          task = launch(config.runtime || runtimes[config.kind], [...(options || []), file, ...config.args]);
        }
        await once(task, 'spawn');
      }
      if (port && !debug) {
        const deadline = Date.now() + 30_000;
        while (active && !await checkPort(port)) {
          if (Date.now() >= deadline) throw new Error('等待端口 ' + port + ' 监听超时。请检查实际监听地址和端口。');
          await delay(150);
        }
      }
      if (!active) return !port && data.state === 'done';
      if (data.state === 'starting') data.state = 'running';
      changed();
      return true;
    } catch (error) {
      await finish('failed', error);
      return false;
    }
  }

  async function input(text) {
    if (!active || !main?.stdin.writable || (debug && ['java-attach', 'python', 'electron', 'browser'].includes(config.kind))) {
      throw new Error('当前会话无法接收输入');
    }
    if (typeof text !== 'string' || text.length > 64 * 1024) throw new Error('输入内容过长或无效');
    await new Promise((resolve, reject) => main.stdin.write(text, err => err ? reject(err) : resolve()));
  }

  return {
    data, start, input,
    get active() { return active; },
    getJavaClasspath() { return active && driver ? driver.getJavaClasspath() : []; },
    snapshot(outputId, knownLogVersion) {
      // Only the visible console needs its buffered text. Never concatenate
      // every service's history on a pause, a memory sample, or a keypress.
      const include = outputId === undefined || (outputId === data.id && knownLogVersion !== logVersion);
      return { ...data, logVersion, log: include ? output.read() : '' };
    },
    stop: () => finish('stopped'),
    fail: message => finish('failed', message),
    clear() { output.clear(); logVersion++; changed(); },
    change(points) { if (active) return driver?.change(points); },
    control(action, frame, targetId) {
      if (!active || !driver) throw new Error('调试器尚未就绪或已断开');
      if (data.targetId !== targetId) throw new Error('当前调试目标已切换，请核对后重试');
      const pending = driver.control(action, frame);
      if (['resume','next','step','out','frame'].includes(action)) delete data.capture;
      return pending;
    },
    selectTarget(id) {
      if (!active || !driver || !data.targets?.some(item => item.id === id)) throw new Error('目标窗口已关闭或不属于本次调试');
      return driver.selectTarget(id);
    },
  };
}

// One process-level RSS reading per target. Do not sum the JVM, inspector,
// build tools and their shared libraries into a misleading aggregate.
function sampleMemory(runs) {
  const targets = runs.filter(run => run.active && run.data.pid);
  if (!targets.length || windows) return;
  const pids = targets.map(run => run.data.pid).join(',');
  execFile('/bin/ps', ['-o', 'pid=,rss=', '-p', pids], { timeout: 1500 }, (err, output) => {
    if (err) return;
    for (const line of output.trim().split('\n')) {
      const [pid, rss] = line.trim().split(/\s+/).map(Number);
      const run = targets.find(item => item.data.pid === pid && item.active);
      if (run && rss) run.data.memoryMB = Math.round(rss / 1024);
    }
  });
}

module.exports = { createRun, sampleMemory };
