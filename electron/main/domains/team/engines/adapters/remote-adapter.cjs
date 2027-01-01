'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { remoteRunsBaseDir, STUDIO_MANAGED_DATA_DIR } = require('../../../../core/studio-paths.cjs');
const { getEngineSpec, cliSessionId } = require('../catalog.cjs');
const { buildStreamCliInvocation, createStreamAccumulator } = require('./stream-cli-adapter.cjs');

function remoteError(remoteState, message) {
  return Object.assign(new Error(message), { remoteState });
}

function hostIdentity(host, hosts) {
  const hops = host.jumpHostId ? [host, hosts.getHost(host.jumpHostId)] : [host];
  if (hops.some(hop => !hop?.hostKeyFingerprint || !hop.hostRevision || hop.lastStatus === 'fingerprint_mismatch')) {
    throw remoteError('not_sent', '请先在远程主机设置中核对并信任主机指纹。');
  }
  const endpoints = hops.map(hop => [
    hop.id, hop.hostRevision, hop.host, hop.port, hop.username, hop.hostKeyAlgorithm, hop.hostKeyFingerprint,
  ]);
  return createHash('sha256').update(JSON.stringify(endpoints)).digest('hex');
}

// Resolving an invitation must never open an SSH connection. Return only the
// routing fields used for the preview and the subsequent main-process check.
function resolveRemoteTarget(bot, hosts = require('../../../remote-hosts/index.cjs'), { bound = true } = {}) {
  const spec = getEngineSpec(bot.engineId);
  if (spec.protocol !== 'stream-json' || !spec.locationSupport.includes('remote_ssh') || bot.engineLaunchMode === 'terminal') {
    throw remoteError('not_sent', '远程主机仅支持以对话模式运行的流式 CLI，请重新选择引擎或主机');
  }
  if (bot.defaultIsolation === 'worktree') throw remoteError('not_sent', '远程执行不支持本地 Worktree，请明确选择工作区模式');
  if (bound && bot.customEngine?.args?.length) throw remoteError('not_sent', '远程成员不支持自定义 CLI 参数，请先清空附加参数。');
  const host = hosts.getHost(bot.executionHostId);
  if (!host || host.id !== bot.executionHostId || host.id === 'local') {
    throw remoteError('not_sent', 'Bot 绑定的远程主机不存在，请重新选择执行主机');
  }
  if (host.lastStatus === 'fingerprint_mismatch') {
    throw remoteError('not_sent', '请先在远程主机设置中核对并信任主机指纹。');
  }
  const workspaces = hosts.listWorkspaces(host.id) || [];
  const workdir = host.defaultWorkdir || (workspaces.length === 1 && workspaces[0].remotePath);
  if (!workdir || (bound && (!workdir.startsWith('/') || /[\x00-\x1f\x7f]/u.test(workdir)))) {
    throw remoteError('not_sent', '请为远程主机设置明确的默认工作目录（绝对路径）。');
  }
  return {
    hostId: host.id, hostName: host.name, hostRevision: host.hostRevision, workdir,
    ...(bound && { hostIdentity: hostIdentity(host, hosts) }),
    workspaceId: workspaces.find(w => w.remotePath === workdir)?.id,
  };
}

function sameTarget(record, binding) {
  return record?.hostId === binding.hostId && record.hostRevision === binding.hostRevision
    && record.workdir === binding.workdir;
}

// Placement commands are executed by sh -c. Quote each argv element, including
// the executable and the entire user/role prompt, exactly once at this layer.
function shellWord(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}

function pendingError(placement, remote, stopping = false) {
  if (placement?.state === 'exited' || remote?.state === 'output_incomplete') {
    return remoteError('output_incomplete', '远程输出不完整，请检查原主机与运行记录后重新读取。');
  }
  if (stopping || ['stopping', 'stop_unknown'].includes(placement?.state) || remote?.state === 'stop_unknown') {
    return remoteError('stop_unknown', '停止待确认，请检查原派发状态。');
  }
  return remoteError('start_unknown', '启动待确认，请检查原派发状态。');
}

function checkReceipt(placement, remote) {
  if (!placement?.requestKey || (remote && (placement.requestKey !== remote.requestKey || !sameTarget(placement, remote)))) {
    throw pendingError(null, remote);
  }
  return placement;
}

async function startPlacement({ task, bot, prompt, signal, userImages, userFiles }, hosts, spec, sessionId) {
  const remote = task.remote;
  if (task.fileAccess === 'read-only') throw remoteError('not_sent', '远程执行无法保证只读。');
  if (userImages?.length || userFiles?.length || task.attachments?.length || task.files?.length) {
    throw remoteError('not_sent', '远程 CLI 暂不支持图片或本地文件附件。');
  }
  function verifyTarget() {
    const target = resolveRemoteTarget(bot, hosts, { bound: !!remote });
    if (remote && (!remote.requestKey || !sameTarget(target, remote) || target.hostIdentity !== remote.hostIdentity)) {
      throw remoteError('not_sent', '主机或工作目录已变化，请重新绑定后发送。');
    }
    if (signal?.aborted) throw Object.assign(remoteError('not_sent', '已取消，远程任务未发出。'), { code: 'CANCELLED' });
    return target;
  }
  const { hostId, hostRevision, workspaceId, workdir } = verifyTarget();
  const { args } = buildStreamCliInvocation(spec, { bot, prompt, sessionId, isolated: false });
  const binary = bot.customEngine?.binaryPath || spec.binaries[0];
  const piHome = `${remoteRunsBaseDir()}/${STUDIO_MANAGED_DATA_DIR}/pi-cli`;
  const prefix = spec.id === 'pi-cli'
    ? `exec env HOME="${piHome}" PI_CODING_AGENT_DIR="${piHome}/agent" ` : 'exec ';
  let launch;
  try {
    launch = await hosts.launchPlacement({
      hostId, workspaceId, workdir,
      taskTitle: `${spec.name} · #${task.seqNo}`,
      command: prefix + [binary, ...args].map(shellWord).join(' '),
    }, {
      commandSummary: spec.name,
      requestKey: remote?.requestKey,
      expectedHostRevision: hostRevision,
      beforeDispatch() {
        verifyTarget();
        remote?.beforeDispatch?.();
      },
    });
  } catch {
    // Only a missing durable reservation proves a preflight error. Do not
    // forward transport exceptions, which can include the entire shell command.
    if (!remote || !hosts.getPlacement || hosts.getPlacement(remote.requestKey)) throw pendingError(null, remote);
    throw remoteError('not_sent', '远程任务未发出，请检查连接和目录后重试。');
  }
  if (!launch?.ok && !launch?.placement) {
    const reasons = {
      HOST_NOT_FOUND: '远程主机不存在，请重新绑定。',
      FINGERPRINT_MISMATCH: '远程主机指纹不符，请前往远程主机设置核对。',
      FINGERPRINT_UNTRUSTED: '请先在远程主机设置中核对并信任指纹。',
      WORKDIR_UNAVAILABLE: '远程目录不存在或无法访问，请核对工作目录。',
      WORKTREE_STALE_BASE: '远程目录落后上游，请先同步分支。',
      OWNER_FENCED: '远程主机由其他设备管理，请查看主机记录。',
      TARGET_CHANGED: '主机、目录或 Bot 已变化，请重新确认执行位置。',
      CANCELLED: '已取消，远程任务未发出。',
    };
    throw remoteError('not_sent', reasons[launch?.code] || '远程任务未发出，请检查主机连接和权限。');
  }
  return checkReceipt(launch.placement, remote);
}

function verifyOriginalHost(placement, remote, hosts) {
  if (!remote) return;
  try {
    const host = hosts.getHost(remote.hostId);
    if (host?.hostRevision === remote.hostRevision && hostIdentity(host, hosts) === remote.hostIdentity) return;
  } catch { /* An unavailable target cannot settle an outstanding attempt. */ }
  throw pendingError(placement, remote);
}

function recoverPlacement(remote, hosts) {
  // Never resolve a new target or a new CLI invocation for an old attempt.
  // Even after a role rebind, inspection is tied to the original placement.
  const placement = hosts.getPlacement(remote.requestKey);
  if (!placement) {
    if (remote.state && remote.state !== 'dispatching') throw pendingError(null, remote);
    throw remoteError('not_sent', '未建立远程派发记录，任务未发出。');
  }
  checkReceipt(placement, remote);
  // Earlier versions allowed an identity edit during a pending dispatch.
  // A local terminal decision on the original record needs no SSH access.
  if (!['failed', 'abandoned', 'fenced', 'stopped'].includes(placement.state)) {
    verifyOriginalHost(placement, remote, hosts);
  }
  return placement;
}

async function awaitExit(placement, { task: { remote }, signal }, hosts) {
  const key = placement.requestKey;
  let attached = false;
  const detached = () => signal?.aborted && signal.reason === 'detach';
  const stopping = () => remote?.stop || (signal?.aborted && !detached());
  while (['start_unknown', 'accepted', 'running', 'stopping', 'stop_unknown'].includes(placement.state)) {
    if (detached()) throw pendingError(placement, remote);
    verifyOriginalHost(placement, remote, hosts);
    const stop = stopping() && ['accepted', 'running'].includes(placement.state);
    let result;
    try {
      result = stop ? await hosts.stopPlacement(key) : await hosts.reconcilePlacement(key);
    } catch {
      throw pendingError(placement, remote, stopping());
    }
    if (stop && !remote && signal?.aborted) signal.throwIfAborted();
    if (!result?.ok || !result.placement) throw pendingError(placement, remote, stopping());
    placement = remote ? checkReceipt(result.placement, remote) : result.placement;
    if (['start_unknown', 'stop_unknown', 'stopping'].includes(placement.state) ||
        (stop && ['accepted', 'running'].includes(placement.state))) {
      throw pendingError(placement, remote, stopping());
    }
    if (placement.state === 'running' && !attached && !detached() && !stopping()) {
      attached = true;
      remote?.onRunning?.();
    }
    if (['accepted', 'running'].includes(placement.state) && !stopping() && !detached()) {
      try {
        await delay(1500, undefined, { signal });
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    }
  }
  if (placement.state === 'stopped') throw remoteError('stopped', '远程任务已停止。');
  if (placement.neverSentAt) throw remoteError('not_sent', '已确认远程任务未启动，请手动发送。');
  if (['failed', 'abandoned', 'fenced'].includes(placement.state)) {
    throw remoteError('failed', `远程任务未正常完成（${placement.state}），请查看主机记录。`);
  }
  if (placement.state !== 'exited') throw pendingError(placement, remote, stopping());
  verifyOriginalHost(placement, remote, hosts);
}

async function executeRemoteHostTask(input, hosts = require('../../../remote-hosts/index.cjs')) {
  const { task, bot, prompt, reportUsage } = input;
  const spec = getEngineSpec(bot.engineId);
  let sessionId = '';
  try {
    sessionId = cliSessionId(spec, task.resetSession ? '' : task.engineSessionId);
  } catch {
    if (!task.remote?.recover) throw remoteError('not_sent', 'CLI 会话标识无效，请开启新的上下文。');
  }
  const placement = task.remote?.recover
    ? recoverPlacement(task.remote, hosts)
    : await startPlacement(input, hosts, spec, sessionId);
  await awaitExit(placement, input, hosts);
  let output;
  // Keep partial answers private to this attempt. Only commit them after
  // receiving the full authenticated log and a clean SSH exit.
  const acc = createStreamAccumulator(prompt, spec.id, task);
  try {
    output = await hosts.readPlacementOutput(placement.requestKey, acc.ingestLine);
  } catch (error) {
    if (error?.code === 'OUTPUT_LIMIT') {
      throw remoteError('output_incomplete', '远程日志或单条记录超过安全读取上限，请在原主机核对完整结果。');
    }
    if (error?.code === 'RECEIPT_MISMATCH') {
      throw remoteError('output_incomplete', '回执与原派发不符，未采用返回内容。请核对主机记录。');
    }
    throw remoteError('output_incomplete', '读取远程输出时连接中断，请重新读取。');
  }
  if (!output?.ok || output.truncated || (!output.streamed && typeof output.stdout !== 'string')) {
    throw remoteError('output_incomplete', '远程输出不完整，可能已截断或原记录无法核实，请重新读取。');
  }
  if (!output.streamed) for (const line of output.stdout.split(/\r?\n/)) acc.ingestLine(line);
  const transcript = acc.buildTranscript();
  const answered = transcript.some(m => m.role === 'assistant' && !m.progressOnly
    && m.content.some(b => b.type === 'text' && b.text.trim()));
  if (!acc.state.terminalError && !answered) {
    throw remoteError('output_incomplete', '远程 CLI 未返回有效回答，请核对主机日志后重新读取。');
  }
  reportUsage?.(acc.readUsage(), acc.state.terminalError ? 'failed' : 'done', 'stream-json', acc.usageSnapshot?.());
  if (acc.state.terminalError) throw remoteError('failed', '远程 CLI 未返回有效回答，请查看主机日志。');
  // Never let a CLI substitute a directory-wide "latest" session on a later
  // turn. A valid answer can still be shown if the CLI gave no usable ID.
  let engineSessionId = '';
  try { engineSessionId = cliSessionId(spec, acc.state.sessionId || sessionId); } catch { /* New context on the next turn. */ }
  return {
    conversationId: '', engineSessionId,
    status: 'completed', summary: acc.summary(), tokens: acc.state.tokens,
    costUsd: acc.state.costUsd, transcript,
  };
}

module.exports = { executeRemoteHostTask, resolveRemoteTarget };
