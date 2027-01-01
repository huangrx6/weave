'use strict';

const { BrowserWindow, clipboard, dialog, ipcMain, shell } = require('electron');
const { getWindow } = require('../../core/state.cjs');
const { databasePath } = require('../../core/studio-db.cjs');
const { backgroundProcesses } = require('../terminal/index.cjs');
const { getHarnessProfileById } = require('../../core/app-settings.cjs');
const { exportRoleDocument } = require('./role-documents.cjs');
const { teamMemory, pendingForThread, previewCliMemory } = require('./team-memory.cjs');
const { listRoleSpaces } = require('./team-role-spaces.cjs');
const deliveryBatch = require('./team-delivery-batch.cjs');
const { assertParallelMutationAllowed, inspectParallelOptions, performParallelAction } = require('./team-parallel-options.cjs');
const { memberDetail, isRemoteMember } = require('./team-remote-members.cjs');
const {
  deleteTeamBotTemplate,
  getTeamBot,
  getTeamSettings,
  initializeAgentLibrary,
  listTeamBots,
  listTeamBotTemplates,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  teamBotResources,
} = require('./team-store.cjs');
const {
  deleteBlackboardEntry,
  getThread,
  getThreadAttentionCounts,
  getThreadAttentionSnapshot,
  listBlackboardEntries,
  listChildThreads,
  listThreadEvents,
  listThreads,
  readThreadArtifact,
  resolveRootThreadId,
  setThreadDependencies,
  updateThread,
  upsertBlackboardEntry,
} = require('./team-thread-store.cjs');
const {
  deliverThreadWorktree,
  discardThreadWorktree,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  inspectThreadRuntimeLocation,
  readWorktreeSetupStatus,
  runThreadWorktreeCommand,
  trustWorktreeSetupConfig,
} = require('./team-worktree.cjs');
const {
  approveThreadPlan,
  checkRemoteTurn, rebindRemoteMember,
  addRoomMembers,
  removeRoomMember,
  setRoomLeader,
  editRoomPlan, decideRoomReview,
  archiveThread,
  continueOrchestratorRelay,
  createAndStartThread,
  resolveDefaultEngineId,
  deleteThreadCascade,
  deleteThreadRound,
  dispatchThread,
  emitTeamChange,
  onTeamStateChanged,
  pumpThreadQueue,
  regenerateThreadTitle,
  replyThreadEscalation,
  rerunWorkerFromBlackboard,
  resolveThreadPermission,
  sendThreadMessage,
  checkBoardFollowUp,
  stopThread,
  triggerThreadAutoReview,
  verifyThreadAndResume,
} = require('./team-thread-orchestrator.cjs');
const {
  attachThreadTerminal,
  detachThreadTerminal,
  disposeThreadTerminal,
  hibernateThreadTerminal,
  resizeThreadTerminal,
  startThreadTerminal,
  subscribeThreadTerminalEvents,
  writeThreadTerminal,
} = require('./team-thread-terminal.cjs');
const {
  consumeDraftAnnotations,
  deleteReviewAnnotation,
  listReviewAnnotations,
  resolveReviewAnnotation,
  saveReviewAnnotation,
  saveVisualAnnotation,
} = require('./review-annotations.cjs');
const { buildDecisionMicroDiagrams } = require('./team-decision-diagram.cjs');
const { assertGroupEditable, assertThreadTitleEditable } = require('./team-group-state.cjs');
const { inspectGroup, buildGroup, verifyGroup, reviewGroup, mergeGroup, stopGroupCheck } = require('./team-group-acceptance.cjs');
const { teamThreadImage } = require('./team-thread-images.cjs');
const {
  clearEngineDiscoveryCache,
  localEngineCatalog,
  listExecutionHosts,
  prewarmLocalEngines,
  probeLocalEngineHealth,
  resolveEngineBinary,
} = require('./engines/index.cjs');

let unsubscribeState = null;
let unsubscribeTerminal = null;
let prewarmScheduled = false;
const watchedTerminalOwners = new Set();

function broadcastTeamStateChanged(payload) {
  let badgeCounts = null;
  if (!payload?.streaming && !payload?.reviewProgress) {
    try {
      badgeCounts = getThreadAttentionCounts();
    } catch {
      // DB may not be ready in isolated tests.
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    win.webContents.send('pi:team-state-changed', payload);
    if (badgeCounts) {
      win.webContents.send('pi:attention-badge-changed', badgeCounts);
    }
  }
}

function sendTerminalEventToWindows(event, targetOwnerIds) {
  const targetSet = Array.isArray(targetOwnerIds) ? new Set(targetOwnerIds) : null;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    if (targetSet && !targetSet.has(win.webContents.id)) continue;
    win.webContents.send('pi:team-thread-terminal-event', event);
  }
}

function trackTerminalOwner(sender) {
  if (!sender || typeof sender.id !== 'number') return;
  const ownerId = sender.id;
  if (watchedTerminalOwners.has(ownerId)) return;
  watchedTerminalOwners.add(ownerId);
  sender.once('destroyed', () => {
    watchedTerminalOwners.delete(ownerId);
    detachThreadTerminal(ownerId);
  });
}

function handleTeamThreadCreate(cwd, input = {}) {
  // Prompted runs, remote hosts and automation have their own execution options.
  // Even older renderers creating an empty local workspace must select roles.
  if ((!input.launchMode || input.launchMode === 'direct' || input.launchMode === 'plan') && !input.parentThreadId &&
      (!input.kind || input.kind === 'standalone' || input.kind === 'orchestrator') &&
      (!input.executionHostId || input.executionHostId === 'local') &&
      !String(input.prompt || input.description || '').trim() && input.memberBotIds === undefined) {
    input = { ...input, memberBotIds: [] };
  }
  return createAndStartThread(cwd, input);
}

function roomRoleChoice(choice) {
  if (typeof choice?.botPresetId !== 'string' || !choice.botPresetId.trim() ||
      Object.keys(choice).some(field => !['botPresetId', 'engineId'].includes(field))) {
    throw new Error('请选择已创建的 Bot。');
  }
  return choice;
}

function handleRoomInvitations(roomId, members) {
  if (!Array.isArray(members)) throw new Error('请选择已创建的 Bot。');
  return addRoomMembers(roomId, members.map(roomRoleChoice));
}

function threadRoster(threadId) {
  const children = [], removedMembers = [];
  for (const child of listChildThreads(threadId, { includeRemoved: true })) {
    if (child.internalSubstate === 'removed') removedMembers.push(child);
    else children.push(isRemoteMember(child) ? { ...child, remote: memberDetail(child) } : child);
  }
  return { children, ...(removedMembers.length && { removedMembers }) };
}

function handleTeamBotSave(input) {
  // A picker may have stayed open while an unreferenced profile was
  // removed. Don't introduce a dangling binding from a stale selection.
  if (input?.harnessId && !getHarnessProfileById(input.harnessId)
    && getTeamBot(input.id)?.harnessId !== input.harnessId) {
    throw new Error('所选提示词方案已不存在，请重新选择或改为跟随当前工作区。');
  }
  const bot = saveTeamBot(input);
  emitTeamChange({ kind: 'bot', id: bot.id });
  return bot;
}

async function handleRoomLeaderSelection(roomId, choice) {
  if (choice?.useDefault === true && Object.keys(choice).length === 1) {
    return setRoomLeader(roomId, { engineId: await resolveDefaultEngineId() });
  }
  return setRoomLeader(roomId, roomRoleChoice(choice));
}

function handleTeamThreadUpdate(threadId, patch) {
  const thread = getThread(threadId);
  deliveryBatch.assertEditable(thread);
  if (thread && backgroundProcesses.active(thread.id) && ['isolation', 'executionHostId', 'botPresetId', 'worktreeId']
    .some(key => Object.hasOwn(patch || {}, key) && patch[key] !== thread[key])) {
    throw new Error('请先在摘要中停止后台进程，再更换执行环境。');
  }
  if (typeof patch?.internalSubstate === 'string' && patch.internalSubstate.trim() === 'removed') {
    throw new Error('请从工作空间成员菜单移除成员。');
  }
  if (thread?.roomId) {
    assertGroupEditable(thread);
    if (Object.hasOwn(patch || {}, 'title')) assertThreadTitleEditable(thread);
    if (isRemoteMember(thread)) throw new Error('请在「设置 → Bot」中调整远程执行配置，核对目标后重新绑定。');
    if (Object.keys(patch || {}).some(field => !['title', 'description', 'acceptanceCriteria', 'model', 'reasoning', 'permissionMode'].includes(field))) {
      throw new Error('工作树与成员归属由工作空间管理。');
    }
  }
  if (thread?.groupReview) {
    assertGroupEditable(thread);
    if (Object.keys(patch || {}).some(field => !['title', 'description', 'acceptanceCriteria', 'model', 'reasoning'].includes(field))) {
      throw new Error('计划分工的成员、工作树和验收状态由项目经理统一管理。');
    }
  }
  if (patch?.model !== undefined || patch?.reasoning !== undefined) {
    if (thread && ((patch.model !== undefined && thread.model !== patch.model)
      || (patch.reasoning !== undefined && thread.reasoning !== patch.reasoning))) {
      const running = thread.displayState === 'running' || thread.internalSubstate === 'awaiting_permission';
      // Allow switching model/reasoning mid-run without disturbing the active turn;
      // external CLI sessions are reset immediately when idle, or on settlement if running.
      if (thread.engineId !== 'pi-studio' && !running) {
        patch = { ...patch, engineSessionId: '' };
      }
    }
  }
  const updated = updateThread(threadId, patch || {});
  emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id, meta: true });
  return updated;
}

function handleBlackboardList(threadId, options) {
  const rootId = resolveRootThreadId(threadId);
  if (!rootId) return [];
  if (options === undefined) return listBlackboardEntries(rootId);
  return require('./team-room-board.cjs').roomPlanResults(rootId, options?.planId);
}

// Only legacy threads accept manual edits. The engines publish through the
// store directly, independently of renderer permissions.
function editableBlackboard(threadId) {
  const owner = getThread(resolveRootThreadId(threadId));
  if (!owner) throw new Error('线程不存在');
  if (owner.roomId) throw new Error('工作间的共享产物只读，请向成员提出修改要求。');
  assertGroupEditable(owner);
  return owner;
}

function handleBlackboardUpsert(threadId, input = {}) {
  const { id: rootId, workspace } = editableBlackboard(threadId);
  if (input.producerThreadId && resolveRootThreadId(input.producerThreadId) !== rootId) {
    throw new Error('产物来源不属于当前线程组。');
  }
  const saved = upsertBlackboardEntry(rootId, input);
  emitTeamChange({ workspace, kind: 'blackboard', id: rootId });
  return saved;
}

function handleBlackboardDelete(threadId, entryKey) {
  const { id: rootId, workspace } = editableBlackboard(threadId);
  const result = deleteBlackboardEntry(rootId, entryKey);
  emitTeamChange({ workspace, kind: 'blackboard', id: rootId });
  return result;
}

function assertTeamFrame(event) {
  const win = getWindow();
  if (!win || win.isDestroyed() || !event.sender || event.sender !== win.webContents ||
      event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('请在 Weave 主窗口中处理工作空间分工。');
  }
}

// Keep the approval, task IDs and candidate descriptions. Checkout bindings,
// outstanding operations and evidence belong to the main process.
function publicPlan(event) {
  if (event?.kind !== 'plan_proposal') return event;
  const { groupAcceptance, parallelTrial, ...payload } = event.payload;
  return { ...event, payload };
}

async function handlePlanApproval(event, threadId, eventId, options) {
  assertTeamFrame(event);
  const { boardHandoff } = options;
  if (boardHandoff !== undefined && !['boardId', 'handoffId', 'digest'].every(key =>
    typeof boardHandoff?.[key] === 'string' && boardHandoff[key].trim())) {
    throw new Error('画板交接来源不完整，请重新预览。');
  }
  const readHandoff = boardHandoff === undefined ? undefined : require('../board/index.cjs').bindBoardDelivery(event, {
    boardId: boardHandoff.boardId, handoffId: boardHandoff.handoffId, digest: boardHandoff.digest, roomId: threadId,
  });
  const approved = await approveThreadPlan(threadId, eventId, options, null, readHandoff);
  assertTeamFrame(event);
  return { event: publicPlan(approved.event), threads: approved.threads };
}

function parallelRequest(input) {
  const { kind, roomId, batchId, operationId, candidateId, revision, checked } = input || {};
  const id = value => typeof value === 'string' && value.length <= 256 && value.trim().length > 0;
  const valid = fields => Object.keys(input).every(key => fields.includes(key));
  const scope = ['kind', 'roomId', 'batchId'];
  if (id(roomId) && id(batchId)) {
    if (kind === 'inspect' && valid(scope)) return { roomId, batchId };
    if (kind === 'decline' && id(operationId) && id(revision) && valid([...scope, 'operationId', 'revision'])) {
      return { kind, roomId, batchId, operationId, revision };
    }
    const fields = [...scope, 'operationId', 'candidateId', 'revision'];
    if (['inspect', 'verify', 'accept', 'apply', 'clean'].includes(kind) && id(operationId) && id(revision) &&
        (candidateId === 'A' || candidateId === 'B')) {
      const action = { kind, roomId, batchId, operationId, candidateId, revision };
      if (kind !== 'accept' && valid(fields)) return action;
      if (kind === 'accept' && valid([...fields, 'checked']) && Array.isArray(checked) && checked.length &&
          checked.every(item => typeof item === 'string')) return { ...action, checked };
    }
  }
  throw new Error('请核对并行试做的批次、候选版本和操作标识。');
}

async function handleParallelOptions(event, input) {
  assertTeamFrame(event);
  const action = parallelRequest(input);
  const { roomId, batchId } = action;
  const root = getThread(roomId);
  if (!root || root.roomId !== roomId || root.id !== roomId) throw new Error('请回到原工作空间查看本批分工。');
  try {
    const result = await (action.kind ? performParallelAction(action) : inspectParallelOptions(action));
    assertTeamFrame(event);
    if (result.roomId !== roomId || result.batchId !== batchId) throw new Error();
    return result;
  } catch (cause) {
    // Native Git errors can include absolute worktree locations and command output.
    if (cause?.code === 'PARALLEL_OPTIONS') throw new Error(cause.message);
    throw new Error('未能确认并行试做结果，请刷新任务看板并核对原任务和操作回执。');
  } finally {
    // Receipt reconciliation can complete an interrupted decision. A plain read
    // must never trigger another board refresh.
    if (action.kind) emitTeamChange({ workspace: root.workspace, kind: 'thread', id: roomId, meta: true });
  }
}

function registerTeamIpc() {
  initializeAgentLibrary();
  if (!unsubscribeState) {
    unsubscribeState = onTeamStateChanged(broadcastTeamStateChanged);
  }
  if (!unsubscribeTerminal) {
    unsubscribeTerminal = subscribeThreadTerminalEvents(sendTerminalEventToWindows);
  }
  if (!prewarmScheduled) {
    prewarmScheduled = true;
    const timer = setTimeout(() => prewarmLocalEngines(), 1_200);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // ---- v2.0 Threads & Fleet Tree ----
  ipcMain.handle('pi:team-threads-list', (_event, cwd, options) => deliveryBatch.navigationThreads(listThreads(cwd, options || {})));
  ipcMain.handle('pi:team-thread-get', async (_event, threadId) => {
    const initial = getThread(threadId);
    if (!initial) return null;
    // A detail read must not detach a missing tree. The next refresh would
    // otherwise mistake a temporarily unavailable directory for a new thread.
    const location = initial.internalSubstate === 'removed' || isRemoteMember(initial)
      ? null : await inspectThreadRuntimeLocation(initial).catch(() => null);
    const thread = initial.parentThreadId && initial.roomId ? getThread(threadId) : initial;
    if (!thread) return null;
    const removed = thread.internalSubstate === 'removed';
    const rootId = resolveRootThreadId(thread.id);
    const board = require('./team-room-board.cjs');
    const roomBoard = thread.roomId && board.roomBoard(thread.roomId);
    const events = listThreadEvents(thread.id).map(publicPlan);
    const memoryPending = pendingForThread(thread);
    const deliveryBatches = [];
    const origin = deliveryBatch.origin(thread);
    for (const event of events) {
      if (roomBoard?.review?.eventId === event.id) event.payload.roomReview = roomBoard.review;
      if (event.payload.deliveryBatch) {
        deliveryBatches.push(deliveryBatch.project(event.payload.deliveryBatch));
        event.payload = { batchId: event.id };
      }
      if (event.payload.automation?.batchId) event.payload.automation = true;
    }
    return {
      thread,
      runtimeLocation: removed ? null : location,
      ...(deliveryBatches.length && { deliveryBatches: deliveryBatches.reverse() }),
      ...(origin && { deliveryOrigin: { roomId: origin.roomId, batchId: origin.batchId } }),
      ...(!removed && isRemoteMember(thread) && { remote: memberDetail(thread) }),
      events: board.projectRoomAssignments(thread, events, roomBoard),
      ...(memoryPending.length && { memoryPending }),
      ...threadRoster(thread.id),
      ...(thread.roomId && { roomBoard }),
      blackboard: rootId ? listBlackboardEntries(rootId) : [],
      defaultDelivery: getTeamSettings().defaultDeliveryByWorkspace?.[thread.workspace] || 'merge',
    };
  });
  ipcMain.handle('pi:team-thread-create', (_event, cwd, input) => handleTeamThreadCreate(cwd, input || {}));
  ipcMain.handle('pi:team-thread-update', (_event, threadId, patch) => handleTeamThreadUpdate(threadId, patch));
  ipcMain.handle('pi:team-thread-auto-title', (_event, threadId) => regenerateThreadTitle(threadId));
  ipcMain.handle('pi:team-thread-set-deps', (_event, threadId, dependsOnIds) => {
    const thread = getThread(threadId);
    deliveryBatch.assertConversation(thread);
    if (thread?.groupReview || thread?.roomId) throw new Error('不能单独修改已批准的分工依赖。');
    const updated = setThreadDependencies(threadId, dependsOnIds);
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id });
    return updated;
  });
  ipcMain.handle('pi:team-thread-send', async (event, threadId, input) => {
    if (!input?.boardHandoff) return sendThreadMessage(threadId, input || {});
    assertTeamFrame(event);
    const { boardId, handoffId, digest } = input.boardHandoff;
    const thread = getThread(threadId);
    if (!thread?.roomId || thread.executionHostId !== 'local') throw new Error('请重新核对画板交接目标。');
    const record = require('../board/index.cjs').bindBoardDelivery(event, {
      roomId: thread.roomId, recipientId: threadId, boardId, handoffId, digest,
    });
    const draft = record();
    if (draft.followUp && !draft.receipt) {
      const issue = await checkBoardFollowUp(draft, input.images, input.referencedFiles);
      if (issue === 'limit') throw new Error('超过接收人的上下文上限，请减少材料。');
      if (issue) throw new Error('当前接收人不支持所选材料的独立追问，请检查模型和附件。');
      assertTeamFrame(event);
    }
    return sendThreadMessage(threadId, input, record);
  });
  ipcMain.handle('pi:team-thread-remote-check', (event, id, answerId, discardOutput) => {
    if (discardOutput === true) assertTeamFrame(event);
    return checkRemoteTurn(id, answerId, discardOutput === true);
  });
  ipcMain.handle('pi:team-thread-remote-rebind', (_event, id, version) => rebindRemoteMember(id, version));
  ipcMain.handle('pi:team-thread-image', (_event, id, input) => teamThreadImage(id, input));
  ipcMain.handle('pi:team-thread-dispatch', (_event, threadId, options) => dispatchThread(threadId, options || {}));
  ipcMain.handle('pi:team-thread-stop', (_event, threadId, options) => stopThread(threadId, options));
  ipcMain.handle('pi:team-thread-archive', (_event, threadId, options) => archiveThread(threadId, options));
  ipcMain.handle('pi:team-thread-delete', (_event, threadId) => deleteThreadCascade(threadId));
  ipcMain.handle('pi:team-thread-delete-round', (_event, threadId, input) => deleteThreadRound(threadId, input || {}));
  ipcMain.handle('pi:team-thread-continue-relay', (_event, threadId) => continueOrchestratorRelay(threadId));

  // ---- Plan Approval, Permissions & Escalations ----
  ipcMain.handle('pi:team-room-review', (event, roomId, eventId, input) => {
    assertTeamFrame(event);
    return decideRoomReview(roomId, eventId, input);
  });
  ipcMain.handle('pi:team-room-plan', async (_event, roomId, options) => publicPlan(await editRoomPlan(roomId, options || {})));
  ipcMain.handle('pi:team-parallel-options', handleParallelOptions);
  ipcMain.handle('pi:team-delivery-preview', (event, roomId, draft) => {
    const binding = draft?.boardHandoff && require('../board/index.cjs').bindBoardDelivery(event, { ...draft.boardHandoff, roomId });
    return deliveryBatch.preview(roomId, draft, event.sender.id, binding);
  });
  ipcMain.handle('pi:team-delivery-dismiss', (event, roomId, requestId) => deliveryBatch.dismiss(roomId, requestId, event.sender.id));
  ipcMain.handle('pi:team-delivery-start', (event, roomId, requestId) => deliveryBatch.start(roomId, requestId, event.sender.id));
  ipcMain.handle('pi:team-delivery-get', (_event, roomId, batchId) => deliveryBatch.get(roomId, batchId));
  ipcMain.handle('pi:team-delivery-cancel', (_event, roomId, batchId) => deliveryBatch.cancel(roomId, batchId));
  ipcMain.handle('pi:team-delivery-reconcile', (_event, roomId, batchId) => deliveryBatch.reconcile(roomId, batchId));
  ipcMain.handle('pi:team-room-add-members', (_event, roomId, members) => handleRoomInvitations(roomId, members));
  ipcMain.handle('pi:team-room-remove-member', (_event, roomId, memberId) => removeRoomMember(roomId, memberId));
  ipcMain.handle('pi:team-room-set-leader', (_event, roomId, choice) => handleRoomLeaderSelection(roomId, choice));
  ipcMain.handle('pi:team-thread-approve-plan', (event, threadId, eventId, options) => (
    handlePlanApproval(event, threadId, eventId, options || {})
  ));
  ipcMain.handle('pi:team-thread-reply-escalation', (_event, threadId, eventId, options) => (
    replyThreadEscalation(threadId, eventId, options || {})
  ));
  ipcMain.handle('pi:team-thread-resolve-permission', (_event, threadId, eventId, decision) => (
    resolveThreadPermission(threadId, eventId, decision)
  ));

  // ---- Shared Blackboard & Artifacts (Section 4.6) ----
  ipcMain.handle('pi:team-blackboard-list', (_event, threadId, options) => handleBlackboardList(threadId, options));
  ipcMain.handle('pi:team-blackboard-upsert', (_event, threadId, input) => handleBlackboardUpsert(threadId, input || {}));
  ipcMain.handle('pi:team-blackboard-delete', (_event, threadId, entryKey) => handleBlackboardDelete(threadId, entryKey));
  ipcMain.handle('pi:team-blackboard-read-artifact', (_event, threadId, ref) => {
    const thread = getThread(threadId);
    if (!thread) throw new Error('线程不存在');
    const rootId = thread.parentThreadId || thread.id;
    return readThreadArtifact(thread.workspace, rootId, ref);
  });
  ipcMain.handle('pi:team-thread-rerun-blackboard', (_event, threadId, note) => (
    rerunWorkerFromBlackboard(threadId, note || '')
  ));

  // Explicit operations. Never accept checkout paths, shell commands or Git refs from the group UI.
  ipcMain.handle('pi:team-group-inspect', (_event, id) => inspectGroup(id));
  ipcMain.handle('pi:team-group-build', (_event, id) => buildGroup(id));
  ipcMain.handle('pi:team-group-verify', (_event, id, revision, jobId) => verifyGroup(id, revision, jobId));
  ipcMain.handle('pi:team-group-review', (_event, id, revision, jobId) => reviewGroup(id, revision, jobId));
  ipcMain.handle('pi:team-group-stop', (_event, id, jobId) => stopGroupCheck(id, jobId));
  ipcMain.handle('pi:team-group-merge', (_event, id, revision, confirmed, evidenceId) => (
    mergeGroup(id, revision, confirmed, typeof evidenceId === 'string' ? evidenceId : '')
  ));

  // ---- Worktree, Diff, Verify, AI Review & Delivery ----
  ipcMain.handle('pi:team-thread-diff', async (_event, threadId, options) => {
    const before = getThread(threadId);
    const diff = await inspectThreadDiff(threadId, options && typeof options === 'object' ? options : {});
    // A worktree can be reverted outside Studio. Keep the inbox and gallery in
    // sync with a successful inspection, without overwriting a newer run.
    if (before?.displayState === 'ready' && before.worktreeId && !diff.inspectionError
        && (before.changedFiles !== diff.changedFiles || before.addedLines !== diff.totalAdded || before.removedLines !== diff.totalRemoved)) {
      const current = getThread(threadId);
      if (current?.updatedAt === before.updatedAt && current.displayState === 'ready' && current.worktreeId === diff.worktreeId) {
        updateThread(threadId, { changedFiles: diff.changedFiles, addedLines: diff.totalAdded, removedLines: diff.totalRemoved,
          internalSubstate: diff.changedFiles > 0 ? 'in_review' : 'answered' });
        emitTeamChange({ workspace: current.workspace, kind: 'thread', id: threadId, meta: true });
      }
    }
    return diff;
  });
  ipcMain.handle('pi:team-thread-merge-conflicts', (_event, threadId, expectedRevision) =>
    inspectThreadMergeConflicts(threadId, { expectedRevision }));
  ipcMain.handle('pi:team-thread-deliver', async (_event, threadId, options) => {
    const res = await deliverThreadWorktree(threadId, options || {});
    if (!res.thread?.worktreeId) {
      disposeThreadTerminal(threadId);
      if (res.thread?.roomId === threadId) {
        for (const member of listChildThreads(threadId)) disposeThreadTerminal(member.id);
      }
    }
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id, meta: true });
    void pumpThreadQueue();
    return res;
  });
  ipcMain.handle('pi:team-thread-discard-worktree', async (_event, threadId, options) => {
    assertParallelMutationAllowed(getThread(threadId));
    if (getThread(threadId)?.groupReview) throw new Error('请回到项目经理的对话，在「整组验收」中处理成员变更。');
    disposeThreadTerminal(threadId);
    const res = await discardThreadWorktree(threadId, options || {});
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id, meta: true });
    return res;
  });
  ipcMain.handle('pi:team-thread-verify', (_event, threadId, options) => {
    deliveryBatch.assertEditable(getThread(threadId));
    return verifyThreadAndResume(threadId, options || {});
  });
  ipcMain.handle('pi:team-thread-run-cmd', (_event, threadId, command) => {
    deliveryBatch.assertEditable(getThread(threadId));
    return runThreadWorktreeCommand(threadId, command);
  });
  ipcMain.handle('pi:team-thread-review', (_event, threadId, options) => {
    deliveryBatch.assertEditable(getThread(threadId));
    return triggerThreadAutoReview(threadId, options || {});
  });
  ipcMain.handle('pi:team-worktree-setup-status', (_event, cwd) => readWorktreeSetupStatus(cwd));
  ipcMain.handle('pi:team-trust-worktree-setup', (_event, cwd, trusted) => {
    const status = trustWorktreeSetupConfig(cwd, trusted);
    emitTeamChange({ workspace: cwd, kind: 'settings' });
    return status;
  });

  // ---- Per-Thread Interactive Terminal / Managed PTY ----
  // Only the local main frame can inspect or stop a command. The renderer
  // cannot start one, supply a PID, or choose another thread's process.
  function backgroundThread(event, threadId) {
    assertTeamFrame(event);
    const thread = getThread(threadId);
    if (!thread || thread.executionHostId !== 'local' || thread.internalSubstate === 'removed') {
      throw new Error('后台进程仅适用于本地会话。');
    }
    return thread.id;
  }
  ipcMain.handle('pi:background-processes', (event, threadId) =>
    backgroundProcesses.list(backgroundThread(event, threadId)));
  ipcMain.handle('pi:background-process-read', (event, threadId, id) =>
    backgroundProcesses.read(backgroundThread(event, threadId), id));
  ipcMain.handle('pi:background-process-stop', (event, threadId, id) =>
    backgroundProcesses.stop(backgroundThread(event, threadId), id));
  ipcMain.handle('pi:team-thread-terminal-attach', (event, threadId, options) => {
    trackTerminalOwner(event.sender);
    return attachThreadTerminal(event.sender.id, threadId, options || {});
  });
  ipcMain.handle('pi:team-thread-terminal-detach', (event, threadId) => (
    detachThreadTerminal(event.sender.id, threadId || '')
  ));
  ipcMain.handle('pi:team-thread-terminal-start', (_event, threadId, options) => (
    startThreadTerminal(threadId, options || {})
  ));
  ipcMain.handle('pi:team-thread-terminal-write', (_event, threadId, data) => (
    writeThreadTerminal(threadId, data)
  ));
  ipcMain.handle('pi:team-thread-terminal-resize', (_event, threadId, cols, rows) => (
    resizeThreadTerminal(threadId, cols, rows)
  ));
  ipcMain.handle('pi:team-thread-terminal-hibernate', (_event, threadId) => (
    hibernateThreadTerminal(threadId)
  ));

  // ---- Attention Inbox (Pure 2-Bucket Projection) ----
  ipcMain.handle('pi:team-attention', (_event, cwd) => getThreadAttentionSnapshot(cwd));

  // ---- Review Annotations (`team_thread` & `conversation`) ----
  ipcMain.handle('pi:review-list-annotations', (_event, scopeKind, scopeId, options) => (
    listReviewAnnotations(scopeKind, scopeId, options)
  ));
  ipcMain.handle('pi:review-save-annotation', (_event, input) => {
    const annotation = saveReviewAnnotation(input);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-save-visual-annotation', (_event, input) => {
    const annotation = saveVisualAnnotation(input);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-delete-annotation', (_event, id) => {
    const result = deleteReviewAnnotation(id);
    emitTeamChange({ kind: 'thread', id: result.scopeId });
    return result;
  });
  ipcMain.handle('pi:review-resolve-annotation', (_event, id, status) => {
    const annotation = resolveReviewAnnotation(id, status);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-submit-batch', async (_event, scopeKind, scopeId, options = {}) => {
    const batch = consumeDraftAnnotations(scopeKind, scopeId, options);
    if (options.dispatch === false) return batch;
    if (scopeKind === 'team_thread') {
      updateThread(scopeId, { reviewVerdict: 'changes_requested' });
      const res = sendThreadMessage(scopeId, { content: batch.prompt });
      return { ...batch, thread: res.thread };
    }
    if (scopeKind === 'conversation') {
      const { submitConversation } = require('../../runtime/conversations.cjs');
      const submission = await submitConversation({
        id: scopeId,
        text: batch.prompt,
        whenBusy: 'followUp',
      });
      return { ...batch, submissionId: submission?.submissionId };
    }
    return batch;
  });

  // ---- Bot Presets, Templates, Engines & Settings ----
  const chat = require('./chat-bots.cjs');
  ipcMain.handle('pi:chat-bots', () => chat.chatBots());
  ipcMain.handle('pi:chat-bot-usage', (_event, id) => chat.chatBotUsage(id));
  ipcMain.handle('pi:chat-bot-resources', () => chat.chatBotResources());
  ipcMain.handle('pi:chat-bot-pin', (_event, id, pinned) => {
    chat.pinChatBot(id, pinned);
    emitTeamChange({ kind: 'bot', id });
  });
  ipcMain.handle('pi:team-bots-list', (_event, cwd) => {
    const { roomRoleIssue } = require('./team-room-board.cjs');
    return listTeamBots(cwd).map(bot => {
      const issue = roomRoleIssue(bot, cwd);
      return issue ? { ...bot, roomRoleIssue: issue } : bot;
    });
  });
  ipcMain.handle('pi:team-role-spaces', (_event, roleId) => listRoleSpaces(roleId));
  ipcMain.handle('pi:team-memory-preview', (_event, threadId, text) => previewCliMemory(threadId, text));
  ipcMain.handle('pi:team-role-document', (event, input) => {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('请在 Weave 主窗口中查看 Bot 记忆');
    }
    if (input?.action === 'export') return exportRoleDocument(input, options => dialog.showSaveDialog(win, options));
    if (input?.action === 'reveal') shell.showItemInFolder(databasePath());
    else if (input?.action === 'copy') clipboard.writeText(databasePath());
    else throw new Error('无效的存储操作');
    return { canceled: false };
  });
  ipcMain.handle('pi:team-memory', (_event, input) => {
    const result = teamMemory(input);
    if (input.action && input.action !== 'list') {
      emitTeamChange({ kind: 'memory', id: input.threadId, workspace: input.threadId ? getThread(input.threadId)?.workspace : undefined });
    }
    return result;
  });
  ipcMain.handle('pi:team-bot-resources', (_event, cwd) => teamBotResources(cwd));
  ipcMain.handle('pi:team-save-bot', (_event, input) => handleTeamBotSave(input));
  ipcMain.handle('pi:team-delete-bot', (_event, id, revision, deleteChats) => {
    const result = chat.deleteChatBot(id, revision, deleteChats);
    emitTeamChange({ kind: 'bot', id, deleted: true });
    return result;
  });
  ipcMain.handle('pi:team-list-bot-templates', () => listTeamBotTemplates());
  ipcMain.handle('pi:team-save-bot-template', (_event, input) => {
    const tpl = saveTeamBotTemplate(input);
    emitTeamChange({ kind: 'template', id: tpl.id });
    return tpl;
  });
  ipcMain.handle('pi:team-delete-bot-template', (_event, id) => {
    const result = deleteTeamBotTemplate(id);
    emitTeamChange({ kind: 'template', id });
    return result;
  });
  ipcMain.handle('pi:team-settings', () => getTeamSettings());
  ipcMain.handle('pi:team-save-settings', (event, patch) => {
    if (Object.values(patch?.engines || {}).some(pref => pref?.connection !== undefined)) assertTeamFrame(event);
    const settings = saveTeamSettings(patch);
    if (patch && typeof patch === 'object' && patch.engines) {
      clearEngineDiscoveryCache();
    }
    emitTeamChange({ kind: 'settings' });
    void pumpThreadQueue();
    return settings;
  });
  ipcMain.handle('pi:team-engines', (_event, options) => localEngineCatalog(getTeamSettings(), options?.forceRefresh === true));
  ipcMain.handle('pi:team-engine-open-directory', async (event, id, kind) => {
    assertTeamFrame(event);
    const { engineDirectory } = require('./engines/setup.cjs');
    const directory = await engineDirectory(id, kind, getTeamSettings().engines[id]);
    if (await shell.openPath(directory)) throw new Error('无法打开该目录，请检查访问权限');
  });
  ipcMain.handle('pi:team-engine-setup', async (event, id, action, options) => {
    assertTeamFrame(event);
    const { runSetup } = require('./engines/setup.cjs');
    await runSetup(event.sender, id, action, getTeamSettings().engines[id], options);
    emitTeamChange({ kind: 'settings' });
  });
  ipcMain.handle('pi:team-engine-control', (event, id, input) => {
    assertTeamFrame(event);
    require('./engines/setup.cjs').controlSetup(event.sender, id, input);
  });
  ipcMain.handle('pi:team-engine-models', async (_event, engineId, cwd, withCapabilities, refresh) => {
    if (typeof engineId !== 'string' || typeof cwd !== 'string') return [];
    const { discoverEngineModels, modelIds } = require('./engines/model-options.cjs');
    const preference = getTeamSettings().engines?.[engineId] || {};
    const { MODEL_SOURCES } = require('./engines/model-sources.cjs');
    const source = MODEL_SOURCES.get(engineId);
    const force = refresh === true;
    const started = Date.now();
    const { getStudioModelsRuntime, loadModelsDevCatalog, getModelsDevCacheInfo } = require('../models/index.cjs');
    const discoveryTask = discoverEngineModels(engineId, () => resolveEngineBinary(engineId, {
      binaryPath: preference.binaryOverride,
    }), force, preference);
    // Never enrich a custom gateway from a public API catalog.
    const usePublic = withCapabilities && !preference.connection?.baseUrl && (source?.providers || source?.bundled);
    async function references() {
      if (!usePublic) return;
      if (!source.bundled) {
        const discovery = await discoveryTask;
        if (discovery.custom || discovery.unavailable) return;
      }
      return loadModelsDevCatalog({ force }).catch(() => []);
    }
    const [discovery, runtime, remote] = await Promise.all([
      discoveryTask,
      withCapabilities && getStudioModelsRuntime().catch(() => undefined),
      references(),
    ]);
    const configured = listTeamBots().filter(bot => bot.engineId === engineId && (!bot.executionHostId || bot.executionHostId === 'local'))
      .map(bot => bot.engineModel);
    if (!withCapabilities) return discovery.live ? discovery.ids : modelIds([preference.defaultModel, ...configured, ...discovery.ids]);
    const { engineModelCatalog } = require('./engines/model-catalog.cjs');
    const catalog = engineModelCatalog(engineId, discovery, configured, preference, {
      officialCatalog: runtime?.officialCatalog,
      getSupportedThinkingLevels: runtime?.getSupportedThinkingLevels,
      metadataCatalogs: remote?.length ? [remote] : runtime?.metadataCatalogs,
    });
    if (force && remote) {
      catalog.referenceStale = !remote.length || getModelsDevCacheInfo().fetchedAt < started;
    }
    return withCapabilities === 'catalog' ? catalog : catalog.models;
  });
  ipcMain.handle('pi:team-probe-engine', (_event, engineId, options) => {
    const enginesMap = getTeamSettings().engines || {};
    const customBinary = typeof options?.customBinary === 'string' && options.customBinary.trim()
      ? options.customBinary.trim()
      : (enginesMap[engineId]?.binaryOverride || '');
    return probeLocalEngineHealth(engineId, { customBinary, preference: { ...enginesMap[engineId], binaryOverride: customBinary } });
  });
  ipcMain.handle('pi:team-hosts', () => listExecutionHosts());
  ipcMain.handle('pi:team-draw-decision-microdiagrams', (_event, input) => (
    buildDecisionMicroDiagrams(input)
  ));
}

module.exports = {
  registerTeamIpc, handleTeamThreadCreate, handleTeamThreadUpdate, handleRoomInvitations, handleRoomLeaderSelection, threadRoster,
  handleBlackboardList, handleBlackboardUpsert, handleBlackboardDelete, handleTeamBotSave,
};
