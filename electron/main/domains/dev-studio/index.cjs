const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { isProjectRoot } = require('../workspace/index.cjs');

const owners = new Map();
const draining = new Set();
let quitting = false;

async function closeOwner(sender) {
  const projects = owners.get(sender);
  if (!projects) return;
  owners.delete(sender);
  const cleanup = Promise.all([...projects.values()].map(runtime => runtime.dispose()));
  draining.add(cleanup);
  try { await cleanup; } finally { draining.delete(cleanup); }
}

function devStudioRequest(sender, input) {
  if (quitting) throw new Error('应用正在退出');
  const cwd = input?.cwd;
  // A removed directory must not strand a process owned by this same window.
  const existing = owners.get(sender)?.get(cwd);
  if (input?.action === 'stop' && existing) return existing.request(input);
  const database = getStudioDatabase();
  function assertOpen() {
    if (!isProjectRoot(cwd, database)) throw new Error('请选择已打开的本机工作区或工作树');
  }
  assertOpen();
  if (!owners.has(sender)) {
    owners.set(sender, new Map());
    sender.once('destroyed', () => { void closeOwner(sender); });
  }
  const projects = owners.get(sender);
  if (!projects.has(cwd)) {
    const runtime = require('./runtime.cjs').createRuntime({
      cwd, database, assertOpen,
      changed(directory, summary) {
        if (sender.isDestroyed()) return;
        try { sender.send('pi:dev-studio-changed', directory, summary); }
        catch { /* A window may be closing while its last output drains. */ }
      },
    });
    // A long session can visit many repositories. Keep a small idle history.
    const idle = [...projects].filter(([, item]) => item.live().length === 0);
    for (const [key, stale] of idle.slice(0, -5)) {
      projects.delete(key);
      void stale.dispose();
    }
    projects.set(cwd, runtime);
  }
  return projects.get(cwd).request(input);
}

// The project dock has no tool tab. Conversations use their dedicated thread
// terminal instead, so this bridge never accepts a host or a shell fallback cwd.
function devStudioTerminal(sender, input) {
  if (quitting) throw new Error('应用正在退出');
  if (!isProjectRoot(input?.cwd, getStudioDatabase())) throw new Error('请选择已打开的本机工作区或工作树');
  if (input.remoteHostId || typeof input.id !== 'string' || !/^studio:[0-9a-f-]{36}$/i.test(input.id)) {
    throw new Error('项目终端标识无效');
  }
  if (input.threadId !== undefined) {
    const team = require('../team/index.cjs');
    const thread = team.getThread(input.threadId);
    if (!thread || (thread.executionHostId && thread.executionHostId !== 'local')) {
      throw new Error('请选择本机对话');
    }
    team.assertRoomCommandAllowed(thread);
    const target = team.resolveThreadExecutionCwd(thread);
    if (target.cwd !== input.cwd || (thread.worktreeId && !target.isolated)) {
      throw new Error('对话工作目录已变更，请重新打开开发视图');
    }
    input = { ...input, env: { ...input.env, PI_STUDIO_THREAD_ID: thread.id } };
  }
  return require('../terminal/index.cjs').createProjectTerminal(sender, input);
}

function devStudioTrial(sender, input) {
  if (quitting) throw new Error('应用正在退出');
  if (!isProjectRoot(input?.cwd, getStudioDatabase())) throw new Error('请选择已打开的本机工作区或工作树');
  if (input.action) {
    const runtime = owners.get(sender)?.get(input.cwd);
    if (!runtime) throw new Error('当前工作台已关闭，请重新采集');
    return runtime.pauseTrial(input);
  }
  return require('./trial.cjs').trial(input);
}

function activeDevStudioTargets() {
  return [...owners.values()].flatMap(projects => [...projects].flatMap(([cwd, runtime]) =>
    runtime.live().map(run => path.basename(cwd) + ' · ' + run.data.name)));
}

function assertDevStudioIdle(directory) {
  for (const projects of owners.values()) {
    for (const [cwd, runtime] of projects) {
      if (cwd !== directory && runtime.root !== directory && !runtime.root.startsWith(directory + path.sep)) continue;
      const names = runtime.live().map(run => run.data.name);
      if (names.length) throw new Error('请先在「开发」中停止运行中的目标：' + names.join('、'));
    }
  }
}

function forgetDevStudioWorkspace(cwd, database) {
  assertDevStudioIdle(cwd);
  for (const projects of owners.values()) {
    void projects.get(cwd)?.dispose();
    projects.delete(cwd);
  }
  database.deleteSetting(require('./configs.cjs').settingsKey(cwd));
}

async function pickLaunchPath(sender, input) {
  const cwd = input?.cwd;
  if (quitting || !isProjectRoot(cwd, getStudioDatabase())) throw new Error('请选择已打开的本机工作区或工作树');
  const { BrowserWindow, dialog } = require('electron');
  const owner = BrowserWindow.fromWebContents(sender);
  if (!owner || owner.isDestroyed()) return;
  const { pickerOptions, launchPath } = require('./launch-path.cjs');
  const kind = input.kind;
  const result = await dialog.showOpenDialog(owner, pickerOptions(cwd, kind));
  if (result.canceled || !result.filePaths.length || sender.isDestroyed()) return;
  return launchPath(cwd, kind, result.filePaths[0]);
}

async function shutdownDevStudio() {
  quitting = true;
  await Promise.all([...draining, ...[...owners.keys()].map(closeOwner)]);
}

module.exports = {
  devStudioRequest, devStudioTrial, devStudioTerminal, pickLaunchPath, activeDevStudioTargets, assertDevStudioIdle, forgetDevStudioWorkspace, shutdownDevStudio,
};
