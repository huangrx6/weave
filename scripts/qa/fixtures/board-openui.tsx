import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/features/team/styles/board.css';
import type { TeamThreadEvent } from '../../../web/src/types/team';
import { BoardTurnDetail } from '../../../web/src/features/team/BoardTurnDetail';
import { publicAttempt } from '../../../web/src/features/team/board-reading';
import { BoardReading } from '../../../web/src/features/team/BoardReading';
import type { OpenUIBoard } from '../../../web/src/features/team/board-reading';
import type { BoardRound } from '../../../web/src/features/team/board';

const root = createRoot(document.getElementById('root')!);
const actions: unknown[] = [];

const store = { doc: null as unknown, revision: 0 };
Object.assign(window, { piApi: {
  async teamBoardWhiteboard() { return structuredClone(store); },
  async teamBoardSaveWhiteboard(threadId: string, id: string, revision: number, doc: unknown) {
    if (threadId !== 'fixture' || id !== 'answer' || revision !== store.revision) throw new Error('Bad write');
    store.doc = structuredClone(doc);
    return ++store.revision;
  },
  async teamSettings() { return { boardAutoDraw: false }; },
  async models() { return { enabled: [], models: [] }; },
  async conversationTitleSettings() { return {}; },
}, store });

function show(scene: OpenUIBoard, preview = false, streaming = false, attachment = false, local = '', live = false) {
  const readingLog = [{ kind: 'diagram', at: 1, alt: scene.alt, phase: 'final', model: 'Fixture', outcome: streaming ? 'pending' : 'applied', ids: ['answer'], scene }];
  const round = {
    id: 'test', turnId: 'answer', prompt: scene.alt, source: local || '原文', status: 'answered',
    userImages: attachment ? [{ assetId: 'logo' }] : [],
    attempts: [publicAttempt({ id: 'answer', createdAt: 1, kind: 'agent_turn', content: local || '原文', resolved: !live, payload: local ? { boardPresentation: live ? readingLog[0] : null } : { readingLog } } as TeamThreadEvent)],
  } as BoardRound;
  root.render(<div className="spatial-shell" style={{ display: 'block', padding: 20, height: '100vh', overflow: 'auto' }}>
    {preview ? <div style={{ height: 388 }}><BoardReading round={round} preview live={live} onCardAction={action => actions.push(action)} /></div> :
      <BoardTurnDetail title={round.prompt} initialView="diagram" round={round} threadId="fixture" live={live}
        explicitFiles={[]} extractedPaths={[]} images={attachment ? { logo: '/assets/pi-mark.svg' } : {}} onSelect={() => {}} onRemoveFile={async () => {}}
        onOpenFile={file => actions.push(file)} onCardAction={action => actions.push(action)}
        close={() => {}} onRegenerate={() => actions.push('regenerate')} />}
  </div>);
}
Object.assign(window, { show, actions });

// Keep the same mounted reading while individual Durable snapshots arrive.
function execution(payload: TeamThreadEvent['payload'], live: boolean, preview = true, content = '', prompt = '校验检索逻辑') {
  const round = {
    id: 'motion', turnId: 'run', prompt, source: content, status: live ? 'working' : 'answered',
    attempts: [publicAttempt({ id: 'run', createdAt: 1, kind: 'agent_turn', content, resolved: !live, payload } as TeamThreadEvent)],
  } as BoardRound;
  root.render(<div className="spatial-shell" style={{ display: 'block', padding: 20, height: '100vh', overflow: 'auto' }}>
    <BoardReading round={round} live={live} preview={preview}
      turnEvent={{ id: 'run', payload } as TeamThreadEvent} cwd="/project"
      onOpenFile={file => actions.push(file)} />
  </div>);
}
Object.assign(window, { execution });

// Deliberately no user_message or agent_turn. Plans can arrive before the first answer.
async function reviewPlan(withAnswer = false) {
  const { BoardView } = await import('../../../web/src/features/team/BoardView');
  const { ToastProvider } = await import('../../../web/src/shared/ui/Toast');
  const title = '为接口添加缓存和过期检查';
  const detail = {
    thread: { id: 'review', workspace: '/project', title, displayState: 'needs_you', internalSubstate: 'awaiting_plan' },
    children: [],
    events: [
      ...(withAnswer ? [
        { id: 'q', kind: 'user_message', content: title, resolved: true, payload: {} },
        { id: 'a', kind: 'agent_turn', content: '先实现缓存，再检查过期行为。', resolved: true, payload: { userEventId: 'q' } },
      ] : []),
      { id: 'proposal', kind: 'plan_proposal', content: '待确认', resolved: false, payload: { nodes: [
        { key: 'store', title: '添加缓存层', description: '按请求地址保存响应和过期时间。' },
        { key: 'checks', title: '验证过期策略', description: '检查过期前后两次读取的结果。', dependsOnKeys: ['store'] },
      ] } },
    ],
  } as import('../../../web/src/types/team').TeamThreadDetail;
  const unexpected = async () => { throw new Error('Unexpected execution'); };
  root.render(<ToastProvider><div className="spatial-shell" style={{ display: 'flex', height: '100vh' }}>
    <BoardView key={String(withAnswer)} detail={detail} busy={false} diff={null} modelPicker={null}
      onApprovePlan={unexpected} onResolvePermission={unexpected} onRetry={unexpected} onSendFeedback={unexpected}
      onOpenChat={unexpected} onOpenDiff={unexpected} onOpenChildThread={unexpected} onDecide={unexpected} />
  </div></ToastProvider>);
}
Object.assign(window, { reviewPlan });

async function codeReview(phase = 'diff') {
  const { TeamThreadDiffView } = await import('../../../web/src/features/team/TeamThreadDiffView');
  await import('../../../web/src/features/team/styles/team-threads.css');
  const { BoardView } = await import('../../../web/src/features/team/BoardView');
  const { ToastProvider } = await import('../../../web/src/shared/ui/Toast');
  const title = '为录音列表添加缓存和过期检查';
  const filePath = 'src/recordings/cache.ts';
  const detail = {
    thread: { id: 'review', workspace: '/project', title, displayState: 'ready' },
    children: [],
    events: [
      { id: 'q', kind: 'user_message', content: title, resolved: true, payload: {} },
      { id: 'a', kind: 'agent_turn', content: '已为录音列表加入 5 分钟缓存。过期后重新请求列表，切换工作区时保留各自的分页位置。', resolved: true, payload: { userEventId: 'q' } },
      { id: 'old', kind: 'system_notice', createdAt: 1800000000000, content: '', resolved: true, payload: {
        reviewVerdict: 'commented', reviewerName: '独立审查', summary: '需覆盖过期边界。', notesCount: 1,
      } },
      { id: 'new', kind: 'system_notice', createdAt: 1800000600000, content: '', resolved: true, payload: {
        reviewId: 'run-2', answerEventId: 'a', reviewVerdict: 'changes_requested', reviewerName: '独立审查',
        summary: '缓存命中与过期逻辑已通过测试。切换工作区后仍可能读到上一空间的录音列表，合并前需要隔离缓存。', notesCount: 3,
        reviewNotes: [
          { filePath: 'tests/recordings.test.ts', startLine: 56, severity: 'suggestion', body: '补充一条跨工作区切换的回归测试，验证返回原工作区后仍能命中缓存。' },
          { filePath, startLine: 38, endLine: 44, severity: 'must_fix', body: '缓存键只使用了页码。请把 `workspaceId` 加入缓存键，并在退出工作区时清理旧条目。' },
          { filePath, startLine: 72, severity: 'question', body: '用户手动刷新时，是否应该跳过缓存，直接获取最新列表？' },
        ],
      } },
    ],
  } as import('../../../web/src/types/team').TeamThreadDetail;
  const diff = { threadId: 'review', files: [{ path: filePath, status: 'modified', added: 5, removed: 1, binary: false }], patch: '' } as import('../../../web/src/types/team').TeamThreadDiff;
  const progress = { active: true, stage: 'reading', reviewId: 'run-2', reviewerName: '独立审查',
    filesCount: 2, answerEventId: 'a', startedAt: Date.now() - 32000, detail: '正在查阅相关代码…' } as const;
  if (phase !== 'done') detail.events.pop();
  const unexpected = async () => { throw new Error('Unexpected execution'); };
  root.render(<ToastProvider><div className="spatial-shell" style={{ display: 'flex', height: '100vh' }}>
    <div className="board-panel" hidden={phase === 'diff'}>
    <BoardView key="code-review" detail={detail} busy={false} diff={diff} modelPicker={null}
      focusRequest={phase === 'focus' ? { id: 'review:run-2', seq: 1 } : undefined}
      reviewProgress={phase === 'done' ? null : progress}
      onApprovePlan={unexpected} onResolvePermission={unexpected} onRetry={unexpected} onSendFeedback={unexpected}
      onOpenChat={unexpected} onOpenDiff={path => { document.body.dataset.reviewFile = path; }}
      onOpenChildThread={unexpected} onDecide={unexpected} />
    </div>
    {phase === 'diff' && <TeamThreadDiffView thread={detail.thread} diff={diff} loading={false}
      reviewProgress={progress} onLocateReview={id => { if (id === 'run-2') void codeReview('focus'); }}
      onSubmittedBatch={unexpected} onRefreshDiff={unexpected} />}
  </div></ToastProvider>);
}

async function longFile() {
  const { BoardAnswerFiles } = await import('../../../web/src/features/team/BoardAnswerFiles');
  const path = 'tests/unit/access/test_stage4_shares_assignments_download_ban.py';
  const targets = [{ path, label: path }];
  root.render(<div className="spatial-shell" style={{ display: 'block', padding: 20 }}>
    <div className="board-graph"><article className="board-reading" data-preview="true">
      <BoardAnswerFiles preview tools={[]} targets={targets} changes={{ targets,
        files: [{ path, status: 'added', added: 1, removed: 0, binary: false }], open: path => actions.push(path) }} />
    </article></div>
  </div>);
}
Object.assign(window, { codeReview, longFile });
