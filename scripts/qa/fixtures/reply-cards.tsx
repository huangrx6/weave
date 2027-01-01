import { createRoot } from 'react-dom/client';
import { AssistantTurnView } from '../../../web/src/features/conversation/transcript/AssistantTurn';
import { ConversationReply } from '../../../web/src/features/conversation/transcript/ConversationReply';
import { MessageDisclosure } from '../../../web/src/features/conversation/transcript/MessageDisclosure';
import { defaultPorcelain, porcelainId } from '../../../web/src/features/subagents/porcelain-avatars';
import { ReplyMarkdown } from '../../../web/src/features/conversation/transcript/ReplyMarkdown';
import { ThreadBatchCard } from '../../../web/src/features/team/ThreadBatchCard';
import { ThreadMessageAuthor, ThreadTurnHeader } from '../../../web/src/features/team/ThreadMessages';
import { threadBatchTimeline } from '../../../web/src/features/team/thread-batches';
import { endedReviewPlans } from '../../../web/src/features/team/room-review';
import { RoomReviewCard } from '../../../web/src/features/team/RoomReviewCard';
import { ThreadPlanDecision } from '../../../web/src/features/team/ThreadDecisions';
import { ThreadReceipts } from '../../../web/src/features/team/ThreadReceipts';
import { ThreadTurnChanges } from '../../../web/src/features/team/ThreadTurnChanges';
import { projectThreadActivity } from '../../../web/src/features/team/thread-receipts';
import { projectRounds } from '../../../web/src/features/team/thread-rounds';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import type { ChatMessage, TodoDetails, TurnDiff } from '../../../web/src/types/chat-types';
import type { TeamRoomBoard, TeamRoomReview, TeamThreadEvent } from '../../../web/src/types/team';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/temporary-chat/styles/temporary-chat-canvas.css';
import '../../../web/src/features/team/styles/team-threads.css';
import '../../../web/src/features/team/styles/thread-reading.css';

const root = createRoot(document.getElementById('root')!);
const probe = {
  copied: '', retries: 0, reviews: [] as string[], undos: [] as number[],
};
Object.assign(window, { probe });
Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value: string) { probe.copied = value; } } });

const text = (value: string): ChatMessage => ({
  role: 'assistant', timestamp: 6000, stopReason: 'stop', content: [{ type: 'text', text: value }],
});
const tasks = ['核对窗口启动顺序', '检查预加载脚本和主进程之间的消息传递', '整理交接数据'];
const todo: TodoDetails = { nextId: 4, tasks: tasks.map((subject, i) => ({ id: i + 1, subject, status: 'completed' })) };
const results = new Map<string, ChatMessage>([['done', {
  role: 'toolResult', toolCallId: 'done', toolName: 'todo', timestamp: 4500, content: [],
  details: todo,
}]]);
const messages: ChatMessage[] = [
  { role: 'assistant', timestamp: 4000, stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: 'done', name: 'todo', arguments: { action: 'list' } }] },
  text(['已核对启动顺序，主进程创建窗口后，预加载脚本负责传递消息。', '',
    '```pi-result', '{"entry":"electron/main/index.cjs","status":"ready"}', '```'].join('\n')),
];

const cwd = '/sample';
const names = ['main/index.cjs', 'preload/index.cjs', 'web/src/features/conversation/transcript/LongConversationMessagePreview.tsx', 'tests/window.test.mjs'];
const gitDiff: TurnDiff = {
  at: 6000, totalAdded: 12, totalRemoved: 4, snapshot: { root: cwd, before: 'before', after: 'after' },
  files: names.map(label => ({ path: cwd + '/' + label, label, status: 'modified', added: 3, removed: 1 })),
};
const event: TeamThreadEvent = {
  threadId: 'review', id: 'answer', turnNo: 1, kind: 'agent_turn', resolved: true, createdAt: 6000, content: '',
  payload: { steps: names.map(path => ({ kind: 'tool', name: 'edit', status: 'completed',
    arguments: { path }, patch: '@@ -1 +1 @@\n-before\n+after' })) },
};
const settled = { busy: false, toolResults: new Map<string, ChatMessage>() };

function renderCards() {
  root.render(<ToastProvider>
    <main className="app" style={{ display: 'flex' }}>
      <section className="temporary-chat">
        <div className="transcript-viewport">
          <div className="temporary-scroll">
            <div className="chat-column">
              <div className="messages temporary-messages">
                <AssistantTurnView id="handoff" busy={false} messages={messages} toolResults={results} startedAt={3000} />
                <AssistantTurnView id="failure" {...settled} messages={[]} canContinue onContinue={() => probe.retries++}
                  turnError={'「软件架构师」的 Harness 配置已不存在，请重新选择。\n原配置已被移除。'} />
                <AssistantTurnView id="snapshot" {...settled} messages={[text('已整理入口文件，并补充了窗口测试。')]}
                  cwd={cwd} showCodeView gitDiff={gitDiff} onOpenDiff={file => probe.reviews.push(file?.label ?? 'all')}
                  onUndo={async at => { probe.undos.push(at); }} />
                <ConversationReply author={null} live={false}
                  changes={<ThreadTurnChanges event={event} cwd={cwd}
                    diffFiles={gitDiff.files.map(file => ({ ...file, binary: false }))}
                    onOpenDiff={path => probe.reviews.push(path)} onOpenFile={path => probe.reviews.push(path)} />}>
                  <span>本轮工具记录了以下文件的补丁。</span>
                </ConversationReply>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
  </ToastProvider>);
}

function RoomCards() {
  const member = { id: 'analyst', name: '资料分析员', engineId: 'pi-studio' };
  const people = new Map([[member.id, { ...member, avatarId: porcelainId(defaultPorcelain(member.name)) }]]);
  const many = location.search === '?room=many';
  const task: TeamRoomBoard['tasks'][number] = {
    id: 'startup', memberId: member.id, planId: 'dispatch', answerId: 'result',
    key: 'startup', title: many ? '核对启动顺序及窗口状态恢复、跨平台更新、版本回滚和大量文件的打开速度'.repeat(3) : '核对启动顺序', status: 'done', summary: '已核对窗口和预加载脚本。',
    isolation: 'workspace', dependsOnKeys: [],
  };
  const review: TeamRoomReview = {
    eventId: 'summary', planId: task.planId, state: 'pending', verdict: 'pass', items: [],
    disagreement: location.search === '?room=disputed',
  };
  const board: TeamRoomBoard = {
    members: [{ ...member, state: 'ready' }], review,
    tasks: [{ ...task, id: 'old', planId: 'previous', title: '检查历史配置', answerId: 'old-result' }, task],
  };
  if (many) board.tasks.push({ ...task, id: 'followup', title: '验收', memberId: 'other', answerId: 'next', status: 'blocked' });
  const turn = { threadId: 'room', turnNo: 1, resolved: true };
  const plan: TeamThreadEvent = {
    ...turn, id: task.planId, kind: 'plan_proposal', content: '安排资料分析员核对。', createdAt: 1000,
    payload: {
      roomPlan: true, approvedAt: 1500, answerEventId: 'proposal',
      nodes: [{ key: task.key, title: task.title, assigneeName: member.name, isolation: task.isolation }],
      taskIds: [task.id], createdThreadIds: [member.id],
    },
  };
  const receipt: TeamThreadEvent = {
    ...turn, id: 'receipt', kind: 'child_receipt', content: task.title + '已完成 · ' + task.summary, createdAt: 3000,
    payload: { answerEventId: 'proposal', roomTaskId: task.id, childThreadId: member.id,
      childTitle: task.title, childAnswerId: task.answerId, failed: false,
      collaborationMode: location.search === '?room=discussion' ? 'discuss' : 'review' },
  };
  // A report after an unrelated question must retain its own task title.
  const events: TeamThreadEvent[] = [
    plan, { ...turn, id: 'question', turnNo: 2, kind: 'user_message', content: '还有哪些测试？', createdAt: 2000, payload: {} },
    receipt,
  ];
  if (many) events.push({ ...receipt, id: 'problem', payload: {
    ...receipt.payload, childThreadId: 'other', roomTaskId: 'followup', childAnswerId: 'next', childTitle: '验收', failed: true,
  } });
  const timeline = projectThreadActivity(events, projectRounds(events).byId, undefined, board);
  const activity = timeline.activities.get(receipt.id);
  const batch = timeline.batches.get(plan.id);
  if (!activity) throw new Error('Expected a separate member report');
  return <div className="t2-chat-shell"><div className="t2-chat-feed-wrap"><div className="t2-chat-feed">
    <div className="t2-chat-feed-inner" style={{ maxWidth: 'var(--page-content-width)', width: '100%', marginInline: 'auto' }}>
      <ThreadPlanDecision event={plan} batch={batch?.number} busyAction="" onApprove={() => {}} />
      <ThreadReceipts activity={activity} people={people} onOpen={() => {}} />
      <RoomReviewCard batch={batch} roomId={turn.threadId} board={board} review={review} pending people={people}
        disabled={false} onRefresh={() => {}} />
    </div>
  </div></div></div>;
}

function ProjectBatch() {
  const members: TeamRoomBoard['members'] = ['DevCheck', 'SpecCheck'].map(name => ({
    id: name, name, engineId: 'pi-studio', state: 'ready',
  }));
  const people = new Map(members.map(member => [member.id, { ...member, avatarId: porcelainId(defaultPorcelain(member.name)) }]));
  const state = new URLSearchParams(location.search).get('batch');
  const merged = state === 'merged';
  const rework = merged || state === 'rework';
  const planId = 'dispatch';
  const titles = merged ? ['修复运费误计入优惠门槛', '复核门槛与运费的边界测试']
    : ['独立构造误减反例（限一行）', '独立构造漏减反例（限一行）'];
  const tasks: TeamRoomBoard['tasks'] = members.map(({ id }, index) => ({
    id: 'task-' + id, memberId: id, key: id, planId, answerId: 'answer-' + id, status: 'done',
    title: titles[index], isolation: 'workspace', dependsOnKeys: index && merged ? [members[0].id] : [],
    summary: (merged ? ['已排除运费。', '边界测试通过。'] : ['运费被计入门槛。', '满一百元未减。'])[index],
  }));
  const review: TeamRoomReview = {
    eventId: 'summary', planId, state: merged || state === 'accepted' ? 'accepted' : 'pending',
    verdict: 'pass', items: [], disagreement: false,
  };
  const board: TeamRoomBoard = {
    members, review, tasks: [{ ...tasks[0], id: 'old', planId: 'old', title: '历史任务' }, ...tasks],
  };
  const turn = { threadId: 'room', turnNo: 1, resolved: true };
  function receipt(task: TeamRoomBoard['tasks'][number], createdAt: number, prior?: string): TeamThreadEvent {
    return { ...turn, id: 'receipt-' + (prior ? 'old-' : '') + task.key, createdAt, kind: 'child_receipt', content: prior || task.summary,
      payload: { answerEventId: 'proposal', roomTaskId: task.id, childThreadId: task.memberId,
        childTitle: task.title, childAnswerId: prior ? 'old-' + task.memberId : task.answerId, failed: false } };
  }
  const events: TeamThreadEvent[] = [
    { ...turn, id: 'proposal', kind: 'agent_turn', createdAt: 1000, content: '分工计划已提交审批，等你批准后再派发。', payload: {} },
    { ...turn, id: planId, kind: 'plan_proposal', content: '', createdAt: 1100, payload: {
      roomPlan: true, approvedAt: 1500, answerEventId: 'proposal', reviewEventId: review.eventId,
      nodes: tasks.map((task, index) => ({
        key: task.key, title: task.title, isolation: task.isolation, dependsOnKeys: task.dependsOnKeys,
        ...(index ? { botPresetId: 'opaque-preset-id' } : { assigneeName: task.memberId }),
      })),
      taskIds: tasks.map(task => task.id), createdThreadIds: members.map(member => member.id),
    } },
  ];
  // Independent tasks can finish in reverse order. Returning the upstream
  // task also invalidates its dependent's original report in the merge case.
  if (!merged) events.push(receipt(tasks[1], 2000));
  if (rework) {
    const returned: TeamRoomReview = {
      eventId: 'first-summary', planId, state: 'returned', verdict: 'rework', feedback: '请在一行内列出明细。',
      items: tasks.slice(0, merged ? 2 : 1).map((task, i) => ({
        taskId: task.id, memberId: task.memberId, title: task.title,
        reason: i ? '请重新验证上游修改。' : '缺少运费金额。',
      })),
    };
    events.push(receipt(tasks[0], 2100, '商品实付不足一百元。'));
    if (merged) events.push(receipt(tasks[1], 2200, '已复核第一版。'));
    events.push({ ...turn, id: returned.eventId, kind: 'agent_turn', createdAt: 2500, content: '误减案例还需要补充明细。',
      payload: { roomSummaryPlanId: planId, roomReview: returned, trigger: 'room_summary' } });
  }
  events.push(receipt(tasks[0], 3000));
  if (merged) events.push(receipt(tasks[1], 3100));
  events.push({ ...turn, id: review.eventId, kind: 'agent_turn', createdAt: 4000,
    content: merged ? ['运费已从优惠门槛中排除，边界测试通过。', '### 测试范围', '覆盖三个场景。',
      '- 商品小计不足门槛，含运费后达到门槛。\n- 商品小计刚好达到门槛。\n- 商品小计高于门槛。'].join('\n\n')
      : '两份反例均成立，需要修复后再上线。',
    payload: { roomSummaryPlanId: planId, roomReview: review, trigger: 'room_summary' } });
  if (merged) events.push({ ...turn, id: 'merge', kind: 'system_notice', createdAt: 5000,
    content: '已合入 release/checkout-shipping-discount, 变更 2 个文件',
    payload: { deliveryMode: 'merge', targetBranch: 'release/checkout-shipping-discount', changedFiles: 2,
      roomMergePlanId: planId, roomMergeReviewEventId: review.eventId } });
  const activity = projectThreadActivity(events, projectRounds(events).byId, undefined, board);
  const timeline = threadBatchTimeline(events, activity, board, endedReviewPlans(events));
  function managerReply(entry: TeamThreadEvent) {
    if (entry.kind !== 'agent_turn') throw new Error('Unexpected standalone entry ' + entry.id);
    const delivered = timeline.cards.get(planId)?.merge?.payload.roomMergeReviewEventId === entry.id;
    const name = timeline.returnedSummaries.has(entry.id) ? '项目经理 · 第 2 批汇总（已退回）'
      : delivered ? '项目经理 · 第 2 批合并前汇总' : timeline.summaries.has(entry.id) ? '项目经理 · 第 2 批汇总' : '项目经理';
    const author = <ThreadTurnHeader steering={false} disabled={false}>
      <ThreadMessageAuthor avatarId={porcelainId(defaultPorcelain('项目经理'))} name={name} />
    </ThreadTurnHeader>;
    return <ConversationReply key={entry.id} id={'turn-' + entry.id} className="t2-msg t2-msg-agent"
      bodyClassName="t2-msg-agent-body" author={author} live={false}>
      <div className="t2-msg-markdown">{delivered ?
        <MessageDisclosure text={entry.content} contentClass="thread-merge-summary" previewFirstParagraph>
          <ReplyMarkdown>{entry.content}</ReplyMarkdown>
        </MessageDisclosure> : <ReplyMarkdown>{entry.content}</ReplyMarkdown>}</div>
    </ConversationReply>;
  }
  return <div className="t2-chat-shell"><div className="t2-chat-feed-wrap"><div className="t2-chat-feed">
    <div className="t2-chat-feed-inner">
      {timeline.entries.map(entry => {
        const batch = timeline.cards.get(entry.id);
        if (!batch) return managerReply(entry);
        return <ThreadBatchCard key={entry.id} batch={batch} people={people} board={board}
          renderProposal={managerReply} renderReturnedSummary={id => managerReply(timeline.returnedSummaries.get(id)!)}
          onInspect={task => probe.reviews.push(task.id)}
          onOpen={(id, answer) => probe.reviews.push(id + '/' + answer)} disabled={false} onRefresh={async () => {}} />;
      })}
    </div>
  </div></div></div>;
}

if (location.search.startsWith('?batch')) {
  root.render(<ToastProvider><main className="app t2-page" style={{ display: 'flex' }}><ProjectBatch /></main></ToastProvider>);
} else if (location.search.startsWith('?room')) {
  root.render(<ToastProvider><main className="app t2-page" style={{ display: 'flex' }}><RoomCards /></main></ToastProvider>);
} else renderCards();
