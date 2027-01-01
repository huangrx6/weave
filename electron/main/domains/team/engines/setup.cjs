'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveEngineBinary, resolveBinaryPath, clearEngineDiscoveryCache, cliEnvironment, prependBinaryDirToEnv } = require('./discovery.cjs');
const { recipes, installer, removalPlan, installationDirectory, entryPoint, managedInstallation, setupOptions, installationChoices } = require('./setup-policy.cjs');
const { killProcessTree, DETACHED_SPAWN } = require('./adapters/process-utils.cjs');

const { redactString } = require('../../logs/index.cjs');
const jobs = new Map();

function setupEnvironment(env, login = false) {
  const allowed = /^(HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|LANG|LC_ALL|PATH|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i;
  const profile = /^(CODEX_HOME|CLAUDE_CONFIG_DIR|GEMINI_CLI_HOME|KIMI_SHARE_DIR|COPILOT_HOME|OPENCODE_CONFIG(_DIR)?|XDG_(CONFIG|DATA|STATE|RUNTIME)_HOME|XDG_RUNTIME_DIR|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|USERPROFILE|LOCALAPPDATA|APPDATA|SYSTEMROOT|COMSPEC|PATHEXT)$/i;
  return Object.fromEntries(Object.entries(env).filter(([name]) => allowed.test(name) || (login && profile.test(name))));
}

function installEnvironment(env) {
  return { ...setupEnvironment(env), CI: 'true', HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1' };
}

function runInstaller(binary, args, cwd, env, signal, action = '安装') {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'ignore', 'pipe'], detached: DETACHED_SPAWN });
    let tail = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-4096); });
    const stop = () => killProcessTree(child, 'SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', () => reject(new Error('无法启动包管理器，请检查执行权限')));
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (code === 0) return resolve();
      // Package manager output can contain tokens, proxy credentials and local paths.
      const reason = /EACCES|permission denied/i.test(tail) ? '请检查目录写入权限'
        : /EBADENGINE|unsupported engine/i.test(tail) ? '请升级 Node.js 后重试'
        : /ENOTFOUND|ECONN|ETIMEDOUT|certificate/i.test(tail) ? '请检查网络和代理'
        : '请检查包管理器和网络，或尝试手动处理';
      reject(new Error(`${action}未完成（退出码 ${code}），${reason}`));
    });
  });
}

async function removeEngine(probe, token, env, signal) {
  signal.throwIfAborted();
  const plan = removalPlan(probe, recipes.get(probe.id)?.uv && resolveBinaryPath('uv', { env }));
  if (!plan || plan.token !== token) throw new Error('安装来源已变化或无法确认，请重新扫描后再卸载');
  if (plan.source === 'Weave') {
    await fs.promises.rm(plan.folder, { recursive: true, force: true });
    fs.unlinkSync(plan.marker);
    return;
  }
  const clean = installEnvironment(prependBinaryDirToEnv(env, plan.program));
  if (plan.source === 'npm') clean.NPM_CONFIG_USERCONFIG = '/dev/null';
  if (plan.source === 'uv') {
    clean.UV_TOOL_DIR = plan.toolDir;
    clean.UV_TOOL_BIN_DIR = plan.bin;
  }
  await runInstaller(plan.program, plan.args, os.homedir(), clean, signal, '卸载');
  if (fs.existsSync(plan.binary)) throw new Error('程序仍然存在，请使用原包管理器检查安装状态');
}

async function systemInstall(spec, plan, env, signal, progress, update) {
  const { npm, uv, brew } = recipes.get(spec.id);
  const { program, folder } = plan;
  const clean = installEnvironment(prependBinaryDirToEnv(env, program));
  let args;
  let bin = path.dirname(program);
  if (plan.cask || brew) {
    args = [update ? 'upgrade' : 'install', '--cask', plan.cask || brew];
  } else if (npm) {
    clean.NPM_CONFIG_USERCONFIG = '/dev/null';
    args = ['install', '--global', '--prefix', path.dirname(bin), '--engine-strict', '--no-audit',
      '--no-fund', '--registry=https://registry.npmjs.org/', npm + '@latest'];
  } else {
    bin = plan.bin || path.join(env.HOME || os.homedir(), '.local/bin');
    clean.UV_TOOL_DIR = path.dirname(folder);
    clean.UV_TOOL_BIN_DIR = bin;
    args = ['tool', update ? 'upgrade' : 'install', '--no-config', '--default-index', 'https://pypi.org/simple', uv];
  }
  const entries = spec.binaries.map(name => path.join(bin, name));
  if (!update && [folder, ...entries].some(file => fs.lstatSync(file, { throwIfNoEntry: false }))) {
    throw new Error('目标位置已有程序，请重新扫描或用原包管理器检查');
  }
  await runInstaller(program, args, os.homedir(), clean, signal, update ? '更新' : '安装');
  progress('正在验证版本');
  const current = entries.map(binaryPath => removalPlan({ ...spec, binaryPath, managed: false }, program))
    .find(entry => entry?.folder === folder);
  if (!current) throw new Error('无法验证系统安装位置，请使用原包管理器检查');
  await runInstaller(current.binary, spec.versionArgs, os.homedir(),
    cliEnvironment({ ...spec, managed: false, binaryPath: current.binary }, setupEnvironment(prependBinaryDirToEnv(env, program), true)), signal, '验证');
}

async function install(spec, operation, env, signal, progress, options) {
  if (!['install', 'update'].includes(operation)) throw new Error('无效的安装操作');
  const recipe = recipes.get(spec.id);
  const tool = installer(recipe);
  if (!tool) throw new Error('当前系统请按引擎说明手动安装');
  const previous = managedInstallation(spec);
  const program = resolveBinaryPath(recipe.brew ? 'brew' : tool, { env });
  if (operation === 'update') {
    const plan = removalPlan(spec, program);
    if (!plan || plan.token !== options?.token) throw new Error('安装来源已变化，请重新扫描后再更新');
    if (plan.source !== 'Weave') return systemInstall(spec, plan, env, signal, progress, true);
  }
  if (!program || !path.isAbsolute(program)) throw new Error(`未找到 ${tool}，请先安装 ${tool} 或展开查看手动安装方式`);
  if (operation === 'install') {
    const choice = installationChoices(spec, env, program).find(item => item.mode === options?.mode && item.token === options.token);
    if (!choice || spec.available || previous) throw new Error('安装位置已变化，请重新扫描并确认安装方式');
    if (choice.mode === 'system') {
      const target = path.join(fs.realpathSync(path.dirname(program)), path.basename(program));
      return systemInstall(spec, { program: target, folder: choice.directory }, env, signal, progress, false);
    }
  }
  const clean = installEnvironment(prependBinaryDirToEnv(env, program));
  // uv launchers contain absolute paths. Build in place and publish only the marker.
  const root = installationDirectory(spec.id, true);
  const folder = fs.mkdtempSync(path.join(root, 'install-'));
  const marker = folder + '.tmp';
  let published = false;
  try {
    if (recipe.npm) {
      fs.writeFileSync(path.join(folder, 'package.json'), '{"private":true}');
      await runInstaller(program, ['install', '--prefix', folder, '--no-save', '--no-package-lock',
        '--no-audit', '--no-fund', '--engine-strict', '--registry=https://registry.npmjs.org/', recipe.npm + '@latest'],
      folder, { ...clean, NPM_CONFIG_USERCONFIG: '/dev/null' }, signal);
    } else {
      await runInstaller(program, ['tool', 'install', '--no-config', '--default-index', 'https://pypi.org/simple', recipe.uv],
        folder, { ...clean, UV_TOOL_DIR: path.join(folder, 'tools'), UV_TOOL_BIN_DIR: path.join(folder, 'bin') }, signal);
    }
    progress('正在验证版本');
    const binary = entryPoint(spec, folder);
    if (!fs.existsSync(binary) || !fs.realpathSync(binary).startsWith(folder + path.sep)) {
      throw new Error('安装包未提供有效的程序入口，请检查依赖版本');
    }
    signal.throwIfAborted();
    const profileEnv = cliEnvironment({ ...spec, managed: true }, setupEnvironment(env, true), { installing: !previous });
    await runInstaller(binary, spec.versionArgs, folder, prependBinaryDirToEnv(profileEnv, program), signal);
    signal.throwIfAborted();
    fs.writeFileSync(marker, path.basename(folder), { flag: 'wx', mode: 0o600 });
    fs.renameSync(marker, path.join(root, 'current'));
    published = true;
    if (previous) await fs.promises.rm(previous.folder, { recursive: true, force: true });
  } finally {
    if (!published) {
      await fs.promises.rm(marker, { force: true });
      await fs.promises.rm(folder, { recursive: true, force: true });
    }
  }
}

// A short-lived terminal exclusively for the vendor login command. No shell,
// task context, Weave keys, replay buffer, persisted output or global broadcast.
function login(spec, binary, env, job, signal, progress, options) {
  signal.throwIfAborted();
  const recipe = recipes.get(spec.id);
  const provider = options?.provider;
  if (provider && (typeof provider !== 'string' || !Object.hasOwn(recipe.loginProviders || {}, provider))) {
    throw new Error('不支持该登录服务商');
  }
  const args = provider ? [...recipe.login, '--provider', provider] : recipe.login;
  if (!args || !binary) throw new Error('当前引擎不支持直接登录，请检查安装或配置密钥');
  return new Promise((resolve, reject) => {
    const { loadNodePtySafe } = require('../team-thread-terminal.cjs');
    const terminal = loadNodePtySafe().spawn(binary, args, {
      name: 'xterm-256color', cols: job.cols, rows: 16, cwd: os.homedir(),
      env: { ...cliEnvironment(spec, setupEnvironment(prependBinaryDirToEnv(env, binary), true)), TERM: 'xterm-256color' },
    });
    job.terminal = terminal;
    const stop = () => {
      try { terminal.kill('SIGKILL'); } catch { /* Already exited. */ }
    };
    signal.addEventListener('abort', stop, { once: true });
    terminal.onData(data => progress('', redactString(data)));
    terminal.onExit(({ exitCode, signal: killed }) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (exitCode || killed) reject(new Error('登录未完成，请重试或检查 CLI 版本'));
      else resolve();
    });
  });
}

function loginColumns(value) {
  return Number.isInteger(value) ? Math.min(160, Math.max(24, value)) : 80;
}

async function runSetup(sender, id, action, preference, options) {
  if (!recipes.has(id) || !['install', 'update', 'remove', 'login'].includes(action)) throw new Error('无效的引擎操作');
  if (jobs.has(id)) throw new Error('此引擎正在处理中');
  if (action === 'login' && preference?.connection) throw new Error('请先解除密钥绑定');
  if (preference?.binaryOverride) throw new Error('请先清空自定义程序路径并保存');
  const controller = new AbortController();
  const job = { sender, controller, cols: loginColumns(options?.cols) };
  jobs.set(id, job);
  const stop = () => controller.abort(new Error('操作已取消'));
  const timeout = setTimeout(() => controller.abort(new Error('操作超时，请重试')), 600000);
  sender.once('destroyed', stop);
  sender.once('render-process-gone', stop);
  const progress = (message, data) => {
    if (!sender.isDestroyed() && !controller.signal.aborted) sender.send('pi:team-engine-progress', { id, message, data });
  };
  try {
    const { probe, env } = await resolveEngineBinary(id, {}, { forSetup: true });
    controller.signal.throwIfAborted();
    if (action === 'login') {
      await login(probe, probe.binaryPath, env, job, controller.signal, progress, options);
    } else if (action === 'remove') {
      await removeEngine(probe, options?.token, env, controller.signal);
    } else {
      if (action === 'install' && probe.available) throw new Error('已发现本机程序，请重新扫描');
      await install(probe, action, env, controller.signal, progress, options);
    }
  } finally {
    jobs.delete(id);
    clearTimeout(timeout);
    sender.off('destroyed', stop);
    sender.off('render-process-gone', stop);
    clearEngineDiscoveryCache();
  }
}

function controlSetup(sender, id, input) {
  const job = jobs.get(id);
  if (!job || job.sender !== sender) return;
  if (input === null) job.controller.abort(new Error('操作已取消'));
  else if (Number.isInteger(input?.cols)) {
    job.cols = loginColumns(input.cols);
    job.terminal?.resize(job.cols, 16);
  } else if (typeof input === 'string' && input.length <= 4096) job.terminal?.write(input);
}

async function engineDirectory(id, kind, preference) {
  if (!recipes.has(id) || !['install', 'config'].includes(kind)) throw new Error('无效的引擎目录');
  const { probe, env } = await resolveEngineBinary(id, { binaryPath: preference?.binaryOverride }, { forSetup: true });
  const setup = setupOptions(probe, preference, env, resolveBinaryPath);
  const directory = kind === 'install' ? setup.directory : setup.config?.available && setup.config.directory;
  if (!directory) throw new Error('目录尚未生成或已移动，请重新扫描');
  return directory;
}

module.exports = { engineDirectory, runSetup, controlSetup, installEnvironment, install, removeEngine };
