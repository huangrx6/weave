import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/usage/styles/request-events.css';
import { createRoot } from 'react-dom/client';
import { RequestInspector } from '../../../web/src/shared/ui/ModelRequestTrace';
import type { RequestTrace, RequestTraceMessage } from '../../../web/src/types/chat-types';

const directory = '/Users/designer/.weave-dev/data/worktrees/c003f7ecb899/my8db2om-t9-thread-fa4e7b';
const branch = 'pi-team/t9-thread';
const noHistory = '[上下文控制：纯净无历史提问]\n请忽略此前所有对话记录，仅基于本次新问题直接作答。';
const legacy = `[Weave 智能体线程 #9]
- 线程类型：独立执行线程 (Standalone)
- 项目目录：${directory}
- 当前隔离分支：${branch}

[需要用户决定时]
只有遇到必须由用户决定的分歧、且无法安全继续时，才调用 team_ask_human。提供明确问题及候选方案，每项写明主要取舍。
若没有这个工具且确实需要用户决定，单独输出一个 pi-decision 围栏代码块，内容为 JSON {"question":"问题","options":["选项及取舍"]}。普通问答无需生成决策。

[本轮补充指令 · user_message]
${noHistory}

[本轮新问题]
你好啊`;
const context = `工作目录  ${directory} · 分支 ${branch}
仅在必须由用户决定才能安全继续时调用 team_ask_human，写明问题和各选项的取舍。无此工具时单独输出 pi-decision 围栏代码块，内容为 {"question":"问题","options":["选项及取舍"]}。`;
const current = `核对一下菜单。\n\n保留原来的快捷键。\n\n${context}`;
const replay = `${context}\n\n${noHistory}\n\n[本轮新问题]\n再试一次`;
const marker = '这两行是什么意思？\n\n[本轮补充指令 · user_message]\n[本轮新问题]\n你好啊';

const samples = { legacy, current, replay, marker, pasted: legacy, history: current };
type Scene = keyof typeof samples;
const probe = { copied: '', samples, show };
Object.assign(window, { probe });
Object.defineProperty(navigator, 'clipboard', { value: {
  async writeText(text: string) { probe.copied = text; },
} });
const root = createRoot(document.getElementById('root')!);
function show(scene: Scene, theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  probe.copied = '';
  const answer = '你好，需要我帮你做什么？';
  const turns = scene === 'history' ? [legacy, answer, current] : [samples[scene]];
  const messages: RequestTraceMessage[] = turns.map((text, index) => ({
    index, role: index === 1 ? 'assistant' : 'user', content: [{ type: 'text', text }],
  }));
  const assistantChars = scene === 'history' ? answer.length : 0;
  const estimatedChars = turns.join('').length;
  const trace: RequestTrace = {
    id: scene, conversationId: scene === 'pasted' ? 'ordinary-chat' : 'team-task-demo',
    requestId: 'demo-' + scene, taskId: 'demo', attempt: 1, createdAt: 1, truncated: false, messages,
    stats: {
      messageCount: messages.length, estimatedChars, assistantChars, userChars: estimatedChars - assistantChars,
      systemChars: 0, toolResultChars: 0, imageCount: 0, toolCallCount: 0, toolDefinitionCount: 0,
    },
  };
  root.render(<div className="req-detail-body" data-scene={scene} style={{ height: '100vh', background: 'var(--bg)' }}>
    <div className="req-detail-payload"><RequestInspector key={scene} trace={trace} fillHeight /></div>
  </div>);
}
show('legacy', 'dark');
