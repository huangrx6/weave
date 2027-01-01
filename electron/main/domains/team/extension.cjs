'use strict';

const { toolSchema: Type } = require('../tools/index.cjs');
const { threadBinding } = require('../../core/conversation-owner.cjs');
const { getTeamBot, listTeamBots } = require('./team-store.cjs');
const { assertActiveMember } = require('./team-group-state.cjs');
const {
  appendPeerQuestion,
  getThread,
  listChildThreads,
  listThreadEvents,
} = require('./team-thread-store.cjs');
const {
  emitTeamChange,
  postThreadEscalation,
  proposeThreadPlan,
  publishAgentResult,
} = require('./team-thread-orchestrator.cjs');
const { listReviewAnnotations, saveReviewAnnotation } = require('./review-annotations.cjs');
const { readOnlyTurnHook, roomReviewToolHook } = require('./read-only-turn.cjs');

function resolveTeamContext(conversationId) {
  const binding = threadBinding(conversationId);
  return binding ? { thread: getThread(binding.id), answerEventId: binding.answerEventId } : null;
}

function requireThreadContext(api) {
  const { thread, answerEventId } = resolveTeamContext(api.conversationId) || {};
  if (!thread) {
    throw new Error('当前会话未绑定多智能体线程，无法调用团队协作工具');
  }
  assertActiveMember(thread);
  const bot = thread.botPresetId ? getTeamBot(thread.botPresetId, thread.workspace) : null;
  return { thread, bot, answerEventId };
}

function textResult(text, details = {}) {
  return {
    output: [{ type: 'text', text }],
    details,
  };
}

function createStudioTeamExtension(durable) {
  const { defineExtension, defineTool } = durable;

  const teamReadContext = defineTool({
    name: 'team_read_context',
    label: '读取线程最小契约上下文',
    description: '读取当前线程目标、验收标准、共享黑板最小投影切片（Scoped Push）、产物索引与未解决的代码批注。',
    parameters: Type.Object({}),
    replay: 'safe',
    async execute(_args, api) {
      const { thread, bot, answerEventId } = requireThreadContext(api);
      const { readAgentContext } = require('./team-room-board.cjs');
      const { board, blackboard, children } = readAgentContext(thread, answerEventId);
      const annotations = listReviewAnnotations('team_thread', thread.id, { includeResolved: false });
      const presets = listTeamBots(thread.workspace).map((b) => ({ id: b.id, name: b.name, roleKind: b.roleKind, engineId: b.engineId }));
      const payload = {
        ...(board && { board }),
        thread: {
          id: thread.id,
          seqNo: thread.seqNo,
          kind: thread.kind,
          parentThreadId: thread.parentThreadId,
          title: thread.title,
          description: thread.description,
          acceptanceCriteria: thread.acceptanceCriteria,
          branchName: thread.branchName,
          inputKeys: thread.inputKeys,
        },
        bot: bot ? { id: bot.id, name: bot.name, roleKind: bot.roleKind } : null,
        blackboard,
        annotations,
        children,
        presets,
      };
      return textResult(JSON.stringify(payload, null, 2), payload);
    },
  });

  const teamPublishResult = defineTool({
    name: 'team_publish_result',
    label: '写入共享黑板交接包',
    description: '向统筹线程共享黑板写入精简 Result Envelope（1 句话摘要 + 精准结构化字段 + 可选产物与代码引用），实现零污染跨线程交接。',
    parameters: Type.Object({
      key: Type.String({ minLength: 1, maxLength: 80, description: '黑板条目键名，如 order / api_contract' }),
      summary: Type.String({ minLength: 1, maxLength: 1_000, description: '一句话精确摘要' }),
      data: Type.Optional(Type.Object({}, { additionalProperties: true, description: '精准结构化字段（<=128KB）' })),
      artifactFilename: Type.Optional(Type.String({ description: '可选：同时写入 artifacts/ 的原始产物文件名' })),
      artifactContent: Type.Optional(Type.String({ description: '可选：写入 artifacts/ 的原始产物正文' })),
      artifactDesc: Type.Optional(Type.String({ description: '可选：产物说明' })),
      artifacts: Type.Optional(Type.Array(Type.Object({
        ref: Type.String(),
        kind: Type.Optional(Type.String()),
        desc: Type.Optional(Type.String()),
      }))),
      codeRef: Type.Optional(Type.Object({
        branch: Type.Optional(Type.String()),
        commit: Type.Optional(Type.String()),
        contractFiles: Type.Optional(Type.Array(Type.String())),
      })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, answerEventId } = requireThreadContext(api);
      const { text, entry, staged } = publishAgentResult(thread, answerEventId, args);
      if (!staged) emitTeamChange({ workspace: thread.workspace, kind: 'blackboard', id: entry.rootThreadId });
      return textResult(text, entry);
    },
  });

  const teamReadBlackboard = defineTool({
    name: 'team_read_blackboard',
    label: '按需拉取共享黑板或产物',
    description: '按 key 读取交接数据或按 artifactRef 读取附件。任务仅可读取获批输入，汇总仅可读取本批结果。',
    parameters: Type.Object({
      key: Type.Optional(Type.String({ description: '可选：指定黑板条目键名；留空返回全部键索引' })),
      artifactRef: Type.Optional(Type.String({ description: '可选：要按需读取的产物相对路径' })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, answerEventId } = requireThreadContext(api);
      const { readAgentBlackboard } = require('./team-room-board.cjs');
      const { text, details } = readAgentBlackboard(thread, answerEventId, args);
      return textResult(text, details);
    },
  });

  const teamProposePlan = defineTool({
    name: 'team_propose_plan',
    label: '提交分工方案',
    description: '提交一项或多项任务供用户审批。专业分析也可只交给一名成员，沿用成员的 botPresetId、model 和 isolation，纯分析填 writePaths: []。提交不会立即派发。',
    parameters: Type.Object({
      summary: Type.String({ minLength: 1, maxLength: 1_000 }),
      nodes: Type.Array(Type.Object({
        key: Type.String({ minLength: 1, maxLength: 64 }),
        title: Type.String({ minLength: 1, maxLength: 160 }),
        description: Type.Optional(Type.String({ maxLength: 8_000 })),
        acceptanceCriteria: Type.Optional(Type.String({ maxLength: 4_000 })),
        engineId: Type.Optional(Type.String()),
        model: Type.Optional(Type.String()),
        botPresetId: Type.Optional(Type.String({ description: '工作间每项任务的负责人 ID，原样复制名单中的 botPresetId。仅无角色的已有引擎席位可省略。' })),
        assigneeName: Type.Optional(Type.String()),
        isolation: Type.Optional(Type.String()),
        writePaths: Type.Optional(Type.Array(Type.String({ maxLength: 512 }), { maxItems: 100 })),
        dependsOnKeys: Type.Optional(Type.Array(Type.String())),
        inputKeys: Type.Optional(Type.Array(Type.String())),
      }), { minItems: 1, maxItems: 24 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, answerEventId } = requireThreadContext(api);
      if (thread.roomId && !thread.parentThreadId && answerEventId) {
        // Parallel calls from one assistant message must not replace the
        // proposal the user is already reviewing.
        const pending = listThreadEvents(thread.id).find(e => e.kind === 'plan_proposal'
          && e.payload.answerEventId === answerEventId && !e.resolved);
        if (pending) return textResult('本轮方案已提交，请等待用户批准。', { eventId: pending.id });
        for (const [i, node] of args.nodes.entries()) {
          const missing = [];
          if (!node.botPresetId?.trim() && !node.assigneeName?.trim()
            && !(node.engineId && listChildThreads(thread.id).some(m => !m.botPresetId && m.engineId === node.engineId))) {
            missing.push('负责人（从名单复制 botPresetId）');
          }
          if (!node.description?.trim()) missing.push('任务说明 description');
          if (!node.acceptanceCriteria?.trim()) missing.push('验收要求 acceptanceCriteria');
          if (missing.length) throw new Error(`nodes[${i}]「${node.title}」缺少${missing.join('、')}。只补齐该节点缺失的字段，保留原 key、其他字段和节点数量，重新提交完整方案，不要新增任务。`);
        }
      }
      const ev = proposeThreadPlan(thread.id, {
        summary: args.summary,
        nodes: args.nodes,
      }, answerEventId);
      return textResult(`已提交含 ${args.nodes.length} 项任务的分工计划（ID: ${ev.id}），等待用户批准。`, { eventId: ev.id });
    },
  });

  const teamAskHuman = defineTool({
    name: 'team_ask_human',
    label: '挂起并请求人类决策',
    description: '遇关键架构抉择或阻塞时暂停当前线程并冒泡至全局待处理收件箱等待人类回复。',
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 2_000 }),
      options: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 6 })),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, answerEventId } = requireThreadContext(api);
      const ev = postThreadEscalation(thread.id, {
        question: args.question,
        options: args.options || [],
      }, answerEventId);
      return textResult(`已向收件箱发起求助并挂起等待人工回复（ID: ${ev.id}）。`, { eventId: ev.id });
    },
  });

  const teamAskPeer = defineTool({
    name: 'team_ask_peer',
    label: '点对点窄问答',
    description: '当共享黑板和产物仍缺某项细节时，向指定上游或兄弟线程记录一条点对点窄问题（绝不广播）。',
    parameters: Type.Object({
      targetThreadId: Type.String({ minLength: 1, maxLength: 128 }),
      question: Type.String({ minLength: 1, maxLength: 2_000 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, answerEventId } = requireThreadContext(api);
      const { event: ev, target } = appendPeerQuestion(thread, answerEventId, args);
      emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: target.id });
      return textResult(`已向线程 #${target.seqNo} 发送点对点窄问题（事件 ID: ${ev.id}）。`, { eventId: ev.id });
    },
  });

  const teamSubmitReviewNotes = defineTool({
    name: 'team_submit_review_notes',
    label: '写入行级代码审阅批注',
    description: '为当前线程的代码变更写入行级审阅批注。',
    parameters: Type.Object({
      notes: Type.Array(Type.Object({
        filePath: Type.String(),
        startLine: Type.Optional(Type.Number()),
        endLine: Type.Optional(Type.Number()),
        severity: Type.String(),
        body: Type.String(),
      }), { minItems: 1, maxItems: 32 }),
    }),
    replay: 'safe',
    async execute(args, api) {
      const { thread, bot } = requireThreadContext(api);
      const notes = Array.isArray(args.notes) ? args.notes : [];
      for (const note of notes) {
        saveReviewAnnotation({
          scopeKind: 'team_thread',
          scopeId: thread.id,
          targetKind: 'diff_line',
          filePath: note.filePath || '',
          side: 'right',
          startLine: note.startLine,
          endLine: note.endLine,
          authorType: 'reviewer_bot',
          authorId: bot?.id || '',
          severity: note.severity || 'suggestion',
          body: note.body || '',
          status: 'submitted',
        });
      }
      emitTeamChange({ workspace: thread.workspace, kind: 'thread', id: thread.id });
      return textResult(`已写入 ${notes.length} 条行级代码审阅批注。`, { count: notes.length });
    },
  });

  return defineExtension({
    id: 'builtin:studio-team',
    name: 'studio-team',
    hooks: [readOnlyTurnHook(durable), roomReviewToolHook(durable)],
    tools: [
      teamReadContext,
      teamPublishResult,
      teamReadBlackboard,
      teamProposePlan,
      teamAskHuman,
      teamAskPeer,
      teamSubmitReviewNotes,
    ],
  });
}

module.exports = {
  createStudioTeamExtension,
};
