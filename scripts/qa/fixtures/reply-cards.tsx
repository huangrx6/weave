import { createRoot } from 'react-dom/client';
import { AssistantTurnView } from '../../../web/src/features/conversation/transcript/AssistantTurn';
import { ConversationReply } from '../../../web/src/features/conversation/transcript/ConversationReply';
import { defaultPorcelain, porcelainId } from '../../../web/src/features/subagents/porcelain-avatars';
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

if (location.search.startsWith('?room')) {
  root.render(<ToastProvider><main className="app t2-page" style={{ display: 'flex' }}><RoomCards /></main></ToastProvider>);
} else renderCards();
