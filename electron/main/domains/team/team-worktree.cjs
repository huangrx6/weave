const { isUtf8 } = require('node:buffer');
const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');
const { runCheckCommand } = require('./team-check-command.cjs');
const { backgroundProcesses } = require('../terminal/index.cjs');
const { isManualPlan, assertActiveMember, assertGroupEditable, groupBusy, runGroupJob } = require('./team-group-state.cjs');
const { currentTask, hasOpenTasks, latestPlanId, parallelPlanId, roomBoard } = require('./team-room-board.cjs');
const roomReview = require('./team-room-review.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { projectDataDirectoryName } = require('../../core/studio-paths.cjs');
const {
  acquireManagedWorktree,
  applyManagedWorktree,
  completeManagedWorktree,
  discardManagedWorktree,
  inspectManagedWorktree,
  isGitRepository,
  repositoryInfo,
  safeWorktreePath,
} = require('../subagents/index.cjs');
const { getTeamSettings, setProjectDefaultDelivery } = require('./team-store.cjs');
const {
  appendThreadEvent, getThread, getThreadEvent, hasUsableThreadResult, latestTurnEvent,
  listChildThreads, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');

const execFileAsync = promisify(execFile);
const { git, commitWorktreeChanges, GIT_TIMEOUT } = require('./team-git.cjs');
const HOOK_TIMEOUT = 180_000;
const MAX_CMD_OUTPUT = 16_000;
function worktreeSetupRelPath() {
  return path.join(projectDataDirectoryName(), 'worktree-setup.json');
}
const TRUST_SETTING_KEY = 'studio.worktreeSetupTrust.v1';

const allocatedPorts = new Map(); // taskId -> number

function slug(value, fallback = 'task') {
  const normalized = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return normalized || fallback;
}

function trimOutput(text, limit = MAX_CMD_OUTPUT) {
  const raw = String(text || '');
  if (raw.length <= limit) return raw;
  return `...[前文已截断 ${raw.length - limit} 字符]\n${raw.slice(-limit)}`;
}

function probeFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function allocateWorktreePort(taskId) {
  if (allocatedPorts.has(taskId)) return allocatedPorts.get(taskId);
  const port = await probeFreePort();
  allocatedPorts.set(taskId, port);
  return port;
}

function getAllocatedWorktreePort(taskId) {
  return allocatedPorts.get(taskId) || 0;
}

function releaseWorktreePort(taskId) {
  allocatedPorts.delete(taskId);
}

function normalizeRelativeCopyPath(relPath) {
  if (typeof relPath !== 'string') return '';
  const trimmed = relPath.trim();
  if (!trimmed || path.isAbsolute(trimmed)) return '';
  const normalized = path.normalize(trimmed);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('..' + path.sep)) return '';
  return normalized;
}

function readWorktreeSetupStatus(workspace, options = {}) {
  const resolvedWorkspace = path.resolve(workspace);
  const filePath = path.join(resolvedWorkspace, worktreeSetupRelPath());
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return {
      exists: false,
      trusted: false,
      hasCommands: false,
      contentHash: '',
      config: {
        copyFiles: [],
        setupCommand: '',
        verifyCommand: '',
        devCommand: '',
        teardownCommand: '',
      },
      parseError: '',
    };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const contentHash = createHash('sha256').update(raw).digest('hex');
  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置根节点必须是 JSON 对象');
    }
    if (options.strict && (['verifyCommand', 'setupCommand', 'devCommand', 'teardownCommand'].some(key =>
      key in parsed && typeof parsed[key] !== 'string') || ('copyFiles' in parsed &&
      (!Array.isArray(parsed.copyFiles) || parsed.copyFiles.some(file => !normalizeRelativeCopyPath(file)))))) {
      throw new Error('请检查工作树命令与复制文件的配置格式。');
    }
  } catch (error) {
    return {
      exists: true,
      trusted: false,
      hasCommands: false,
      contentHash,
      config: {
        copyFiles: [],
        setupCommand: '',
        verifyCommand: '',
        devCommand: '',
        teardownCommand: '',
      },
      parseError: error instanceof Error ? error.message : String(error),
    };
  }

  const copyFiles = Array.isArray(parsed.copyFiles)
    ? [...new Set(parsed.copyFiles.map(normalizeRelativeCopyPath).filter(Boolean))]
    : [];
  const config = {
    copyFiles,
    setupCommand: typeof parsed.setupCommand === 'string' ? parsed.setupCommand.trim() : '',
    verifyCommand: typeof parsed.verifyCommand === 'string' ? parsed.verifyCommand.trim() : '',
    devCommand: typeof parsed.devCommand === 'string' ? parsed.devCommand.trim() : '',
    teardownCommand: typeof parsed.teardownCommand === 'string' ? parsed.teardownCommand.trim() : '',
  };
  const hasCommands = Boolean(
    config.setupCommand || config.verifyCommand || config.devCommand || config.teardownCommand,
  );
  const database = options.database || getStudioDatabase();
  const trustMap = database.getSetting(TRUST_SETTING_KEY, {});
  const trustRecord = trustMap && typeof trustMap === 'object' ? trustMap[resolvedWorkspace] : undefined;
  const trusted = Boolean(trustRecord?.trusted && trustRecord.contentHash === contentHash);

  return {
    exists: true,
    trusted,
    hasCommands,
    contentHash,
    config,
    parseError: '',
  };
}

function trustWorktreeSetupConfig(workspace, trusted = true, options = {}) {
  const status = readWorktreeSetupStatus(workspace, options);
  if (!status.exists) throw new Error(`当前项目不存在 ${projectDataDirectoryName()}/worktree-setup.json`);
  if (status.parseError) throw new Error(`worktree-setup.json 解析失败：${status.parseError}`);
  const database = options.database || getStudioDatabase();
  const resolvedWorkspace = path.resolve(workspace);
  const current = database.getSetting(TRUST_SETTING_KEY, {});
  const next = {
    ...(current && typeof current === 'object' ? current : {}),
    [resolvedWorkspace]: {
      contentHash: status.contentHash,
      trusted: Boolean(trusted),
      updatedAt: Date.now(),
    },
  };
  database.setSetting(TRUST_SETTING_KEY, next);
  return readWorktreeSetupStatus(workspace, options);
}

function copyDeclaredFiles(workspaceRoot, targetDir, copyFiles = []) {
  const copied = [];
  for (const rel of copyFiles) {
    const safeRel = normalizeRelativeCopyPath(rel);
    if (!safeRel) continue;
    const src = path.resolve(workspaceRoot, safeRel);
    const dst = path.resolve(targetDir, safeRel);
    const relSrc = path.relative(workspaceRoot, src);
    const relDst = path.relative(targetDir, dst);
    if (relSrc.startsWith('..') || path.isAbsolute(relSrc) || relDst.startsWith('..') || path.isAbsolute(relDst)) {
      continue;
    }
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied.push(safeRel);
  }
  return copied;
}

async function execShellCommand(cwd, command, { env = {}, timeout = HOOK_TIMEOUT, signal } = {}) {
  const shell = process.platform === 'win32' ? (process.env.COMSPEC || 'cmd.exe') : (process.env.SHELL || '/bin/sh');
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
  const startedAt = Date.now();
  try {
    const options = { cwd, timeout, env: { ...process.env, ...env } };
    const { stdout, stderr } = signal
      ? await runCheckCommand(shell, args, { ...options, signal, outputLimit: MAX_CMD_OUTPUT })
      : await execFileAsync(shell, args, { ...options, maxBuffer: 16 * 1024 * 1024 });
    return {
      ok: true,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      stdout: trimOutput(stdout),
      stderr: trimOutput(stderr),
    };
  } catch (error) {
    return {
      ok: false,
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      durationMs: Date.now() - startedAt,
      stdout: trimOutput(error?.stdout || ''),
      stderr: trimOutput(error?.stderr || error?.message || '命令执行失败'),
    };
  }
}

async function currentBranchName(workspace) {
  const name = (await git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFailure: true })).trim();
  if (name && name !== 'HEAD') return name;
  return (await git(workspace, ['rev-parse', '--short', 'HEAD'], { allowFailure: true })).trim();
}

function roomRoot(thread) {
  const root = getThread(thread.roomId);
  if (!root || root.roomId !== root.id || root.parentThreadId || root.workspace !== thread.workspace
      || (thread.parentThreadId || thread.id) !== root.id) {
    throw new Error('工作空间或成员归属已变化，请重新打开工作空间');
  }
  return root;
}

function sharesRoomTree(thread) {
  return Boolean(thread.roomId && thread.parentThreadId && thread.isolation === 'workspace');
}

function hasGitMarker(workspace) {
  for (let dir = workspace; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

// Members borrowing the room directory never own its managed id. Look up the
// current binding on every use, including after restart and after delivery.
function roomRecord(thread, options) {
  const record = (options.database || getStudioDatabase()).getManagedWorktree(thread.worktreeId);
  if (!record || !record.id.startsWith('team-thread-' + thread.id + '-')
      || record.parentConversationId !== 'team:' + record.repositoryRoot
      || !['active', 'finished', 'failed'].includes(record.status)
      || !record.branchName || record.branchName !== thread.branchName
      || !fs.existsSync(safeWorktreePath(record, options))) {
    throw new Error('工作空间的工作树不可用，请检查原目录。未切换到项目主目录。');
  }
  return record;
}

// Opening a subdirectory of a repository should preserve its relative path in
// both the room and any additional checkout.
function roomCwd(thread, record, options) {
  const root = thread.parentThreadId ? roomRecord(roomRoot(thread), options) : record;
  const suffix = path.relative(root.repositoryRoot, fs.realpathSync(thread.workspace));
  const resolved = path.resolve(record.path, suffix);
  if (suffix === '..' || suffix.startsWith('..' + path.sep) || path.isAbsolute(suffix)
      || !fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory()
      || fs.realpathSync(resolved) !== path.resolve(fs.realpathSync(record.path), suffix)) {
    throw new Error('工作空间的工作树中找不到原项目目录，请检查目录与分支');
  }
  return resolved;
}

const preparing = new Map();
async function prepareRoomOwner(owner, options, source) {
  // Two simultaneous first assignments must share both the checkout and its
  // setup command. Keep creation and recording the binding in this operation.
  if (preparing.has(owner.id)) return preparing.get(owner.id);
  const pending = prepareOwnWorktree(owner, options, source);
  preparing.set(owner.id, pending);
  try {
    return await pending;
  } finally {
    preparing.delete(owner.id);
  }
}

async function prepareThreadWorktree(thread, options = {}) {
  if (thread.executionHostId && thread.executionHostId !== 'local') throw new Error('远程执行不能准备本地工作树。');
  if (!thread.roomId) return prepareOwnWorktree(thread, options);
  const root = roomRoot(thread);
  assertGroupEditable(thread);
  const info = await prepareRoomOwner(root, options);
  if (info.worktreeId) {
    // Attribution is optional. A missing snapshot must not block execution.
    await captureRoomMergeSource(thread, info, options).catch(() => {});
  }
  if (thread.id === root.id) return { ...info, roomId: root.id };
  if (sharesRoomTree(thread)) {
    if (thread.worktreeId) throw new Error('请先处理成员独立工作树的改动，再切换到工作空间的工作树');
    return { ...info, roomId: root.id, shared: true, worktreeId: '', port: await allocateWorktreePort(thread.id) };
  }
  if (!info.isolated) throw new Error('为成员启用独立工作树前，请确认工作空间已使用本地 Git 工作树');
  const member = getThread(thread.id);
  if (!member || member.roomId !== root.id || member.isolation !== 'worktree') throw new Error('成员已变化，请刷新工作空间');
  return prepareRoomOwner(member, options, roomRecord(roomRoot(member), options));
}

async function prepareOwnWorktree(thread, options, source) {
  const defaultIsolation = getTeamSettings().defaultIsolation || 'worktree';
  const isolation = thread.isolation || defaultIsolation;
  const port = await allocateWorktreePort(thread.id);
  const previous = thread.worktreeId && (thread.roomId ? roomRecord(thread, options)
    : (options.database || getStudioDatabase()).getManagedWorktree(thread.worktreeId));
  // Only a genuinely non-Git workspace may fall back to its original directory.
  // A missing checkout, an unborn branch or a Git error must not redirect writes.
  let info;
  if (isolation === 'worktree' && (thread.kind !== 'orchestrator' || thread.roomId)) {
    try {
      info = await repositoryInfo(source?.path || thread.workspace);
    } catch (error) {
      if (thread.roomId && (previous || source || hasGitMarker(thread.workspace))) {
        throw new Error('无法创建工作空间的工作树，请检查 Git 仓库是否有可用提交。' + error.message);
      }
    }
  }
  if (!info) {
    if (thread.roomId && previous) throw new Error('工作空间的工作树已绑定，不能切换到项目主目录');
    return {
      isolated: false,
      cwd: thread.workspace,
      worktreeId: '',
      branchName: '',
      baseBranch: '',
      port,
      copiedFiles: [],
      setupRan: false,
      setupSkippedUntrusted: false,
    };
  }
  if (thread.roomId && previous && (previous.repositoryRoot !== info.repositoryRoot
      || await currentBranchName(previous.path) !== previous.branchName)) {
    throw new Error('工作空间绑定的仓库或分支已变化，请检查后重试');
  }
  const baseBranch = thread.baseBranch || await currentBranchName(info.repositoryRoot);
  if (source && baseBranch !== source.branchName) throw new Error('工作空间分支已变化，请检查后重试');
  const branchSlug = `pi-team/t${thread.seqNo}-${slug(thread.title, 'thread')}`;
  const existedBefore = previous && fs.existsSync(previous.path) && !previous.error?.startsWith('Worktree 初始化命令失败');
  const tree = await acquireManagedWorktree(thread.worktreeId || '', {
    id: `team-thread-${thread.id}` + (thread.roomId ? '-' + randomUUID() : ''),
    workspace: info.repositoryRoot,
    sourceWorktreeId: source?.id,
    name: `t${thread.seqNo}-${slug(thread.title, 'thread')}`,
    branchName: thread.branchName || branchSlug,
    parentConversationId: `team:${info.repositoryRoot}`,
    childConversationId: thread.roomId ? '' : thread.durableConversationId || '',
    limit: 16,
  }, options);

  if (thread.roomId && !previous) {
    updateThread(thread.id, { worktreeId: tree.id, branchName: tree.branchName, baseBranch });
  }
  const cwd = thread.roomId ? roomCwd(thread, tree, options) : tree.path;
  options.signal?.throwIfAborted();
  options.beforeSetup?.();
  const setupStatus = readWorktreeSetupStatus(thread.workspace, options);
  const copiedFiles = (!thread.roomId || !existedBefore) && setupStatus.exists && !setupStatus.parseError
    ? copyDeclaredFiles(thread.workspace, cwd, setupStatus.config.copyFiles)
    : [];

  let setupRan = false;
  let setupSkippedUntrusted = false;
  if (!existedBefore && setupStatus.exists && !setupStatus.parseError && setupStatus.config.setupCommand) {
    if (setupStatus.trusted) {
      const res = await execShellCommand(cwd, setupStatus.config.setupCommand, {
        env: { PI_WORKTREE_PORT: String(port) }, signal: options.signal,
      });
      if (!res.ok) {
        if (thread.roomId) (options.database || getStudioDatabase()).updateManagedWorktree(tree.id, {
          status: 'failed', finishedAt: Date.now(), error: 'Worktree 初始化命令失败',
        });
        throw new Error(`Worktree 初始化命令失败（退出码 ${res.exitCode}）：${res.stderr || res.stdout}`);
      }
      setupRan = true;
    } else {
      setupSkippedUntrusted = true;
    }
  }

  return {
    isolated: true,
    cwd,
    worktreeId: tree.id,
    branchName: tree.branchName || thread.branchName || branchSlug,
    baseBranch,
    port,
    copiedFiles,
    setupRan,
    setupSkippedUntrusted,
  };
}

function resolveThreadExecutionCwd(thread, options = {}) {
  if (thread.executionHostId && thread.executionHostId !== 'local') throw new Error('远程执行不可使用本地工作目录。');
  if (sharesRoomTree(thread)) thread = roomRoot(thread);
  const database = options.database || getStudioDatabase();
  if (thread.worktreeId) {
    const record = thread.roomId ? roomRecord(thread, options) : database.getManagedWorktree(thread.worktreeId);
    if (record && fs.existsSync(record.path)) {
      return {
        cwd: thread.roomId ? roomCwd(thread, record, options) : record.path,
        isolated: true,
        cwdLabel: record.branchName || thread.branchName || `worktree:${record.name}`,
      };
    }
  }
  if (thread.roomId && thread.isolation === 'worktree' && hasGitMarker(thread.workspace)) {
    throw new Error('工作空间的工作树尚未就绪，请先启动本轮任务');
  }
  return {
    cwd: thread.workspace,
    isolated: false,
    cwdLabel: path.basename(thread.workspace),
  };
}

/**
 * Read-only live Git location of a thread's actual execution directory.
 * Never mutates or rebinds a worktree-isolated thread onto another branch.
 */
async function inspectThreadRuntimeLocation(thread, options = {}) {
  if (thread?.executionHostId && thread.executionHostId !== 'local') return null;
  if (!thread?.workspace) return null;
  const borrowsRoom = sharesRoomTree(thread);
  if (borrowsRoom) thread = roomRoot(thread);
  const database = options.database || getStudioDatabase();
  const defaultIsolation = getTeamSettings().defaultIsolation || 'worktree';
  const isolation = thread.isolation || defaultIsolation;
  const usesWorktree = isolation === 'worktree'
    && (thread.kind !== 'orchestrator' || thread.roomId);

  if (thread.worktreeId) {
    const record = database.getManagedWorktree(thread.worktreeId);
    if (record && fs.existsSync(record.path)) {
      const liveBranch = (await currentBranchName(record.path)) || record.branchName || thread.branchName || '';
      return {
        kind: 'worktree',
        branch: liveBranch,
        cwd: thread.roomId ? roomCwd(thread, roomRecord(thread, options), options) : record.path,
        baseBranch: thread.baseBranch || record.baseBranch || '',
        hadMissingWorktree: false,
      };
    }
  }

  const isGit = await isGitRepository(thread.workspace).catch(() => false);
  if (!isGit) {
    if (thread.worktreeId) {
      return {
        kind: 'worktree_pending',
        branch: '',
        cwd: thread.workspace,
        baseBranch: thread.baseBranch || '',
        hadMissingWorktree: true,
      };
    }
    // A missing binding must not look like a resolved non-Git room to a
    // member. Publish the actual shared project only after validating its owner.
    return borrowsRoom && !hasGitMarker(thread.workspace) && fs.statSync(thread.workspace, { throwIfNoEntry: false })?.isDirectory()
      ? { kind: 'shared', branch: '', cwd: thread.workspace, hadMissingWorktree: false } : null;
  }

  const mainBranch = (await currentBranchName(thread.workspace)) || thread.baseBranch || '';
  if (usesWorktree) {
    return {
      kind: 'worktree_pending',
      branch: mainBranch,
      cwd: thread.workspace,
      baseBranch: mainBranch,
      hadMissingWorktree: Boolean(thread.worktreeId),
    };
  }
  if (!mainBranch) return null;
  return {
    kind: 'shared',
    branch: mainBranch,
    cwd: thread.workspace,
    baseBranch: mainBranch,
    hadMissingWorktree: false,
  };
}

// Managed snapshots use a temporary index with add -A and a --binary
// --full-index diff. Bind that exact patch to its source and destination,
// including worktree replacements that reuse the same thread id.
async function manualRevision(thread, record, patch, previousTargetHead) {
  // Standalone delivery makes a local worker commit before squashing. Group
  // acceptance never writes to members, so it can also pin their exact refs.
  const group = isManualPlan(thread.parentThreadId ?? getThread(thread.id)?.parentThreadId);
  const [target, memberHead, memberBranch] = await Promise.all([
    previousTargetHead || git(record.repositoryRoot, ['rev-parse', '--verify', 'HEAD']),
    group && git(record.path, ['rev-parse', '--verify', 'HEAD']),
    group && git(record.path, ['rev-parse', '--symbolic-full-name', 'HEAD']),
  ]);
  const identity = [thread.id, record.id, record.path, record.baseCommit, record.branchName, thread.baseBranch, target.trim()];
  if (group) identity.push(memberHead.trim(), memberBranch.trim());
  return createHash('sha256')
    .update(JSON.stringify(identity))
    .update(patch)
    .digest('hex');
}

// A receipt belongs to a proposal only when its shared checkout started clean
// and the exact same patch and task answers were presented for acceptance.
function mergePlan(roomId, planId) {
  if (!planId || latestPlanId(roomId) !== planId) return;
  const plan = getThreadEvent(planId);
  if (plan?.kind !== 'plan_proposal' || plan.threadId !== roomId || !plan.resolved) return;
  const p = plan.payload;
  if (p.roomPlan !== true || !p.approvedAt || p.cancelled || p.autoDelivery || p.automation || p.parallelOptions
      || p.handoffId || !p.nodes?.length || p.nodes.length !== p.taskIds?.length || p.nodes.length !== p.createdThreadIds?.length
      || p.nodes.some(n => n.remoteText || n.isolation !== 'workspace' || !Array.isArray(n.writePaths))
      || !p.nodes.some(n => n.writePaths.length)) return;
  return plan;
}

function mergeDigest(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function reviewDigest(plan, tasks, eventId, revision) {
  const { nodes, taskIds, createdThreadIds } = plan.payload;
  if (tasks.length !== nodes.length || tasks.some((t, i) => t.id !== taskIds[i] || t.memberId !== createdThreadIds[i]
    || t.status !== 'done' || t.invalidToolOutput || !t.answerId)) return;
  return mergeDigest(plan.id, eventId, revision, nodes, taskIds, createdThreadIds, tasks.map(t => t.answerId));
}

async function captureRoomMergeSource(thread, info, options) {
  const turn = latestTurnEvent(thread.id, 'agent_turn');
  if (!turn?.payload.streaming) return;
  if (thread.parentThreadId) {
    if (!turn.payload.roomTaskId) return;
    const task = currentTask(thread);
    if (task?.id !== turn.payload.roomTaskId || task.status !== 'assigned') return;
    const plan = mergePlan(thread.roomId, task.planId);
    if (!plan || Object.hasOwn(plan.payload, 'roomMergeBase')) return;
    const snapshot = await inspectManagedWorktree(info.worktreeId, { ...options, includePatch: false, includeSize: false });
    // Concurrent first assignments share the first observation. A later task
    // or a rework must never certify an initially dirty checkout as clean.
    if (!Object.hasOwn(getThreadEvent(plan.id).payload, 'roomMergeBase')) {
      const clean = !snapshot.inspectionError && snapshot.changed === false;
      updateThreadEvent(plan.id, { payload: { roomMergeBase: clean ? mergeDigest(plan.id, info.worktreeId) : null } });
    }
    return;
  }
  const plan = mergePlan(thread.id, turn.payload.roomSummaryPlanId);
  if (!plan || plan.payload.roomMergeBase !== mergeDigest(plan.id, info.worktreeId)) return;
  const diff = await inspectThreadDiff(thread.id, options);
  if (!diff.revision || diff.worktreeId !== info.worktreeId) return;
  const digest = reviewDigest(plan, roomBoard(thread.id, false, plan.id).tasks, turn.id, diff.revision);
  if (digest) updateThreadEvent(turn.id, { payload: { roomMergeDigest: digest } });
}

async function roomMergeReceipt(thread, record, files, revision, candidate) {
  const turn = latestTurnEvent(thread.id, 'agent_turn');
  if (!turn?.payload.roomMergeDigest) return;
  const plan = mergePlan(thread.id, turn.payload.roomSummaryPlanId);
  if (!plan || plan.payload.roomMergeBase !== mergeDigest(plan.id, record.id)) return;
  const { tasks } = roomBoard(thread.id, false, plan.id);
  const review = roomReview.current(plan, tasks);
  if (review?.state !== 'accepted' || review.eventId !== turn.id ||
      reviewDigest(plan, tasks, turn.id, revision) !== turn.payload.roomMergeDigest) return;
  const prefix = path.relative(record.repositoryRoot, fs.realpathSync(thread.workspace)).split(path.sep).join('/');
  const paths = new Set(plan.payload.nodes.flatMap(n => n.writePaths.map(file => prefix ? prefix + '/' + file : file)));
  if (!files.length || files.length !== paths.size || files.some(file => !paths.has(file))) return;
  // Squash, hooks or changes in the target can change the committed content.
  // Only claim a commit whose parent and resulting tree match exactly.
  const [parent, actual, reviewed] = (await git(record.repositoryRoot,
    ['rev-parse', 'HEAD^', 'HEAD^{tree}', candidate + '^{tree}'])).trim().split('\n');
  if (parent !== record.baseCommit || !actual || actual !== reviewed) return;
  return { roomMergePlanId: plan.id, roomMergeReviewEventId: review.eventId };
}

// A group publishes the reviewed tree without committing or resetting any
// worker. Only reclaim the original, unmodified checkout after publication.
// A retained member must remain inspectable even if another member was removed.
async function cleanupGroupSource(threadId, previousTargetHead, expectedRevision) {
  const kept = reason => ({ removed: false, reason });
  const thread = getThread(threadId);
  if (!thread || thread.kind !== 'worker' || !isManualPlan(thread.parentThreadId)
      || thread.displayState !== 'settled' || thread.internalSubstate !== 'merged') {
    return kept('成员尚未整组合入');
  }
  if (!thread.worktreeId) return { removed: true };
  if (!getTeamSettings().autoCleanupWorktreeOnDelivery) return kept('已按设置保留成员工作树');
  const db = getStudioDatabase();
  const record = db.getManagedWorktree(thread.worktreeId);
  if (!record || record.status !== 'finished' || record.id !== 'team-thread-' + thread.id
      || record.parentConversationId !== 'team:' + record.repositoryRoot
      || !record.branchName?.startsWith('pi-team/t' + thread.seqNo + '-') || record.branchName !== thread.branchName
      || record.branchName === thread.baseBranch || !expectedRevision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(previousTargetHead)) {
    return kept('成员工作树登记与验收记录不一致');
  }
  const { repositoryRoot: root, path: cwd, branchName, baseCommit } = record;
  const ref = 'refs/heads/' + branchName;
  try {
    const source = await inspectManagedWorktree(record.id, { includePatch: true, includeSize: false });
    if (source.inspectionError || !source.patch || source.path !== cwd ||
        await manualRevision(thread, source, source.patch, previousTargetHead) !== expectedRevision) {
      return kept('成员改动已变化');
    }
    // A patch omits ignored files, staging intent and nested repository data.
    const [locations, ignored, index, head, gitDir, workspace] = await Promise.all([
      git(root, ['worktree', 'list', '--porcelain', '-z']),
      git(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']),
      git(cwd, ['ls-files', '--stage', '-z']),
      git(cwd, ['rev-parse', '--verify', 'HEAD']),
      git(cwd, ['rev-parse', '--absolute-git-dir']),
      repositoryInfo(thread.workspace),
    ]);
    const marker = 'worktree ' + fs.realpathSync(cwd) + '\0';
    const registered = locations.split('\0\0').find(item => item.startsWith(marker));
    if (workspace.repositoryRoot !== root || head.trim() !== baseCommit || !registered?.split('\0').includes('branch ' + ref)
        || registered.includes('\0locked') || registered.includes('\0prunable')) {
      return kept('成员有独立提交或工作树登记已变化');
    }
    const active = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
    if (active.some(name => fs.existsSync(path.join(gitDir.trim(), name)))) return kept('成员有未完成的 Git 操作');
    if (ignored || /(?:^|\0)160000 /.test(index) || source.files.some(file =>
      fs.lstatSync(path.join(cwd, file.path), { throwIfNoEntry: false })?.isDirectory())) {
      return kept('成员工作树中还有忽略文件或嵌套仓库');
    }
    await git(root, ['merge-base', '--is-ancestor', baseCommit, previousTargetHead]);
    await git(cwd, ['diff', '--cached', '--quiet', '--no-ext-diff', baseCommit, '--']);
    const current = getThread(thread.id);
    if (current?.worktreeId !== record.id || current.internalSubstate !== 'merged' || current.branchName !== branchName) {
      return kept('成员状态已变化');
    }
    await discardManagedWorktree(record.id);
    updateThread(thread.id, { worktreeId: '', branchName: '' });
    releaseWorktreePort(thread.id);
    // Compare-and-delete the original ref only. A branch that has moved or
    // been checked out elsewhere belongs to its new owner.
    const remaining = await git(root, ['worktree', 'list', '--porcelain', '-z']);
    if (!remaining.split('\0').includes('branch ' + ref)) await git(root, ['update-ref', '--no-deref', '-d', ref, baseCommit]);
    return { removed: true };
  } catch {
    return kept('成员工作树有暂存改动或无法安全清理');
  }
}

async function checkedSnapshot(thread, expectedRevision, options) {
  if (!thread.worktreeId || thread.displayState !== 'ready' || !expectedRevision) {
    throw new Error('线程尚未准备好或工作树已失效，请刷新变更');
  }
  const snapshot = await inspectManagedWorktree(thread.worktreeId, { ...options, includeSize: false, includePatch: true });
  if (!snapshot.changed || snapshot.inspectionError || !snapshot.patch || !snapshot.directoryExists
      || !snapshot.branchName || snapshot.branchName !== thread.branchName
      || await manualRevision(thread, snapshot, snapshot.patch) !== expectedRevision) {
    throw new Error('待验收的变更已更新或工作树已失效，请重新查看变更');
  }
  const branchRef = cwd => git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true });
  const [branch, target] = await Promise.all([branchRef(snapshot.path), branchRef(snapshot.repositoryRoot)]);
  const current = getThread(thread.id);
  if (current?.worktreeId !== thread.worktreeId || current.displayState !== 'ready'
      || current.branchName !== thread.branchName || current.baseBranch !== thread.baseBranch
      || branch.trim() !== 'refs/heads/' + snapshot.branchName
      || target.trim() !== 'refs/heads/' + thread.baseBranch || branch === target) {
    throw new Error('线程或目标分支已变化，请重新查看变更');
  }
  return snapshot;
}

// A persisted "running" status can outlive the process after a crash.
const verifyingThreads = new Set();
const runningCommands = new Map();

function assertRoomCommandAllowed(thread) {
  if (!thread.roomId) return;
  const current = getThread(thread.id);
  // Port allocation can finish after a member left in a different window.
  if (current?.internalSubstate === 'removed') releaseWorktreePort(thread.id);
  assertActiveMember(current);
  if (['prepare', 'merge'].includes(groupBusy(thread.roomId)) || current?.worktreeId !== thread.worktreeId) {
    throw new Error('工作空间正在准备或处理变更，请稍后重新核对工作目录。');
  }
}

function roomCommandRunning(roomId) {
  return runningCommands.has(roomId) || backgroundProcesses.active(roomId);
}
function recoverInterruptedVerifications() {
  const pending = getStudioDatabase().db.prepare("SELECT id FROM weave_team_threads WHERE verify_status='running'").all();
  for (const { id } of pending) {
    if (verifyingThreads.has(id)) continue;
    const prior = getThread(id)?.verifySummary;
    updateThread(id, {
      verifyStatus: 'failed',
      verifySummary: {
        command: prior?.command || '', ...(prior?.revision && { revision: prior.revision }),
        stderr: '上次应用退出时验证已中断，请重新验证。',
      },
    });
  }
}

async function runThreadVerification(threadId, input, options) {
  if (verifyingThreads.has(threadId)) throw new Error('验证正在进行，请等待当前验证结束');
  verifyingThreads.add(threadId);
  try {
    return await verifyThreadSnapshot(threadId, input, options);
  } finally {
    verifyingThreads.delete(threadId);
  }
}

async function verifyThreadSnapshot(threadId, { command = '', expectedRevision } = {}, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  assertGroupEditable(thread);
  const setupStatus = readWorktreeSetupStatus(thread.workspace, options);
  let effectiveCommand = typeof command === 'string' ? command.trim() : '';
  if (!effectiveCommand) {
    if (!setupStatus.exists || !setupStatus.config.verifyCommand) {
      throw new Error(`未在 ${projectDataDirectoryName()}/worktree-setup.json 中配置 verifyCommand`);
    }
    if (!setupStatus.trusted) {
      throw new Error(`请先信任 ${projectDataDirectoryName()}/worktree-setup.json 后再执行自动验证命令`);
    }
    effectiveCommand = setupStatus.config.verifyCommand;
  }

  const answerId = thread.roomId && latestTurnEvent(thread.id, 'agent_turn')?.id;
  // The room toolbar can run verification without supplying a preview.
  // Pin the visible worktree before letting the command inspect or modify it.
  if (thread.roomId && thread.worktreeId && expectedRevision === undefined) {
    const diff = await inspectThreadDiff(thread.id, options);
    if (!diff.revision || diff.worktreeId !== thread.worktreeId) throw new Error('待验证的变更已失效，请重新查看变更');
    expectedRevision = diff.revision;
  }
  const port = await allocateWorktreePort(thread.id);
  const guarded = expectedRevision !== undefined;
  const snapshot = guarded && await checkedSnapshot(thread, expectedRevision, options);
  const cwd = snapshot && !thread.roomId ? snapshot.path : resolveThreadExecutionCwd(thread, options).cwd;
  assertGroupEditable(thread);
  assertRoomCommandAllowed(thread);
  updateThread(thread.id, { verifyStatus: 'running',
    verifySummary: { command: effectiveCommand, ...(guarded && { revision: expectedRevision }) } });

  const result = await execShellCommand(cwd, effectiveCommand, {
    env: { PI_WORKTREE_PORT: String(port) }, signal: options.signal,
  });
  if (guarded) {
    try {
      await checkedSnapshot(thread, expectedRevision, options);
      if (thread.roomId && latestTurnEvent(thread.id, 'agent_turn')?.id !== answerId) {
        throw new Error('任务已更新，请重新验证最新结果');
      }
    } catch (error) {
      result.ok = false;
      result.stderr = trimOutput([result.stderr, '验证期间代码或工作树发生变化：' + error.message].filter(Boolean).join('\n'));
    }
  }
  const summary = {
    command: effectiveCommand,
    ...(guarded && { revision: expectedRevision }),
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    ranAt: Date.now(),
    port,
  };
  const updated = updateThread(thread.id, {
    verifyStatus: result.ok ? 'passed' : 'failed',
    verifySummary: summary,
  });
  return {
    ok: result.ok,
    summary,
    thread: updated,
  };
}

async function runThreadWorktreeCommand(threadId, command, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  assertGroupEditable(thread);
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd || cmd.length > 4_000) throw new Error('请输入有效的终端命令');
  const target = resolveThreadExecutionCwd(thread, options);
  const port = await allocateWorktreePort(thread.id);
  assertRoomCommandAllowed(thread);
  const roomId = thread.roomId;
  if (roomId) runningCommands.set(roomId, (runningCommands.get(roomId) || 0) + 1);
  try {
    const result = await execShellCommand(target.cwd, cmd, { env: { PI_WORKTREE_PORT: String(port) } });
    return { ...result, command: cmd, isolated: target.isolated, cwdLabel: target.cwdLabel, port };
  } finally {
    if (roomId) {
      const count = runningCommands.get(roomId) - 1;
      if (count) runningCommands.set(roomId, count);
      else runningCommands.delete(roomId);
    }
  }
}

// A room lives across turns, including a planning turn with an empty diff.
// completeManagedWorktree would immediately reclaim an unchanged checkout.
async function finishRoomTurn(root, { status, error } = {}, options = {}) {
  const record = roomRecord(root, options);
  const detail = await inspectManagedWorktree(record.id, { ...options, includePatch: false, includeSize: false });
  if (getThread(root.id)?.worktreeId !== record.id) return null;
  const failed = status === 'failed' || !!detail.inspectionError;
  const state = (options.database || getStudioDatabase()).updateManagedWorktree(record.id, {
    status: failed ? 'failed' : 'finished', finishedAt: Date.now(),
    error: detail.inspectionError || error || '',
  });
  return { ...detail, status: state.status };
}

const roomRefreshes = new Map();
async function refreshRoomWorktreeStats(child, options = {}) {
  if (!child?.roomId || !child.parentThreadId) return null;
  // A late, slower diff must not overwrite a more recent member's result.
  const previous = roomRefreshes.get(child.roomId);
  const refresh = (previous || Promise.resolve()).catch(() => {}).then(async () => {
    const root = roomRoot(child);
    if (!root.worktreeId) return null;
    const detail = await finishRoomTurn(root, {}, options);
    if (!detail || detail.inspectionError || getThread(root.id)?.worktreeId !== root.worktreeId) return null;
    return updateThread(root.id, {
      changedFiles: detail.changedFiles, addedLines: detail.totalAdded, removedLines: detail.totalRemoved,
      ...(root.verifyStatus === 'passed' ? { verifyStatus: 'none', verifySummary: {} } : {}),
      ...(root.reviewVerdict === 'approved' ? { reviewVerdict: '' } : {}),
    });
  });
  roomRefreshes.set(child.roomId, refresh);
  try {
    return await refresh;
  } finally {
    if (roomRefreshes.get(child.roomId) === refresh) roomRefreshes.delete(child.roomId);
  }
}

async function finalizeThreadWorktree(threadId, { status = 'finished', error = '' } = {}, options = {}) {
  const thread = getThread(threadId);
  if (!thread?.worktreeId) return null;
  // Do not reap a clean checkout from under a live development server.
  const keepCheckout = backgroundProcesses.active(thread.id);
  if (thread.roomId && thread.parentThreadId && parallelPlanId(thread.id)) {
    // Retain the reviewed checkout even if the candidate produced only text,
    // stopped, or left files which Git considers ignored.
    return finishRoomTurn(thread, { status, error }, options);
  }
  const room = thread.roomId === thread.id;
  const completed = room ? await finishRoomTurn(thread, { status, error }, options)
    : await completeManagedWorktree(thread.worktreeId, { status, error, keepCheckout }, options);
  if (keepCheckout || (room && (!completed?.changed || listChildThreads(thread.id).length))) return completed;
  if (completed?.status === 'removed') {
    // A read-only run leaves no diff to deliver. Delete only its own unchanged
    // branch, and keep the ref if a user advanced it after the snapshot.
    if (completed.branchName?.startsWith(`pi-team/t${thread.seqNo}-`) && completed.branchName === thread.branchName && completed.baseCommit) {
      await git(completed.repositoryRoot, ['update-ref', '-d', `refs/heads/${completed.branchName}`, completed.baseCommit], { allowFailure: true });
    }
    releaseWorktreePort(thread.id);
    return completed;
  }
  // If AI or user already merged this pi-team/* branch externally (e.g. via bash `git merge`)
  // and left the worktree clean, honor autoCleanupWorktreeOnDelivery by reclaiming it.
  if (
    completed
    && completed.path
    && fs.existsSync(completed.path)
    && completed.repositoryRoot
    && completed.branchName?.startsWith('pi-team/')
    && getTeamSettings().autoCleanupWorktreeOnDelivery !== false
  ) {
    const dirty = (await git(completed.path, ['status', '--porcelain'], { allowFailure: true })).trim();
    if (!dirty) {
      const worktreeHead = (await git(completed.path, ['rev-parse', 'HEAD'], { allowFailure: true })).trim();
      const mainHead = (await git(completed.repositoryRoot, ['rev-parse', 'HEAD'], { allowFailure: true })).trim();
      if (worktreeHead && mainHead && worktreeHead !== completed.baseCommit) {
        let isMerged = false;
        try {
          await git(completed.repositoryRoot, ['merge-base', '--is-ancestor', worktreeHead, mainHead]);
          isMerged = true;
        } catch {
          isMerged = false;
        }
        if (isMerged) {
          await discardManagedWorktree(thread.worktreeId, { force: false, missingOk: true }, options);
          await deleteLocalBranch(completed.repositoryRoot, completed.branchName);
          releaseWorktreePort(thread.id);
          return {
            ...completed,
            status: 'removed',
            mergedExternally: true,
            changedFiles: 0,
            totalAdded: 0,
            totalRemoved: 0,
          };
        }
      }
    }
  }
  if (room) return completed;
  try {
    return await inspectManagedWorktree(thread.worktreeId, options);
  } catch {
    return null;
  }
}

async function inspectThreadDiff(threadId, options = {}) {
  const thread = getThread(threadId);
  if (!thread) throw new Error('线程不存在');
  if (!thread.worktreeId) {
    return {
      threadId: thread.id,
      worktreeId: '',
      branchName: thread.branchName || '',
      baseBranch: thread.baseBranch || '',
      status: '',
      changed: false,
      changedFiles: 0,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
      patch: '',
    };
  }
  const detail = await inspectManagedWorktree(thread.worktreeId, {
    ...options,
    includePatch: options.summaryOnly !== true,
    includeSize: false,
  });
  return {
    threadId: thread.id,
    worktreeId: detail.id,
    branchName: detail.branchName || thread.branchName || '',
    baseBranch: thread.baseBranch || '',
    status: detail.status,
    changed: Boolean(detail.changed),
    changedFiles: Number(detail.changedFiles || 0),
    totalAdded: Number(detail.totalAdded || 0),
    totalRemoved: Number(detail.totalRemoved || 0),
    files: detail.files || [],
    patch: detail.patch || '',
    ...(detail.changed && detail.patch && !detail.inspectionError && options.summaryOnly !== true
      && { revision: await manualRevision(thread, detail, detail.patch) }),
    inspectionError: detail.inspectionError || '',
  };
}

async function deleteLocalBranch(repositoryRoot, branchName) {
  if (!repositoryRoot || !branchName || !branchName.startsWith('pi-team/')) return;
  await git(repositoryRoot, ['branch', '-D', branchName], { allowFailure: true });
}

const conflictGitOptions = { encoding: 'buffer', timeout: GIT_TIMEOUT, maxBuffer: 32 * 1024 * 1024 };

// Both merge-tree -z and ls-files -u -z use <mode> <object> <stage>\t<literal path>\0.
// A path may contain quotes, tabs and newlines. Never parse Git's display strings.
function conflictStages(raw) {
  if (!isUtf8(raw)) throw new Error('冲突文件名不是有效的 UTF-8，请使用 Git 处理冲突。');
  const byFile = new Map();
  for (const entry of raw.toString('utf8').split('\0')) {
    if (!entry) continue;
    const match = /^(\d{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([123])\t(.+)$/s.exec(entry);
    if (!match) throw new Error('无法解析 Git 冲突记录，请使用 Git 处理冲突。');
    const [, mode, sha, stage, file] = match;
    if (mode !== '100644' && mode !== '100755') {
      throw new Error(`「${file}」不是普通文件，请使用 Git 处理冲突。`);
    }
    if (!byFile.has(file)) byFile.set(file, {});
    byFile.get(file)[stage] = sha;
  }
  return byFile;
}

async function readConflictText(root, file, stages) {
  if (!stages) throw new Error(`「${file}」的冲突状态已变化，请重新查看变更。`);
  // A Git binary attribute can also apply to blobs made entirely of ASCII bytes.
  const attrs = (await git(root, ['check-attr', '-z', 'binary', 'diff', 'merge', 'working-tree-encoding', '--', file])).split('\0');
  for (let i = 0; i + 2 < attrs.length; i += 3) {
    const name = attrs[i + 1];
    const value = attrs[i + 2];
    if ((name === 'binary' && value === 'set') || (name === 'diff' && value === 'unset')
        || (name === 'merge' && value === 'binary')) {
      throw new Error(`「${file}」已标记为二进制文件，请使用 Git 处理冲突。`);
    }
    if (name === 'working-tree-encoding' && !['unspecified', 'unset', 'utf-8'].includes(value.toLowerCase())) {
      throw new Error(`「${file}」使用自定义工作树编码，无法安全写入 UTF-8。请使用 Git 处理冲突。`);
    }
  }
  return Promise.all([1, 2, 3].map(async stage => {
    if (!stages[stage]) return '';
    const { stdout } = await execFileAsync('git', ['-C', root, 'cat-file', 'blob', stages[stage]], conflictGitOptions)
      .catch(() => { throw new Error(`无法完整读取「${file}」的冲突内容，请使用 Git 处理冲突。`); });
    if (stdout.includes(0) || !isUtf8(stdout)) {
      throw new Error(`「${file}」包含二进制或非 UTF-8 内容，无法安全地按文本合并。请使用 Git 处理冲突。`);
    }
    return stdout.toString('utf8');
  }));
}

async function resolveSquashConflicts(root, conflicts, resolvedFiles, conflictStrategy) {
  const hasResolvedMap = resolvedFiles && typeof resolvedFiles === 'object' && !Array.isArray(resolvedFiles);
  if (hasResolvedMap) {
    const repoRootResolved = path.resolve(root);
    const unresolved = conflicts.filter(file => !Object.hasOwn(resolvedFiles, file));
    if (unresolved.length > 0) {
      throw new Error(`仍有 ${unresolved.length} 个冲突文件未解决：${unresolved.slice(0, 4).join('、')}`);
    }
    // Delivery can be invoked without a preview. Check the actual index before any text writes.
    const { stdout } = await execFileAsync('git', ['-C', root, 'ls-files', '--unmerged', '-z'], conflictGitOptions);
    const byFile = conflictStages(stdout);
    for (const file of conflicts) {
      await readConflictText(root, file, byFile.get(file));
      const content = resolvedFiles[file];
      if (content !== null && (typeof content !== 'string' || content.includes('\0') || !content.isWellFormed())) {
        throw new Error(`「${file}」的冲突解决内容不是有效的 UTF-8 文本。`);
      }
    }
    for (const file of conflicts) {
      const absTarget = path.resolve(repoRootResolved, file);
      if (absTarget !== repoRootResolved && !absTarget.startsWith(`${repoRootResolved}${path.sep}`)) {
        throw new Error(`非法冲突文件路径：${file}`);
      }
      const content = resolvedFiles[file];
      if (content === null) {
        await git(root, ['--literal-pathspecs', 'rm', '-f', '--', file]);
      } else {
        fs.mkdirSync(path.dirname(absTarget), { recursive: true });
        fs.writeFileSync(absTarget, content, 'utf8');
        await git(root, ['--literal-pathspecs', 'add', '--', file]);
      }
    }
  } else if (conflictStrategy === 'theirs') {
    for (const file of conflicts) {
      try {
        await git(root, ['--literal-pathspecs', 'checkout', '--theirs', '--', file]);
      } catch (error) {
        if ((await git(root, ['--literal-pathspecs', 'ls-files', '-u', '--', file])).includes(' 3\t')) throw error;
        await git(root, ['--literal-pathspecs', 'rm', '-f', '--', file]);
        continue;
      }
      await git(root, ['--literal-pathspecs', 'add', '--', file]);
    }
  } else {
    const fileList = `${conflicts.length} 个文件：${conflicts.slice(0, 4).join('、')}${conflicts.length > 4 ? ' 等' : ''}`;
    throw new Error(`合并存在冲突（${fileList}）`);
  }
}

// Worktrees can run in parallel, but squash/commit and stash restoration share
// the main index. Serialize the entire delivery, including failure cleanup.
const deliveryQueues = new Map();

// Hold the same lock that dispatch checks, from the last ownership check until
// all Git writes have finished. A shared member has no independent delivery.
async function mutateRoomTree(task, options, operation, { discard = false } = {}) {
  if (!options.validate) require('./team-delivery-batch.cjs').assertEditable(task, { discarding: discard });
  if (backgroundProcesses.active(task?.roomId || task?.id)) throw new Error('请先在摘要中停止后台进程，再处理工作树。');
  if (!task?.roomId) return operation();
  const { assertParallelMutationAllowed } = require('./team-parallel-options.cjs');
  assertParallelMutationAllowed(task);
  return runGroupJob(task.roomId, 'merge', async () => {
    const root = roomRoot(task);
    const members = listChildThreads(root.id);
    if (sharesRoomTree(task)) throw new Error('成员与项目经理共享工作树，请在项目经理的对话中处理变更。');
    if (roomCommandRunning(root.id) || [root, ...members].some(t => preparing.has(t.id) || t.verifyStatus === 'running'
        || (t.displayState === 'running' && t.internalSubstate !== 'orchestrating')
        || t.internalSubstate === 'awaiting_permission')) {
      throw new Error('工作空间仍在执行或验证，请先等待完成或停止');
    }
    if (!task.parentThreadId) {
      const pending = members.find(t => t.worktreeId);
      assertParallelMutationAllowed(pending);
      if (pending) throw new Error('请先在「' + pending.title + '」中将独立改动合回工作空间或放弃改动');
    }
    if ((!task.parentThreadId || discard) && !options.deletingRoom && hasOpenTasks(root.id)) {
      throw new Error('工作空间看板上仍有未完成的任务，请先完成或取消分工');
    }
    if (!task.worktreeId) throw new Error('当前工作空间没有可处理的工作树');
    const record = roomRecord(task, options);
    const destination = task.parentThreadId ? roomRecord(root, options).path
      : (await repositoryInfo(root.workspace)).repositoryRoot;
    if (record.repositoryRoot !== fs.realpathSync(destination)
        || await currentBranchName(record.path) !== record.branchName
        || (!discard && (await git(destination, ['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true })).trim() !== 'refs/heads/' + task.baseBranch)
        || getThread(task.id)?.worktreeId !== record.id) {
      throw new Error('工作空间的工作树或目标分支已变化，请检查后重试');
    }
    // Preparing an independent member may have reactivated its parent without
    // running a turn on the parent itself.
    if (record.status === 'active' && !task.parentThreadId) await finishRoomTurn(root, {}, options);
    return operation();
  });
}

async function deliverThreadWorktree(threadId, input = {}, options = {}) {
  const task = getThread(threadId);
  if (!task?.worktreeId) return mutateRoomTree(task, options, () => runDelivery(threadId, input, options));
  const record = (options.database || getStudioDatabase()).getManagedWorktree(task.worktreeId);
  if (!record) throw new Error('找不到任务工作树，请检查变更后再交付');
  const result = await withRepositoryDelivery(record.repositoryRoot, () => mutateRoomTree(task, options, () => {
    if (getThread(threadId)?.worktreeId !== task.worktreeId) throw new Error('工作树已变化，请刷新后再交付');
    return runDelivery(threadId, input, options);
  }));
  if (task.roomId && task.parentThreadId) {
    await require('./team-thread-orchestrator.cjs').resumeRoomQueue(task.roomId);
  }
  return result;
}

async function withRepositoryDelivery(repositoryRoot, deliver) {
  const root = fs.realpathSync(repositoryRoot);
  const previous = deliveryQueues.get(root) || Promise.resolve();
  const current = previous.catch(() => {}).then(deliver);
  deliveryQueues.set(root, current);
  try {
    return await current;
  } finally {
    if (deliveryQueues.get(root) === current) deliveryQueues.delete(root);
  }
}

async function runDelivery(
  threadId,
  { mode = 'merge', commitMessage = '', conflictStrategy = 'abort', resolvedFiles = null, expectedRevision } = {},
  options = {},
) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  if (isManualPlan(task.parentThreadId)) throw new Error('该成员属于计划分工，请回到项目经理的对话，在「整组验收」中确认合入。');
  if (task.displayState === 'running' && !options.validate) {
    throw new Error('线程仍在运行中，请等待完成或先停止后再交付');
  }

  if (!['merge', 'apply', 'pr'].includes(mode)) throw new Error('不支持的交付方式');
  const toRoom = Boolean(task.roomId && task.parentThreadId);
  if (toRoom && (mode !== 'apply' || !expectedRevision)) {
    throw new Error('独立成员只能将已查看的变更合回工作空间，请刷新成员变更');
  }
  const guarded = expectedRevision !== undefined;
  const resolvingRoom = task.roomId === task.id && mode === 'merge';
  let roomReceipt;
  if (guarded && ((!toRoom && mode !== 'merge') || conflictStrategy !== 'abort' || (resolvedFiles && !resolvingRoom) || options.validate)) {
    throw new Error('已验收版本仅支持手动合入，冲突需重新处理并验收');
  }
  if (guarded && (!task.worktreeId || task.verifyStatus === 'running')) {
    throw new Error('工作树已失效或验证仍在运行，请刷新变更');
  }
  function finish(changedFiles, releaseWorktree, details = {}) {
    const substate = mode === 'merge' ? 'merged' : mode === 'apply' ? 'applied' : 'pr_opened';
    const reopen = task.roomId && mode !== 'pr';
    const updated = updateThread(task.id, {
      displayState: reopen ? 'ready' : 'settled',
      internalSubstate: reopen ? 'answered' : substate,
      ...(releaseWorktree || reopen ? { worktreeId: '', branchName: '' } : {}),
      ...(reopen ? { baseBranch: '', changedFiles: 0, addedLines: 0, removedLines: 0,
        verifyStatus: 'none', verifySummary: {}, reviewVerdict: '' } : {}),
    });
    const modeLabel = toRoom ? '合回工作空间' : mode === 'merge' ? '合并到分支' : mode === 'apply' ? '应用到工作区' : '推送并创建 PR';
    appendThreadEvent(task.id, {
      kind: 'system_notice',
      content: details.targetBranch ? `已合入 ${details.targetBranch}，变更 ${changedFiles} 个文件`
        : `已完成交付（${modeLabel}，变更 ${changedFiles} 个文件）${details.branchName ? ` · ${details.branchName}` : ''}`,
      payload: { deliveryMode: mode, changedFiles, ...details, ...roomReceipt },
      resolved: true,
    });
    if (!details.prTitle) releaseWorktreePort(task.id);
    if (!options.validate && !toRoom) setProjectDefaultDelivery(task.workspace, mode);
    return { ok: true, mode, changedFiles, thread: updated, ...details };
  }

  if (options.validate) await options.validate();
  if (!task.worktreeId && options.validate) throw new Error('集成工作树已失效，未合并');
  if (!task.worktreeId) return finish(0, false);

  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) throw new Error('找不到任务工作树，请检查变更后再交付');

  if (mode === 'apply') {
    const reviewed = toRoom ? await checkedSnapshot(task, expectedRevision, options) : null;
    if (toRoom && !hasUsableThreadResult(getThread(task.id))) throw new Error('请先处理成员执行或验证问题');
    const applied = await applyManagedWorktree(record.id, reviewed ? { ...options, expectedPatch: reviewed.patch } : options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    if (toRoom) await refreshRoomWorktreeStats(task, options);
    return finish(applied.changedFiles || 0, true);
  }

  const finalMessage = String(commitMessage || '').trim() || `feat(team): #${task.seqNo} ${task.title}`;
  const detail = guarded
    ? await checkedSnapshot(task, expectedRevision, options)
    : await inspectManagedWorktree(record.id, options);
  if (detail.inspectionError) throw new Error(detail.inspectionError);
  if (guarded && !hasUsableThreadResult(getThread(task.id))) {
    throw new Error('请先处理执行、验证或审查发现的问题，再合入此项');
  }
  if (!detail.changed) {
    if (options.validate) throw new Error('集成变更已失效，未合并');
    await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
    await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    return finish(0, true);
  }

  if (mode === 'merge') {
    const root = record.repositoryRoot;
    const taskFiles = (detail.files || []).map((f) => f.path).filter(Boolean);
    const branchName = record.branchName || task.branchName;
    if (branchName && !options.validate) await commitWorktreeChanges(record.path, finalMessage);
    // Pin a commit, not a moving branch. Hooks or a concurrent editor can
    // change what was actually committed after the initial snapshot check.
    let candidate = options.candidate || branchName;
    if (guarded) {
      candidate = (await git(record.path, ['rev-parse', 'HEAD'])).trim();
      const patch = await git(record.path, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-color', '--no-renames',
        record.baseCommit + '^{tree}', candidate + '^{tree}']);
      if (await manualRevision(task, record, patch) !== expectedRevision) {
        throw new Error('待合入的提交与验收版本不一致，请重新查看变更');
      }
    }
    if ((await git(root, ['ls-files', '-u'])).length) throw new Error('请先解决主工作区的冲突');

    // Keep both halves of partially staged files together. Unrelated unstaged
    // files must stay on disk, including during a failed squash.
    const staged = (await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z'])).split('\0').filter(Boolean);
    const dirty = taskFiles.length
      ? await git(root, ['--literal-pathspecs', 'status', '--porcelain', '-z', '--no-renames', '-uall', '--', ...taskFiles])
      : '';
    const paths = [...new Set([...staged, ...dirty.split('\0').filter(Boolean).map(entry => entry.slice(3))])];
    const stashHead = async () => (await git(root, ['rev-parse', '--verify', 'refs/stash'], { allowFailure: true })).trim();
    let stashId = '';
    let stashPopConflict = false;
    let squashStarted = false;
    let autoCleanupWorktree = true;
    let changedFiles = detail.changedFiles || 0;
    if (options.validate && paths.length) throw new Error('主工作区已有改动，已取消自动合并');
    if (paths.length) {
      const before = await stashHead();
      await git(root, ['--literal-pathspecs', 'stash', 'push', '--include-untracked', '-m', `pi-studio-auto-stash-t${task.seqNo}`, '--', ...paths]);
      stashId = await stashHead();
      if (!stashId || stashId === before) throw new Error('无法暂存主工作区改动，已停止合并');
    }

    try {
      if (!branchName) {
        const applied = await applyManagedWorktree(record.id, options);
        changedFiles = applied.changedFiles || 0;
        if (taskFiles.length) {
          await git(root, ['--literal-pathspecs', 'add', '--', ...taskFiles]);
          await git(root, [
            '-c', 'user.name=Weave Team',
            '-c', 'user.email=team@pi-studio.local',
            'commit', '-m', finalMessage,
          ]);
        }
      } else {
        try {
          if (options.validate) await options.validate();
          if (guarded) {
            await checkedSnapshot(task, expectedRevision, options);
            if (!hasUsableThreadResult(getThread(task.id))) throw new Error('验收状态已变化，请重新查看变更');
          }
          await git(root, ['merge', '--squash', ...(options.validate || guarded ? ['--no-overwrite-ignore'] : []), candidate]);
          squashStarted = true;
        } catch (error) {
          const conflicts = (await git(record.repositoryRoot, ['diff', '--name-only', '-z', '--diff-filter=U']))
            .split('\0')
            .filter(Boolean);
          if (!conflicts.length) throw error;
          squashStarted = true;
          await resolveSquashConflicts(root, conflicts, resolvedFiles, conflictStrategy);
        }
        if (options.validate) {
          // Do not commit or reset an index changed concurrently by another writer.
          squashStarted = false;
          const [index, reviewed, head, branch] = await Promise.all([
            git(root, ['write-tree']), git(root, ['rev-parse', options.candidate + '^{tree}']),
            git(root, ['rev-parse', 'HEAD']), git(root, ['symbolic-ref', '--short', 'HEAD']),
          ]);
          if (index !== reviewed || head.trim() !== record.baseCommit || branch.trim() !== options.targetBranch) {
            throw new Error('待提交内容或目标分支已变化，请检查主工作区暂存区');
          }
          squashStarted = true;
        }
        const stagedAfterSquash = (await git(record.repositoryRoot, ['diff', '--cached', '--name-only'])).trim();
        if (stagedAfterSquash) {
          await git(record.repositoryRoot, [
            '-c', 'user.name=Weave Team',
            '-c', 'user.email=team@pi-studio.local',
            'commit',
            '-m', finalMessage,
          ]);
        }
        squashStarted = false;
        if (resolvingRoom && guarded && stagedAfterSquash && !resolvedFiles) {
          roomReceipt = await roomMergeReceipt(task, record, taskFiles, expectedRevision, candidate).catch(() => undefined);
        }
        try {
          autoCleanupWorktree = getTeamSettings().autoCleanupWorktreeOnDelivery !== false;
        } catch {
          autoCleanupWorktree = true;
        }
        if (guarded && autoCleanupWorktree) {
          autoCleanupWorktree = (await git(record.path, ['rev-parse', 'HEAD'])).trim() === candidate
            && !(await git(record.path, ['status', '--porcelain', '-uall'])).length;
        }
        if (autoCleanupWorktree) {
          await discardManagedWorktree(record.id, { force: true, missingOk: true }, options);
          await deleteLocalBranch(record.repositoryRoot, branchName);
        }
      }
    } catch (error) {
      if (squashStarted) await git(root, ['reset', '--merge']);
      throw error;
    } finally {
      if (stashId) {
        try {
          if (await stashHead() !== stashId) throw new Error('stash 已变化');
          await git(root, ['stash', 'pop', '--index']);
        } catch {
          stashPopConflict = true;
          appendThreadEvent(task.id, {
            kind: 'system_notice', resolved: true,
            content: `主工作区改动未能自动恢复，请检查 git stash list 中的 pi-studio-auto-stash-t${task.seqNo}。`,
          });
        }
      }
    }
    return finish(changedFiles, autoCleanupWorktree, {
      branchName, ...(resolvingRoom && { targetBranch: task.baseBranch }), autoStashed: !!stashId, stashPopConflict,
    });
  }

  if (mode === 'pr') {
    const branchName = record.branchName || task.branchName;
    if (!branchName) throw new Error('当前工作树未绑定特性分支，无法推送 PR');
    await commitWorktreeChanges(record.path, finalMessage);
    await git(record.path, ['push', '-u', 'origin', branchName]);
    const prTitle = `#${task.seqNo} ${task.title}`;
    const prBody = [
      `## 任务说明`,
      task.description || task.title,
      ...(task.acceptanceCriteria ? ['', '## 验收标准', task.acceptanceCriteria] : []),
      '',
      `## 变更概览`,
      `- 分支：\`${branchName}\``,
      `- 变更文件：${detail.changedFiles || 0} 个（+${detail.totalAdded || 0} / -${detail.totalRemoved || 0}）`,
    ].join('\n');
    return finish(detail.changedFiles || 0, false, { branchName, prTitle, prBody });
  }

  throw new Error('不支持的交付方式');
}

/**
 * Inspect 3-way merge conflicts between the current main branch (`HEAD`) and a
 * task's isolated branch completely in Git's object store (`git merge-tree --write-tree`)
 * without touching any files in the working tree (zero file-watcher reloads).
 */
async function inspectThreadMergeConflicts(threadId, options = {}) {
  const task = getThread(threadId);
  if (task?.roomId && task.parentThreadId) throw new Error('成员改动只能合回工作空间');
  return mutateRoomTree(task, options, () => inspectConflicts(task, options));
}

async function inspectConflicts(task, options) {
  if (isManualPlan(task?.parentThreadId)) throw new Error('请到整组验收查看集成冲突。');
  if (!task) throw new Error('线程不存在');
  if (options.expectedRevision !== undefined) await checkedSnapshot(task, options.expectedRevision, options);
  if (!task.worktreeId) {
    return { threadId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const database = options.database || getStudioDatabase();
  const record = database.getManagedWorktree(task.worktreeId);
  if (!record) {
    return { threadId: task.id, branchName: task.branchName || '', baseBranch: task.baseBranch || '', conflicts: [] };
  }
  const branchName = record.branchName || task.branchName;
  const baseBranch = await currentBranchName(record.repositoryRoot) || task.baseBranch || 'HEAD';
  if (!branchName) {
    return { threadId: task.id, branchName: '', baseBranch, conflicts: [] };
  }

  // Ensure any latest worktree edits are committed on the thread branch so merge-tree sees them.
  const finalMessage = `feat(team): #${task.seqNo} ${task.title}`;
  await commitWorktreeChanges(record.path, finalMessage);

  let byFile;
  try {
    await execFileAsync('git', [
      '-C', record.repositoryRoot, 'merge-tree', '--write-tree', '-z', '--no-messages', 'HEAD', branchName,
    ], conflictGitOptions);
    return { threadId: task.id, branchName, baseBranch, conflicts: [] };
  } catch (error) {
    // Only status 1 is a conflict. The first NUL-terminated field is the resulting tree ID.
    if (error.code !== 1) throw new Error(error.stderr?.toString().trim() || '无法检查 Git 合并冲突');
    const separator = error.stdout.indexOf(0);
    if (separator > 0) byFile = conflictStages(error.stdout.subarray(separator + 1));
    if (!byFile?.size) throw new Error('无法确定 Git 合并冲突的文件，请使用 Git 处理冲突。');
  }

  const conflicts = [];
  for (const [filePath, stages] of byFile) {
    const [baseContent, oursContent, theirsContent] = await readConflictText(record.repositoryRoot, filePath, stages);
    conflicts.push({
      filePath,
      kind: !stages[2] ? 'deleted_by_us' : !stages[3] ? 'deleted_by_them' : stages[1] ? 'both_modified' : 'both_added',
      oursLabel: `当前分支 (${baseBranch})`,
      theirsLabel: `线程 #${task.seqNo} (${branchName})`,
      baseContent,
      oursContent,
      theirsContent,
    });
  }

  return {
    threadId: task.id,
    branchName,
    baseBranch,
    conflicts,
  };
}

async function discardThreadWorktree(threadId, { force = false, markSettled = false } = {}, options = {}) {
  const task = getThread(threadId);
  if (!task) throw new Error('线程不存在');
  return mutateRoomTree(task, options, () => discardOwnedTree(task, force, markSettled, options), { discard: true });
}

async function discardOwnedTree(task, force, markSettled, options) {
  const database = options.database || getStudioDatabase();
  const record = task.worktreeId ? database.getManagedWorktree(task.worktreeId) : null;
  if (task.worktreeId) {
    if (require('./team-delivery-batch.cjs').origin(task) &&
        (task.worktreeId !== 'team-thread-' + task.id || (record && record.branchName !== task.branchName))) {
      throw new Error('自动交付工作树归属已变化，请核对原任务。');
    }
    await discardManagedWorktree(task.worktreeId, { force, missingOk: true }, options);
    if (record) {
      await deleteLocalBranch(record.repositoryRoot, record.branchName || task.branchName);
    }
  }
  releaseWorktreePort(task.id);
  const updated = updateThread(task.id, {
    worktreeId: '',
    branchName: '',
    ...(task.roomId ? { baseBranch: '', changedFiles: 0, addedLines: 0, removedLines: 0 } : {}),
    ...(markSettled ? { displayState: 'settled', internalSubstate: 'discarded' } : {}),
  });
  return { ok: true, thread: updated };
}

module.exports = {
  assertRoomCommandAllowed,
  roomCommandRunning,
  allocateWorktreePort,
  releaseWorktreePort,
  execShellCommand,
  checkedSnapshot,
  cleanupGroupSource,
  deliverThreadWorktree,
  discardThreadWorktree,
  finalizeThreadWorktree,
  getAllocatedWorktreePort,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  inspectThreadRuntimeLocation,
  prepareThreadWorktree,
  refreshRoomWorktreeStats,
  recoverInterruptedVerifications,
  readWorktreeSetupStatus,
  resolveThreadExecutionCwd,
  runThreadVerification,
  runThreadWorktreeCommand,
  trustWorktreeSetupConfig,
  withRepositoryDelivery,
};
