'use strict';

const { createHash } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { roleBindingIssue, safeWorktreePath } = require('../subagents/index.cjs');
const { getTeamBot, getTeamSettings, listTeamBots } = require('./team-store.cjs');
const { getThread, getThreadEvent, latestTurnEvent, listChildThreads } = require('./team-thread-store.cjs');
const { hasOpenTasks } = require('./team-room-board.cjs');
const { groupBusy } = require('./team-group-state.cjs');
const { readWorktreeSetupStatus } = require('./team-worktree.cjs');
const { git, assertNoGitOperation } = require('./team-git.cjs');

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function eligible(bot) {
  return bot && bot.engineId === 'pi-studio' && bot.enginePermissionMode === 'full_auto'
    && (!bot.executionHostId || bot.executionHostId === 'local') && bot.autoAcceptTasks !== false;
}

async function target(workspace) {
  const [ref, head, dirty, directory] = await Promise.all([
    git(workspace, ['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true }),
    git(workspace, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true }),
    git(workspace, ['--no-optional-locks', 'status', '--porcelain', '-uall', '--ignore-submodules=none'])
      .catch(() => { throw new Error('请先在有提交的本地 Git 分支上打开工作空间。'); }),
    git(workspace, ['rev-parse', '--absolute-git-dir'], { allowFailure: true }),
  ]);
  if (!directory.trim() || !ref.startsWith('refs/heads/') || !head.trim() || dirty) {
    throw new Error('自动交付需要有提交且干净的本地分支，请先处理工作区改动。');
  }
  assertNoGitOperation(directory.trim());
  return { branch: ref.trim().slice('refs/heads/'.length), head: head.trim() };
}

function resolveRoles(workspace, input) {
  const leader = getTeamBot(input.botPresetId, workspace);
  if (!eligible(leader) || leader.roleKind !== 'lead' || (input.permissionMode && input.permissionMode !== 'full_auto')
    || (input.engineId && input.engineId !== leader.engineId) || (input.executionHostId && input.executionHostId !== 'local')
    || input.parentThreadId || (input.autoAdvance === false && !input.roomId)) {
    throw new Error('自动交付需要使用本机 Weave 且已开启全自动模式、允许接单的项目经理。');
  }
  const bots = listTeamBots(workspace).filter(eligible);
  const reviewerId = getTeamSettings().defaultReviewerBotId;
  const reviewer = bots.find(b => b.roleKind === 'reviewer' && (!reviewerId || b.id === reviewerId));
  if (!reviewer) throw new Error('自动交付需要本机全自动独立审查 Bot');
  const workers = bots.filter(b => ['worker', 'researcher'].includes(b.roleKind));
  if (!workers.some(b => b.roleKind === 'worker')) throw new Error('缺少允许自动接单的全自动执行者');
  const setup = readWorktreeSetupStatus(workspace, { strict: true });
  if (setup.parseError) throw new Error('项目工作树配置无法解析，请检查后再试');
  if (setup.config.verifyCommand && !setup.trusted) throw new Error('请先信任项目验收命令');
  const roster = [leader, ...workers, reviewer];
  for (const bot of roster) {
    const issue = roleBindingIssue(bot, workspace);
    if (issue) throw new Error(bot.name + ' · ' + issue.message);
  }
  const roles = roster.map(({ id, name, roleKind, engineModel }) => ({
    id, name, roleKind, model: (id === leader.id && input.model) || engineModel || '',
  }));
  const studio = getStudioDatabase();
  const enabled = studio.listEnabledModels().map(m => m.providerId + '/' + m.modelId);
  const preferred = studio.getSetting('studio.models.defaultModelRef', '');
  const defaultModel = roles.some(r => !r.model) ? (enabled.includes(preferred) ? preferred : enabled[0] || '') : '';
  return {
    roles, defaultModel, reviewerId: reviewer.id, workers: workers.map(b => b.id),
    verifyCommand: setup.config.verifyCommand || 'node --test', trustedVerify: !!setup.config.verifyCommand,
    binding: digest([roster, reviewerId, input.model, input.reasoning, defaultModel, setup.contentHash, setup.trusted]),
  };
}

function normalizeDraft(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(k =>
    !['goal', 'scope', 'acceptanceCriteria', 'materialIds', 'boardHandoff'].includes(k))) throw new Error('本批交付草稿无效。');
  const draft = {};
  for (const key of ['goal', 'scope', 'acceptanceCriteria']) {
    if (typeof input[key] !== 'string' || !input[key].trim() || input[key].length > 8000) {
      throw new Error('请填写目标、修改范围和验收标准，每项不超过 8,000 字。');
    }
    draft[key] = input[key].trim();
  }
  const paths = draft.scope.split('\n').map(p => p.trim().replace(/\/+$/, '')).filter(Boolean);
  if (!paths.length || (paths.includes('.') && paths.length !== 1) || paths.some(p => p !== '.' &&
      (/^[a-z]:/i.test(p) || /[\u0000-\u001f\u007f\\*?[\]]/.test(p) ||
       p.split('/').some(s => !s || ['.', '..', '.git'].includes(s.toLowerCase()))))) {
    throw new Error('修改范围请逐行填写仓库相对路径，不能使用通配符或上级目录。');
  }
  draft.scope = [...new Set(paths)].join('\n');
  const ids = input.materialIds === undefined ? [] : input.materialIds;
  if (!Array.isArray(ids) || ids.length > 32 || ids.some(id => typeof id !== 'string' || !id.trim()) ||
      new Set(ids).size !== ids.length) throw new Error('本批材料无效，请重新选择。');
  if (input.boardHandoff !== undefined) {
    const b = input.boardHandoff;
    if (!b || typeof b !== 'object' || Object.keys(b).length !== 3 ||
        ![b.boardId, b.handoffId, b.digest].every(s => typeof s === 'string' && s.length && s.length <= 256)) {
      throw new Error('画板交接材料无效，请重新预览。');
    }
    draft.boardHandoff = { boardId: b.boardId, handoffId: b.handoffId, digest: b.digest };
  }
  return { ...draft, materialIds: [...ids] };
}

function materials(roomId, ids) {
  return ids.map(eventId => {
    const event = getThreadEvent(eventId);
    const text = event?.payload.finalContent ?? event?.content;
    if (event?.kind !== 'agent_turn' || getThread(event.threadId)?.roomId !== roomId || !event.resolved ||
        event.payload.stopped || event.payload.error || event.payload.interrupted || event.payload.cancelled ||
        typeof text !== 'string' || !text.trim()) throw new Error('材料不属于此工作空间或已失效，请重新选择。');
    return { eventId, version: digest([roomId, event.threadId, eventId, text]), text };
  });
}

function promptFor(draft, sources) {
  const prompt = [draft.goal, '允许修改的仓库相对路径\n' + draft.scope, '验收标准\n' + draft.acceptanceCriteria,
    ...sources.map((m, i) => '本批材料 ' + (i + 1) + '\n' + m.text)].join('\n\n');
  if (prompt.length > 32000) throw new Error('目标和材料合计过长，请缩短至 32,000 字以内。');
  return prompt;
}

function assertScope(scope, files) {
  if (!scope || scope === '.') return;
  const paths = scope.split('\n');
  for (const file of files) {
    if (!paths.some(p => file === p || file.startsWith(p + '/'))) throw new Error('超出本批授权的修改范围 · ' + file);
  }
}

function roomReady(roomId, activeBatchId) {
  const root = getThread(roomId);
  if (!root || root.roomId !== roomId || root.parentThreadId || root.displayState === 'settled') {
    throw new Error('请从未归档工作空间的项目经理对话发起交付。');
  }
  if (groupBusy(roomId) || hasOpenTasks(roomId)) throw new Error('请先处理看板上未完成的分工或合回。');
  const members = listChildThreads(roomId);
  // Preview and initial approval still require a quiet room. Rechecks for
  // this exact, already authorized batch may coexist with read-only chat.
  const busy = [root, ...members].some(t => {
    if (t.verifyStatus === 'running') return true;
    if (['ready', 'settled'].includes(t.displayState)) return false;
    if (!activeBatchId || !['queued', 'working', 'failed', 'stopped'].includes(t.internalSubstate)) return true;
    const latest = latestTurnEvent(t.id, t.internalSubstate === 'queued' ? 'user_message' : 'agent_turn');
    return latest?.payload.roomChat !== true || latest.payload.roomChatBatchId !== activeBatchId;
  });
  if (busy || getStudioDatabase().db.prepare(`SELECT 1 FROM weave_team_thread_events e JOIN weave_team_threads t ON t.id=e.thread_id
      WHERE (t.id=? OR t.parent_thread_id=?) AND e.resolved=0 AND (
        e.kind IN ('permission_request','escalation','plan_proposal')
        OR (e.kind='agent_turn' AND (json_extract(e.payload_json,'$.roomChat') IS NOT 1
          OR json_extract(e.payload_json,'$.roomChatBatchId') IS NOT ?))
      ) LIMIT 1`).get(roomId, roomId, activeBatchId || '')) {
    throw new Error('请先处理工作空间未完成的执行、分工或待处理决定。');
  }
  if (members.some(t => t.worktreeId)) throw new Error('请先处理成员独立工作树中待合回的改动。');
  return root;
}

async function cleanRoomTree(root, head, branch) {
  if (!root.worktreeId) return;
  const record = getStudioDatabase().getManagedWorktree(root.worktreeId);
  if (!record || !record.id.startsWith('team-thread-' + root.id + '-') || record.branchName !== root.branchName
      || record.baseCommit !== head || root.baseBranch !== branch) {
    throw new Error('空间工作树的基线已变化，请先检查未交付的改动。');
  }
  const current = await target(safeWorktreePath(record)).catch(() => null);
  if (current?.head !== head || current.branch !== record.branchName) throw new Error('请先处理工作空间的未交付改动。');
  return record;
}

function bindingFor(root, draft, boardReader, batchId) {
  const config = resolveRoles(root.workspace, root);
  const sources = materials(root.id, draft.materialIds);
  if (draft.boardHandoff) {
    const handoff = boardReader?.(batchId);
    if (!handoff || handoff.target.roomId !== root.id || handoff.handoffId !== draft.boardHandoff.handoffId ||
        handoff.digest !== draft.boardHandoff.digest) throw new Error('画板交接材料已失效，请重新选择。');
    handoff.items.forEach((item, i) => sources.push({
      eventId: handoff.handoffId + '/' + i, version: digest(item.ref), text: item.title + '\n' + item.text,
    }));
  }
  const prompt = promptFor(draft, sources);
  const signature = digest([root.id, root.workspace, root.worktreeId, root.branchName, root.baseBranch,
    config.binding, draft, sources.map(m => m.version)]);
  return { config, signature, prompt, sources };
}

async function prepare(roomId, draft, requestId, boardReader) {
  const room = roomReady(roomId);
  const { branch, head } = await target(room.workspace);
  await cleanRoomTree(room, head, branch);
  const root = roomReady(roomId);
  if (root.worktreeId !== room.worktreeId) throw new Error('工作空间已变化，请重新预检。');
  const { config, signature, prompt, sources } = bindingFor(root, draft, boardReader);
  const reworkLimit = Math.min(2, getTeamSettings().maxAutoRelays);
  const latest = getStudioDatabase().db.prepare('SELECT id FROM weave_team_thread_events WHERE thread_id=? ORDER BY rowid DESC LIMIT 1').get(roomId);
  return {
    roomId, draft, prompt, signature, version: digest([signature, branch, head, latest?.id, reworkLimit]),
    preview: { ...draft, requestId, branch, head, reworkLimit, verifyCommand: config.verifyCommand, materials: sources,
      roles: config.roles.map(role => ({ ...role, model: role.model || config.defaultModel })) },
    automation: { ...config, signature, branch, head, roomId, requestId, scope: draft.scope, reworkLimit },
  };
}

module.exports = { eligible, target, resolveRoles, normalizeDraft, assertScope, prepare, roomReady, cleanRoomTree, bindingFor, digest };
