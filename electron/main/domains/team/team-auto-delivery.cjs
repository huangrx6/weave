'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot, getTeamSettings } = require('./team-store.cjs');
const { getThread, getThreadEvent, listThreadEvents, appendThreadEvent, updateThread, updateThreadEvent } = require('./team-thread-store.cjs');
const {
  runThreadVerification, discardThreadWorktree, deliverThreadWorktree,
  inspectThreadDiff, withRepositoryDelivery,
} = require('./team-worktree.cjs');
const { git, commitWorktreeChanges } = require('./team-git.cjs');

const { eligible, resolveRoles, target, assertScope, cleanRoomTree } = require('./team-delivery-authorization.cjs');
const batches = require('./team-delivery-batch.cjs');
const rework = require('./team-delivery-rework.cjs');
const { publishFastForward, protectUntrackedPaths } = require('./team-delivery-git.cjs');

async function startAutomation(workspace, input) {
  return { ...resolveRoles(workspace, input), ...await target(workspace) };
}

function planningPrompt(config, workspace) {
  const roster = config.workers.map(id => getTeamBot(id, workspace)).filter(eligible).map(b => ({ name: b.name, botPresetId: b.id, role: b.roleKind, description: b.description }));
  return [
    '本轮是自动交付的只读规划阶段。禁止自己改文件或操作 Git 工作树，不要等待批准。',
    '只输出一个 ```pi-dag 围栏 JSON，格式 {"summary":"…","nodes":[{"key":"…","title":"…","description":"…","assigneeName":"…","dependsOnKeys":[],"inputKeys":[]}]}。',
    '用户若要求只派一项实现任务，只安排一个 worker 节点，由该成员自己核查实现和测试，不要额外安排分析节点。',
    '最多 12 项，至少一项实现。仅安排前期分析和实现。分析交给 researcher，实现交给 worker。按用户需求拆解并行任务，同一名称可以承担多个独立任务。每项只在自己的独立工作树操作，描述中写明验收标准和对应测试。',
    '逐项填写 botPresetId，assigneeName 必须逐字使用以下名单中的真实名称，不允许别名或引擎覆盖。系统会另行安排你处理冲突、独立审查及测试合并，不要为这些阶段建节点。',
    JSON.stringify(roster),
  ].join('\n');
}

// Reject executable overrides before the normal plan projection drops unknown fields.
function validateBatchPlan(nodes) {
  const fields = new Set(['key', 'title', 'description', 'acceptanceCriteria', 'assigneeName', 'botPresetId',
    'dependsOnKeys', 'inputKeys', 'writePaths', 'isolation']);
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 12 || nodes.some(n => !n ||
      typeof n.key !== 'string' || !n.key.trim() || Object.keys(n).some(k => !fields.has(k)) ||
      (n.isolation !== undefined && n.isolation !== 'worktree'))) {
    throw new Error('自动计划仅允许 1 至 12 项独立任务，不可覆盖引擎、模型、位置或隔离设置。');
  }
}

function automaticNodes(parent, config, nodes) {
  batches.assertAuthorized(config);
  const workers = config.workers.map(id => getTeamBot(id, parent.workspace)).filter(eligible);
  let implementations = 0;
  const assigned = nodes.map(n => {
    const matches = workers.filter(b => b.name === n.assigneeName && (!n.botPresetId || n.botPresetId === b.id));
    if (matches.length !== 1 || n.engineId || n.model || n.isolation === 'workspace') throw new Error('自动分配失败，请检查计划中的执行者及隔离设置');
    const bot = matches[0];
    if (config.batchId) {
      assertScope(config.scope, n.writePaths || []);
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(n.key) || (bot.roleKind === 'researcher' && n.writePaths?.length)
          || n.inputKeys.some(path => !n.dependsOnKeys.includes(path.split('.')[0]))) {
        throw new Error('任务键、只读分工或依赖输入不符合本批授权。');
      }
    }
    if (bot.roleKind === 'worker') implementations++;
    else if (bot.roleKind !== 'researcher') throw new Error('Bot 分工已变化');
    return { ...n, isolation: 'worktree', botPresetId: bot.id };
  });
  if (assigned.some(n => n.key === 'weave-integration')) throw new Error('集成节点由系统创建，请勿重复安排');
  if (!implementations || assigned.length > 12) throw new Error('自动计划需要实现任务，子任务最多 12 项');
  const keys = assigned.map(n => n.key);
  return [...assigned, {
    key: 'weave-integration', title: '集成与交付验收', botPresetId: parent.botPresetId, isolation: 'worktree',
    description: parent.description, assigneeName: getTeamBot(parent.botPresetId, parent.workspace).name, dependsOnKeys: keys, inputKeys: keys,
  }];
}

function notice(thread, content, plan, delivery) {
  appendThreadEvent(thread.id, {
    kind: 'system_notice', content, resolved: true,
    payload: { answerEventId: plan.payload.answerEventId, planEventId: plan.id, ...(delivery ? { delivery } : {}) },
  });
}

function automationForChild(thread) {
  if (!thread.parentThreadId) return null;
  const plan = listThreadEvents(thread.parentThreadId).find(e => e.kind === 'plan_proposal' && e.resolved &&
    e.payload.automation && e.payload.createdThreadIds.includes(thread.id));
  if (!plan) return null;
  const ids = plan.payload.createdThreadIds;
  return { plan, config: plan.payload.automation, integration: ids.at(-1) === thread.id, sources: ids.slice(0, -1) };
}

function recordFor(thread, config) {
  const record = getStudioDatabase().getManagedWorktree(thread.worktreeId);
  if (!record || record.id !== 'team-thread-' + thread.id || record.baseCommit !== config.head || record.branchName !== thread.branchName) throw new Error('工作树基线已变化，已暂停自动交付');
  return record;
}

async function returnRejected(thread, automation, result, signal) {
  if (!automation.config.batchId || !automation.config.reworkLimit) return false;
  const tree = recordFor(thread, automation.config);
  const checkpoint = getThreadEvent(automation.plan.id).payload.deliveryCheckpoint;
  const current = await target(tree.path).catch(() => null);
  if (!current || current.head !== checkpoint?.head || current.branch !== tree.branchName) {
    throw new Error('集成工作树已变化，已保留现场，请人工检查。');
  }
  return rework.returnRejected(thread, automation, result, signal);
}

function retryMissingOutput(thread, signal) {
  try {
    const automatic = thread && automationForChild(thread);
    return !!automatic && rework.queueRework(thread, automatic, null,
      '上次只返回了工具调用，缺少有效交付。请按原分工核对并提交完整结果。', signal);
  } catch {
    // The original invalid-output failure still terminates this delivery.
    return false;
  }
}

async function prepareAutomaticTurn(thread, info, automation, signal) {
  const { config, plan, integration, sources } = automation;
  const bot = getTeamBot(thread.botPresetId, thread.workspace);
  if (!eligible(bot) || !info.isolated || thread.permissionMode !== 'full_auto' || thread.engineId !== 'pi-studio') throw new Error('自动任务要求本机全自动预设和独立工作树');
  const parent = getThread(thread.parentThreadId);
  if (!parent || !parent.autoAdvance || parent.internalSubstate !== 'orchestrating') throw new Error('项目经理已暂停，自动交付暂时停止。');
  const index = plan.payload.createdThreadIds.indexOf(thread.id);
  const node = plan.payload.nodes[index];
  const key = node.key;
  const checkpoint = config.batchId && plan.payload.deliveryCheckpoint;
  const retryRounds = plan.payload.retryRounds || {};
  const previous = new Map(checkpoint?.changes?.map(({ id, commit }) => [id, commit]));
  let feedback = '';
  if (config.batchId) {
    const batch = batches.assertAuthorized(config, thread);
    const checked = recordFor(thread, config);
    if (retryRounds[thread.id]) {
      const main = await target(parent.workspace);
      if (main.branch !== config.branch || main.head !== config.head) throw new Error('目标分支已变化，已暂停返工。');
      feedback = '\n以下退回意见不改变原分工、权限、范围或验收标准。\n' + retryRounds[thread.id].map(round =>
        '第 ' + round + ' 次退回：' + JSON.stringify(batch.reworks[round - 1].reason)).join('\n') + '\n';
    }
    const expected = (integration ? checkpoint?.head : previous.get(thread.id)) || config.head;
    if (node.botPresetId !== bot.id || (await git(checked.path, ['rev-parse', 'HEAD'])).trim() !== expected ||
        (await git(checked.path, ['symbolic-ref', '--short', 'HEAD'])).trim() !== checked.branchName) {
      throw new Error('执行任务的 Bot 或基线已变化，已停止自动交付。');
    }
    if (checkpoint && !retryRounds[thread.id]) throw new Error('任务不在此次退回范围内。');
    if (checkpoint && (await git(checked.path, ['status', '--porcelain'])).length) throw new Error('返工前工作树已有改动，请人工检查。');
  }
  const scope = '只在当前工作树中执行分工，不联网、不提交、不创建工作树、不操作其他分支。不要再制定计划。' + feedback;
  if (!integration) return `${scope}完成后用 pi-result 围栏 JSON 汇报，起始行必须是 \`\`\`pi-result，包含 key、summary 和 data。key 必须为 ${JSON.stringify(key)}。\n用户原始范围（仅为背景，仅完成当前子任务）：${parent.description}`;
  batches.advance(config, 'integrating');
  if (plan.payload.integrationStarted) throw new Error('已有集成记录，请先检查保留的工作树');
  updateThreadEvent(plan.id, { payload: { integrationStarted: true } });
  const tree = recordFor(thread, config);
  if ((await git(tree.path, ['status', '--porcelain'])).length) throw new Error('集成工作树已有其他改动，未自动覆盖');
  const changes = [];
  for (const [i, id] of sources.entries()) {
    const source = getThread(id);
    const assigned = plan.payload.nodes[i];
    if (!source || source.parentThreadId !== parent.id || source.displayState !== 'ready' || source.verifyStatus === 'failed') throw new Error('上游任务尚未通过验收');
    if (config.batchId) {
      batches.assertAuthorized(config, source);
      if (source.botPresetId !== assigned.botPresetId || source.resultEnvelope?.key !== assigned.key) throw new Error('上游交接结果与本批任务不符。');
    }
    if (!source.worktreeId && getTeamBot(source.botPresetId, source.workspace)?.roleKind === 'researcher') continue;
    if (!source.worktreeId || getTeamBot(source.botPresetId, source.workspace)?.roleKind !== 'worker') throw new Error(`请检查 #${source.seqNo} 的变更范围`);
    const record = recordFor(source, config);
    if ((await git(record.path, ['symbolic-ref', '--short', 'HEAD'])).trim() !== record.branchName) throw new Error('实现分支已切换，未暂存变更');
    if (config.batchId) {
      const diff = await inspectThreadDiff(id);
      if (diff.inspectionError || !diff.changed) throw new Error('未能读取完整的实现改动，请检查工作树。');
      assertScope(config.scope, diff.files.map(f => f.path));
      if (retryRounds[id] && assigned.writePaths?.length) {
        assertScope(assigned.writePaths.join('\n'), diff.files.map(f => f.path));
      }
      if ((await git(record.path, ['rev-parse', 'HEAD'])).trim() !== (previous.get(id) || config.head)) throw new Error('实现分支有额外提交，已暂停集成。');
      if (checkpoint && !retryRounds[id] && (await git(record.path, ['status', '--porcelain'])).length) {
        throw new Error('未退回的实现分支出现额外修改，已暂停集成。');
      }
    }
    signal.throwIfAborted();
    await commitWorktreeChanges(record.path, `#${source.seqNo} ${source.title}`, signal);
    const commit = (await git(record.path, ['rev-parse', 'HEAD'])).trim();
    if ((await git(record.path, ['rev-parse', record.branchName])).trim() !== commit) throw new Error('实现分支已切换，已暂停集成');
    if (config.batchId) assertScope(config.scope, (await git(record.path,
      ['diff', '--name-only', '--no-renames', '-z', config.head, commit])).split('\0').filter(Boolean));
    changes.push({ id, commit });
  }
  const conflicts = [];
  for (const { id, commit } of changes) {
    signal.throwIfAborted();
    const prior = previous.get(id);
    if (prior === commit) continue;
    // The previous source snapshot was squashed. Replay only the new
    // system-created commit, never the entire branch or a hard reset.
    if (prior && (await git(tree.path, ['rev-parse', commit + '^'])).trim() !== prior) {
      throw new Error('返工分支的基线已变化，已暂停集成。');
    }
    if (prior) await protectUntrackedPaths(tree.path, prior, commit);
    signal.throwIfAborted();
    try {
      if (prior) await git(tree.path, ['cherry-pick', '--no-commit', commit]);
      else await git(tree.path, ['merge', '--squash', '--no-overwrite-ignore', commit]);
      await commitWorktreeChanges(tree.path, `集成 #${getThread(id).seqNo}`, signal);
    } catch (error) {
      const files = (await git(tree.path, ['diff', '--name-only', '-z', '--diff-filter=U'])).split('\0').filter(Boolean);
      if (!files.length || id !== changes.at(-1).id) throw error;
      conflicts.push(...files);
    }
  }
  automation.changes = changes;
  if (config.batchId) {
    const head = (await git(tree.path, ['rev-parse', 'HEAD'])).trim();
    updateThreadEvent(plan.id, { payload: { deliveryCheckpoint: { head, changes } } });
  }
  const status = conflicts.length ? `待解决冲突文件：${JSON.stringify(conflicts)}` : '已自动合并，无文本冲突';
  notice(parent, `已在独立工作树集成 ${changes.length} 个实现分支。${status}`, plan);
  const rejection = config.reworkLimit ? '若验收不通过，保持集成工作树干净，设 data.ready 为 false，在 summary 中写明问题和具体修改意见。data.returnKeys 必须是需退回的原任务键数组，仅可选用：' +
    JSON.stringify(plan.payload.nodes.slice(0, -1).map(({ key, title }) => ({ key, title }))) + '。' : '';
  return `${scope}你是负责集成的 Leader。上游变更已合入当前隔离目录。${status}。检查实际文件，直接编辑冲突文件，保留各方意图与测试，不要重新合并。对照原始需求验收。系统随后自动暂存、运行验证、独立审查并执行本地交付。完成后输出 pi-result 围栏 JSON，key 为 "${key}"，data.ready 为布尔值，只有确认已解决所有冲突且可送审时设为 true。${rejection}`;
}

async function finishIntegration(thread, automation, review, signal) {
  const { config, changes } = automation;
  const parent = getThread(thread.parentThreadId);
  const tree = recordFor(thread, config);
  signal.throwIfAborted();
  await git(tree.path, ['add', '-A']);
  await git(tree.path, ['diff', '--cached', '--check', config.head]);
  await commitWorktreeChanges(tree.path, '解决集成冲突', signal);
  const candidate = (await git(tree.path, ['rev-parse', 'HEAD'])).trim();
  const diff = await inspectThreadDiff(thread.id);
  if (!diff.changed || diff.inspectionError || !diff.patch || diff.patch.length > 24000 || diff.files.some(f => f.binary)) throw new Error('无法完整审查集成变更，请人工验收');
  updateThread(thread.id, { changedFiles: diff.changedFiles, addedLines: diff.totalAdded, removedLines: diff.totalRemoved });
  assertScope(config.scope, diff.files.map(f => f.path));
  const reviewedTree = (await git(tree.path, ['rev-parse', candidate + '^{tree}'])).trim();
  if (config.batchId) {
    const actual = await git(tree.path, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-color', '--no-renames', config.head + '^{tree}', reviewedTree]);
    if (actual !== diff.patch || /[\u0000\ufffd]/.test(actual)) throw new Error('集成提交与可读补丁不一致，请人工验收。');
  }
  batches.advance(config, 'verifying');
  const verified = await runThreadVerification(thread.id, config.trustedVerify ? {} : { command: 'node --test' }, { signal });
  if (!verified.ok || (!config.trustedVerify && !/^(?:ℹ|#)\s+pass [1-9]\d*\s*$/m.test(verified.summary.stdout))) {
    if (verified.ok) updateThread(thread.id, { verifyStatus: 'failed' });
    throw new Error('集成测试失败或没有通过的用例，未合并');
  }
  signal.throwIfAborted();
  notice(parent, '集成测试通过，正在独立审查最终补丁', automation.plan);
  const reviewer = getTeamBot(config.reviewerId, parent.workspace);
  if (!eligible(reviewer) || reviewer.roleKind !== 'reviewer') throw new Error('独立审查预设已变化');
  if ((await git(tree.path, ['status', '--porcelain'])).length || (await git(tree.path, ['rev-parse', 'HEAD'])).trim() !== candidate) {
    throw new Error('验收时集成变更已变化，未送审');
  }
  batches.advance(config, 'reviewing', { candidate }, { deliveryPatch: diff.patch });
  const result = await review(thread.id, { reviewerBotId: reviewer.id, signal, expectedPatch: diff.patch }, tree.path);
  if (result.verdict !== 'approved' || result.blocking) {
    throw new Error(`独立审查未通过：${result.summary}`);
  }
  const validate = async () => {
    signal.throwIfAborted();
    const current = await target(tree.repositoryRoot);
    if (!getThread(parent.id)?.autoAdvance || getThread(parent.id)?.internalSubstate !== 'orchestrating' || current.head !== config.head || current.branch !== config.branch
      || (await git(tree.path, ['rev-parse', 'HEAD'])).trim() !== candidate || (await git(tree.path, ['status', '--porcelain'])).length
      || (await git(tree.path, ['rev-parse', tree.branchName])).trim() !== candidate) throw new Error('目标或送审代码已变化，未自动合入');
    signal.throwIfAborted();
  };
  if (config.batchId) {
    const delivery = await withRepositoryDelivery(tree.repositoryRoot, async () => {
      signal.throwIfAborted();
      batches.assertAuthorized(config, thread);
      const sha = (await git(tree.path, ['-c', 'user.name=Weave Team', '-c', 'user.email=team@pi-studio.local',
        'commit-tree', reviewedTree, '-p', config.head, '-m', parent.title, '-m', 'Weave-Delivery: ' + config.batchId])).trim();
      const receipt = { sha, branch: config.branch, review: result.verdict, summary: result.summary, verified: true,
        files: diff.files.map(f => ({ name: f.path, added: f.added, removed: f.removed })) };
      const proof = { receipt, integrationId: thread.id, requestId: config.requestId, branch: config.branch, head: config.head,
        candidate, planId: automation.plan.id, tree: reviewedTree, preparedSha: sha };
      await cleanRoomTree(getThread(config.roomId), config.head, config.branch);
      for (const { id, commit } of changes) {
        const source = getThread(id);
        batches.assertAuthorized(config, source);
        const record = recordFor(source, config);
        const current = await target(record.path);
        if (current.head !== commit || current.branch !== record.branchName || source.displayState !== 'ready') {
          throw new Error('实现分支已变化，已停止合入。');
        }
      }
      if ((await inspectThreadDiff(thread.id)).patch !== diff.patch ||
          (await git(tree.path, ['symbolic-ref', '--short', 'HEAD'])).trim() !== tree.branchName) {
        throw new Error('送审补丁或分支已变化，已停止合入。');
      }
      await validate();
      batches.assertAuthorized(config, getThread(thread.id));
      const published = await batches.publish(config, proof, () => publishFastForward(tree.repositoryRoot, proof, () => {
        const final = getThread(thread.id);
        batches.assertAuthorized(config, final, true);
        if (final.verifyStatus !== 'passed' || final.reviewVerdict !== 'approved') throw new Error('本批验证或审查结果已变化。');
      }));
      if (!published.receipt) throw new Error(published.reason || '无法核对合入结果。');
      return receipt;
    });
    notice(parent, reviewer.name + ' 审查通过，已合入 ' + config.branch + '（' + delivery.sha.slice(0, 10) + '）。', automation.plan, delivery);
    await cleanupDelivered([...changes, { id: thread.id, commit: candidate }], config, parent, automation.plan);
    return;
  }
  await deliverThreadWorktree(thread.id, { mode: 'merge', commitMessage: parent.title }, { validate, candidate, targetBranch: config.branch });
  const head = (await git(tree.repositoryRoot, ['rev-parse', 'HEAD'])).trim();
  const sha = head.slice(0, 10);
  // Compare the delivered tree against the actual starting revision. Branch counts overlap.
  const delivery = { sha, branch: config.branch, review: result.verdict, verified: verified.ok };
  try {
    const stats = await git(tree.repositoryRoot, ['diff', '--numstat', '-z', '--no-renames', config.head, head]);
    const files = stats.split('\0').filter(Boolean).map(row => {
      const [plus, minus, ...name] = row.split('\t');
      return { name: name.join('\t'), added: Number(plus) || 0, removed: Number(minus) || 0 };
    });
    delivery.files = files;
    updateThread(thread.id, {
      changedFiles: files.length, addedLines: files.reduce((sum, f) => sum + f.added, 0),
      removedLines: files.reduce((sum, f) => sum + f.removed, 0),
    });
  } catch { /* A missing statistic must not turn a completed merge into a retry. */ }

  for (const { id, commit } of changes) {
    const source = getThread(id);
    try {
      const record = recordFor(source, config);
      if (source.displayState !== 'ready' || (await git(record.path, ['rev-parse', record.branchName])).trim() !== commit || (await git(record.path, ['status', '--porcelain'])).length ||
        (await git(record.path, ['rev-parse', 'HEAD'])).trim() !== commit) throw new Error('分支已有新改动');
      if (getTeamSettings().autoCleanupWorktreeOnDelivery) await discardThreadWorktree(id);
      updateThread(id, { displayState: 'settled', internalSubstate: 'merged' });
    } catch {
      notice(parent, `#${source.seqNo} 工作树已保留，请检查是否有新变更`, automation.plan);
    }
  }
  notice(parent, `${reviewer.name} 审查通过，已合入 ${config.branch}（${sha}）。${result.summary}`, automation.plan, delivery);
}

async function cleanupDelivered(changes, config, parent, plan) {
  for (const { id, commit } of changes) {
    try {
      const source = getThread(id);
      const record = recordFor(source, config);
      const current = await target(record.path);
      if (current.head !== commit || current.branch !== record.branchName) throw new Error();
      if (getTeamSettings().autoCleanupWorktreeOnDelivery &&
          !(await git(record.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']))) {
        await discardThreadWorktree(id);
      }
      updateThread(id, { displayState: 'settled', internalSubstate: 'merged' });
    } catch {
      notice(parent, '交付成功，已保留工作树，请检查是否有新变更。', plan);
    }
  }
}

module.exports = { validateBatchPlan, startAutomation, planningPrompt, automaticNodes, automationForChild, prepareAutomaticTurn, finishIntegration, returnRejected, retryMissingOutput };
