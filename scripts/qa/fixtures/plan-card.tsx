import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/conversation/styles/conversation-reply.css';
import '../../../web/src/features/team/styles/team-threads.css';
import { ConversationReply } from '../../../web/src/features/conversation/transcript/ConversationReply';
import { ReplyMarkdown } from '../../../web/src/features/conversation/transcript/ReplyMarkdown';
import { ReplyMetricsContext } from '../../../web/src/features/usage/ReplyMetrics';
import { ThreadMessageAuthor } from '../../../web/src/features/team/ThreadMessages';
import { ThreadAnswerActions } from '../../../web/src/features/team/ThreadAnswerActions';
import { ThreadPlanDecision } from '../../../web/src/features/team/ThreadDecisions';
import { groupReplyPlans } from '../../../web/src/features/team/thread-receipts';
import { TitleHints } from '../../../web/src/shared/ui/TitleHints';
import { installTextareaResize } from '../../../web/src/shared/lib/textarea-resize';
import '../../../web/src/features/team/styles/thread-reading.css';
import type { TeamPlanNode, TeamThread, TeamThreadEvent } from '../../../web/src/types/team';

const leader = { id: 'lead', roomId: 'room', engineId: 'pi-studio', model: '', isolation: 'workspace' } as TeamThread;
const bots = [{ id: 'research', name: '资料分析员' }, { id: 'review', name: '跨平台交互验收与代码审查员' }];
const research: TeamPlanNode = {
  key: 'research', botPresetId: 'research', title: '梳理当前项目 Computer Use 实现', writePaths: [],
  description: '以只读方式梳理当前仓库的 Computer Use 实现。从 electron/main/domains/desktop-control 的工具注册与 IPC 入口出发，追踪模型工具调用、会话审批、桌面观察与操作执行、macOS Swift helper 和 Windows helper 的分工。',
  acceptanceCriteria: '交付一份中文实现梳理报告，给出从工具注册到平台执行并回传结果的完整链路与关键源码路径，说明观察、点击、输入、滚动、拖拽等动作的核心机制，以及权限、审批与允许列表的关系。',
};
const review: TeamPlanNode = {
  key: 'review', botPresetId: 'review', title: '复核各平台执行路径与权限边界', dependsOnKeys: ['research'],
  description: '逐项复核报告与源码，补齐平台差异。', isolation: 'worktree', writePaths: ['docs/desktop-control.md'],
};
const plans: TeamThreadEvent[] = [[research], [research, review]].map((nodes, i) => ({
  id: i ? 'multi' : 'single', threadId: leader.id, kind: 'plan_proposal', turnNo: i + 1, createdAt: 6000, resolved: false,
  content: i ? '先梳理调用链，再复核平台差异并更新文档。'
    : '本任务需要从源码核实跨模块实现，当前在场的产品经理和界面设计师都不适合独立承担代码取证。建议邀请资料分析员一人负责，基于仓库源码交付一份 Computer Use 端到端实现梳理报告，不修改代码。',
  payload: { roomPlan: true, nodes, answerEventId: 'reply-' + i },
}));
const replies = groupReplyPlans(plans.flatMap((plan, i) => [{
  ...plan, kind: 'agent_turn' as const, id: 'reply-' + i, resolved: true,
  content: '已提交分工计划，等待你批准后开始。',
  payload: { turnMetrics: { avgTps: 170.8, totalTokens: 141030 } },
}, plan]));

installTextareaResize();
createRoot(document.getElementById('root')!).render(
  <main className="app" style={{ display: 'flex' }}>
    <TitleHints />
    <section className="t2-chat-shell">
      <div className="t2-chat-feed-wrap"><div className="t2-chat-feed"><div className="t2-chat-feed-inner">
        <ReplyMetricsContext.Provider value={{ id: 'usage', icon: 'activity' }}>
          {replies.entries.map(reply => <ConversationReply key={reply.id} id={'turn-' + reply.id} live={false}
            className="t2-msg t2-msg-agent" bodyClassName="t2-msg-agent-body" author={<ThreadMessageAuthor name="项目经理" />}
            footer={<>
              {replies.plansByAnswer.get(reply.id)?.map(event => <ThreadPlanDecision key={event.id} event={event} leader={leader} leadName="Weave"
                bots={bots} members={[]} engines={[]} busyAction="" onApprove={() => {}} onCancel={() => {}} />)}
              <ThreadAnswerActions event={reply} payload={reply.payload} engineId={leader.engineId} durationInHistory
                answer={reply.content} onRequests={() => {}} />
            </>}>
            <div className="t2-msg-markdown"><ReplyMarkdown>{reply.content}</ReplyMarkdown></div>
          </ConversationReply>)}
        </ReplyMetricsContext.Provider>
      </div></div></div>
    </section>
  </main>,
);
