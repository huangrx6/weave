// Keep the real stylesheet cascade and the three reading containers. Only
// window services and the two equivalent message payloads are synthetic.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useAppAppearance } from '../../../web/src/shell/hooks/useAppAppearance';
import { CHAT_FONT_SIZE_RANGE, requestPreferenceUpdate } from '../../../web/src/shared/lib/preferences';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { ChatMessageView } from '../../../web/src/features/conversation/transcript/ChatMessage';
import { AssistantTurnView } from '../../../web/src/features/conversation/transcript/AssistantTurn';
import { ChatReplyProgress } from '../../../web/src/features/temporary-chat/ChatReply';
import { ConversationReply } from '../../../web/src/features/conversation/transcript/ConversationReply';
import { ThreadReplyProgress } from '../../../web/src/features/team/ThreadReplyProgress';
import '../../../web/src/features/team/styles/team-composer.css';
import { ReplyMarkdown } from '../../../web/src/features/conversation/transcript/ReplyMarkdown';
import { ThreadInput, ThreadMessageAuthor, ThreadTurnHeader } from '../../../web/src/features/team/ThreadMessages';
import { ThreadAnswerActions } from '../../../web/src/features/team/ThreadAnswerActions';
import { TeamWorkstreamBlock } from '../../../web/src/features/team/TeamTraceBlocks';
import type { RoomTraceStep } from '../../../web/src/features/team/room-trace-text';
import type { ChatMessage, ToolCallBlock } from '../../../web/src/types/chat-types';
import type { TeamThread } from '../../../web/src/types/team';
import '../../../web/src/features/team/styles/team-threads.css';
import '../../../web/src/features/team/styles/collaboration-pane.css';
import '../../../web/src/features/team/styles/thread-reading.css';
import '../../../web/src/features/temporary-chat/styles/temporary-chat-canvas.css';

Object.assign(window, { piApi: {
  platform: 'darwin', async setAppearance() {}, async menuBarSettings() {},
} });
const prompt = '帮我核对一下 Weave 的启动过程，窗口什么时候才会显示？';
const note = '我会先核对 Electron 的启动入口和预加载脚本，再检查主进程何时发出窗口就绪信号。';
const answer = [
  '### 窗口的显示时机',
  'Weave 在页面首次完成绘制后显示窗口。此时界面已经可以显示内容，但后台可能还在加载工作区。',
  '这两个步骤可以分开验证。**窗口就绪 Window ready** 只代表页面可以展示，用户数据由工作区单独加载。',
  '- 主进程创建窗口，等待 `ready-to-show` 事件。\n- 预加载脚本提供接口，页面按需读取项目数据。',
].join('\n\n');
const calls: ToolCallBlock[] = ['package.json', 'main.cjs'].map((path, index) => ({
  type: 'toolCall', id: 'call' + index, name: 'read', arguments: { path },
}));
const steps: RoomTraceStep[] = [
  { kind: 'text', id: 'note', text: note },
  ...calls.map(call => ({ kind: 'tool' as const, id: call.id, name: call.name,
    arguments: call.arguments, status: 'completed' as const, output: '已完成核对' })),
];
const start = Date.now() - 6000;
const messages: ChatMessage[] = [
  { role: 'assistant', timestamp: start + 1000, stopReason: 'toolUse', content: [{ type: 'text', text: note }, ...calls] },
  { role: 'assistant', timestamp: start + 6000, stopReason: 'stop', content: [{ type: 'text', text: answer }] },
];
const results = new Map<string, ChatMessage>(calls.map(call => [call.id, {
  role: 'toolResult', toolCallId: call.id, toolName: call.name, timestamp: start + 4000,
  content: [{ type: 'text', text: '已完成核对' }],
}]));
const user: ChatMessage = { role: 'user', timestamp: start, content: [{ type: 'text', text: prompt }] };
const cwd = '/example/weave';

function TeamRows({ member = false, live, hasAnswer = true }: { member?: boolean; live: boolean; hasAnswer?: boolean }) {
  const thread = { id: member ? 'member' : 'project', workspace: cwd, createdAt: start } as TeamThread;
  const [steering, setSteering] = useState(false);
  const author = <ThreadMessageAuthor engineId="pi-studio"
    name={member ? '前端开发' : hasAnswer ? '项目经理' : '跨平台应用与交互体验项目经理'}
    attempts={hasAnswer ? undefined : [{ id: 'previous', kind: 'agent_turn', threadId: thread.id, turnNo: 1,
      content: '已停止执行', payload: {}, resolved: true, createdAt: start - 60000 }]} />;
  const process = <TeamWorkstreamBlock steps={steps} thinking="" toolCalls={[]} isStreaming={live}
    hasText={hasAnswer} cwd={cwd} durationMs={6000} summarize={!live} />;
  return <>
    <div className={'t2-msg t2-msg-user' + (member ? ' collab-pane-prompt' : '')}>
      <ThreadInput thread={thread} cwd={cwd} text={prompt} />
    </div>
    <ConversationReply className="t2-msg t2-msg-agent" bodyClassName="t2-msg-agent-body" live={live}
      author={member ? author : <ThreadTurnHeader disabled={false} steering={steering}
        onSteer={live ? () => setSteering(value => !value) : undefined}
        onStop={live ? () => {} : undefined}>{author}</ThreadTurnHeader>}
      process={member ? process : <div id="turn-trace-project">{process}</div>}
      footer={!live && <ThreadAnswerActions payload={{}} engineId="pi-studio" durationInHistory
        answer={answer} onRequests={() => {}} />}>
      {hasAnswer && <div className="t2-msg-markdown"><ReplyMarkdown streaming={live}>{answer}</ReplyMarkdown></div>}
    </ConversationReply>
  </>;
}

function ProjectDock({ live, hasAnswer = true }: { live: boolean; hasAnswer?: boolean }) {
  return <>
    {live && <ThreadReplyProgress cwd={cwd} turns={[{
      id: 'run', threadId: 'sample', kind: 'agent_turn', turnNo: 1, createdAt: start, resolved: false,
      content: hasAnswer ? answer : '', payload: { streaming: true, steps: hasAnswer
        ? [...steps, { kind: 'text', id: 'body', text: answer }] : steps },
    }]} />}
    <form className="weave-composer weave-composer--chat" />
  </>;
}

function Comparison() {
  useAppAppearance();
  const [live, setLive] = useState(true);
  const [hasAnswer, setHasAnswer] = useState(true);
  useEffect(() => {
    requestPreferenceUpdate('reducedMotion', true);
    Object.assign(window, { probe: { setLive, setHasAnswer, preference: requestPreferenceUpdate, sizes: CHAT_FONT_SIZE_RANGE } });
  }, []);
  return <main className="app">
    <div className="spatial-shell">
      <div className="spatial-stage" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
        gridTemplateRows: 'auto minmax(0, 1fr)' }}>
        {['项目经理', '团队成员', '聊天空间'].map(name => <header key={name} style={{
          padding: 'var(--space-4) var(--page-padding)', color: 'var(--muted)', font: 'var(--font-label)',
          borderBottom: '1px solid var(--divider)',
        }}>{name}</header>)}
        <section data-chat="project" className="t2-chat-shell">
          <div className="t2-chat-feed-wrap"><div className="t2-chat-feed">
            <div className="t2-chat-feed-inner"><TeamRows live={live} hasAnswer={hasAnswer} /></div>
          </div></div>
          <ProjectDock live={live} hasAnswer={hasAnswer} />
        </section>
        <section data-chat="member" className="collab-pane">
          <div className="collab-pane-body"><div className="collab-pane-scroll">
            <div className="collab-pane-feed"><TeamRows member live={live} /></div>
          </div></div>
          <div className="collab-pane-compose"><ProjectDock live={live} /></div>
        </section>
        <section data-chat="temporary" className="temporary-chat">
          <div className="transcript-viewport"><div className="temporary-scroll"><div className="chat-column">
            <div className="messages temporary-messages">
              <div data-temp-outline-index="0"><ChatMessageView message={user} /></div>
              <AssistantTurnView bubble messages={messages} toolResults={results} startedAt={start} busy={live} />
            </div>
          </div></div></div>
          {live && <div className="temporary-composer-dock"><div className="composer-wrap">
            <ChatReplyProgress messages={[user, ...messages]} replies={messages}
              results={results} stopping={false} startedAt={start} />
            <div className="composer temporary-composer" />
          </div></div>}
        </section>
      </div>
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<ToastProvider><Comparison /></ToastProvider>);
