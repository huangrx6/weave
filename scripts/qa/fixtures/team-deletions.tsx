import { useState } from 'react';
import { ChoiceGroup } from '../../../web/src/shared/ui/ChoiceGroup';
import { DiffAnnotationEditor } from '../../../web/src/shared/ui/DiffAnnotationThread';
import { createRoot } from 'react-dom/client';
import { TeamThreadDiffView } from '../../../web/src/features/team/TeamThreadDiffView';
import { TeamThreadTodoDrawer } from '../../../web/src/features/team/TeamThreadTodoDrawer';
import { useThreadTodo } from '../../../web/src/features/team/useThreadTodo';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

const calls: (string | number)[] = [];
async function deleteItem(id: string | number) {
  calls.push(id);
  if (calls.length === 1) throw new Error('模拟失败');
}
Object.assign(window, { calls, piApi: {
  conversationTodo: async () => null,
  conversationTodoHistory: async () => ({
    items: calls.length >= 2 ? [] : [{ planId: 42, title: '示例任务', tasks: [{ id: 1, subject: '检查文档', status: 'completed' }] }],
  }),
  conversationTodoHistoryDelete: ({ planId }: { planId: number }) => deleteItem(planId),
  reviewListAnnotations: async () => calls.length >= 2 ? [] : [{
    id: 'comment', filePath: 'demo.ts', side: 'right', startLine: 1, endLine: 1, body: '示例批注',
    status: 'draft', severity: 'suggestion', attachmentPath: 'demo.png',
  }],
  reviewDeleteAnnotation: deleteItem,
} });
const root = createRoot(document.getElementById('root')!);
function TodoFixture() {
  const todoState = useThreadTodo({ conversationId: 'demo', events: [], isRunning: false, drawerOpen: true });
  return <TeamThreadTodoDrawer threadTitle="示例" onClose={() => calls.push('closed')} todoState={todoState} />;
}
function ChoiceFixture() {
  const [tab, setTab] = useState(0);
  return <>
    <DiffAnnotationEditor filePath="demo.ts" side="right" onCancel={() => {}} onSubmit={() => {}} />
    <ChoiceGroup role="tablist" aria-orientation="vertical" aria-label="请求">
      {[0, 1, 2, 3].map(index => <button key={index} role="tab" aria-selected={tab === index}
        disabled={index === 1} onClick={() => setTab(index)}>{index}</button>)}
    </ChoiceGroup>
    <button>结束</button>
  </>;
}
if (location.hash === '#choices') {
  root.render(<ChoiceFixture />);
} else if (location.hash === '#todo') {
  root.render(<TodoFixture />);
} else {
  root.render(<ToastProvider><TeamThreadDiffView thread={{ id: 'thread' } as any} loading={false}
    onLocateReview={() => {}} onRefreshDiff={() => {}} diff={{
      patch: 'diff --git a/demo.ts b/demo.ts\n--- a/demo.ts\n+++ b/demo.ts\n@@ -1 +1 @@\n-before\n+after\n',
      files: [{ path: 'demo.ts', status: 'modified', added: 1, removed: 1 }],
    } as any} /></ToastProvider>);
}
