import React from 'react';
import { ConversationActionPalette } from '../../../web/src/features/conversation/actions/ConversationActionPalette';
import { conversationActions } from '../../../web/src/features/conversation/actions/conversation-actions';
import GitWorkspaceDialog from '../../../web/src/features/git/GitWorkspaceDialog';
import { RoundContextPicker } from '../../../web/src/features/team/RoundContextPicker';
import { TeamMergeConflictModal } from '../../../web/src/features/team/TeamMergeConflictModal';
import { CommandPalette } from '../../../web/src/shell/spatial/CommandPalette';
import { buildCommandPaletteItems } from '../../../web/src/shell/spatial/command-palette';
import { SpatialQuickDrawer } from '../../../web/src/shell/spatial/SpatialQuickDrawer';
import '../../../web/src/features/git/styles/statusbar-git-chip.css';
import '../../../web/src/features/team/styles/team-stage.css';
import '../../../web/src/shell/styles/spatial.css';

const noop = () => {};
const cwd = '/demo/atlas';
const paths = ['src/components/navigation/WorkspaceSwitcher.tsx', 'src/layout.ts', 'src/styles/sidebar.css'];
const rounds = [
  ['梳理导航结构', '项目与对话共用导航栏。'],
  ['列出切换项目需要保留的状态', '保留搜索和选中项。'],
  ['给切换菜单加入键盘操作', '支持方向键和回车。'],
  ['验证长项目名在窄窗口中的显示，并保留对话编号和当前状态', '已调整标题和辅助信息的显示优先级。'],
  ['检查滚动位置', '切换后选中项保持可见。'],
  ['补齐回归用例', '已覆盖空列表和多个项目。'],
].map(([prompt, content], i) => {
  const turnId = 'turn-' + i;
  const payload = i === 3 ? {
    todos: [{ subject: '核对窄窗布局', status: 'completed' }],
    toolCalls: [{ name: 'edit', status: 'completed', arguments: { path: paths[0] } }],
  } : {};
  return { id: 'round-' + i, turnId, prompt, status: 'answered',
    events: [{ id: turnId, kind: 'agent_turn', content, payload }] };
});
const path = new Set(rounds.map(round => round.turnId));
const history = { cwd, transcript: { rounds, byId: new Map(rounds.map(r => [r.turnId, r])) },
  context: { manual: false, path, included: path } };
function ContextExample() {
  const [open, setOpen] = React.useState(false);
  return <RoundContextPicker {...history} showTarget context={{ ...history.context, end: rounds.at(-1) }}
    open={open} onOpenChange={setOpen} onChange={noop} />;
}
const workspace = {
  route: { level: 'board', cwd, threadId: 'thread-0', tab: 'chat' },
  workspaces: [{ name: 'Atlas', cwd }, { name: '手册', cwd: '/demo/guide' }],
  threads: rounds.map(({ prompt }, i) => ({
    id: 'thread-' + i, workspace: cwd, title: prompt, seqNo: i + 1, updatedAt: i,
    displayState: i === 3 ? 'needs_you' : i === 4 ? 'running' : 'ready',
  })),
};
const items = buildCommandPaletteItems({ ...workspace, onOpenBoard: noop, onOpenProject: noop,
  contextActions: [
    { id: 'files', group: '操作', iconKey: 'files', title: '浏览项目文件', select: noop },
    { id: 'inbox', group: '操作', iconKey: 'inbox', title: '打开收件箱', select: noop },
    { id: 'settings', group: '操作', iconKey: 'settings', title: '打开设置', select: noop },
  ],
});

export const cases = {
  51: { render: () => <ConversationActionPalette loading={false} onClose={noop} onExecute={async () => {}}
    actions={conversationActions({ sessionId: 'demo', workspace: cwd, running: false, loading: false,
      hasMessages: true, hasChildren: false, hasExtensions: true })} /> },
  52: {
    render: () => <GitWorkspaceDialog cwd={cwd} page="changes" repository={{ id: 'atlas', name: 'Atlas', root: cwd }} onClose={noop} />,
    api: { gitWorkspaceRead: async (_, request) => {
      if (request.kind === 'state') return {
        root: cwd, branch: 'feature/project-navigation', head: 'abcdef12',
        files: paths.map((path, i) => ({ path, index: i ? ' ' : 'M', worktree: i ? 'M' : ' ', conflict: false })),
      };
      if (request.kind === 'diff') return {
        path: request.path, label: request.path, status: 'modified', added: 1, removed: 1, completeCounts: true,
        patch: '@@ -1,3 +1,3 @@\n export function showNavigation(width) {\n-  return width > 720;\n+  return width > 640;\n }\n',
      };
      throw new Error('Unexpected Git read ' + request.kind);
    } },
  },
  56: { render: ContextExample, open: 'css=.round-context-trigger button:first-child' },
  58: { render: () => <TeamMergeConflictModal taskSeqNo={32} taskTitle={rounds[3].prompt} onClose={noop}
    onDiscardWorktree={noop} onApplyResolved={async () => {}} report={{
      threadId: 'thread-0', baseBranch: 'main', branchName: 'feature/project-navigation',
      conflicts: paths.slice(0, 2).map(filePath => ({
        filePath, kind: 'both_modified', oursLabel: 'main', theirsLabel: 'feature/project-navigation',
        baseContent: '', oursContent: 'const compact = width < 720;\n', theirsContent: 'const compact = width < 640;\n',
      })),
    }} /> },
  60: { render: () => <CommandPalette items={items} onClose={noop} /> },
  62: { render: () => <SpatialQuickDrawer {...workspace} mode="boards" onNavigate={noop} onClose={noop} /> },
};
