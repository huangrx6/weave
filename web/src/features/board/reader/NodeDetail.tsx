import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Copy, FileText, GitBranchPlus, Maximize2, Minimize2, Network, Pause, Play, RefreshCw, Square, X } from 'lucide-react';
import { errorText } from '../../../shared/lib/error-text';
import { useToast } from '../../../shared/ui/Toast';
import type { BoardCard, ExplanationPayload, SourceBody, WorkspaceBoardProps } from '../space/board-contract';
import type { BoardSession } from '../space/board-session';
import { materialKey } from '../space/materials';
import { NodeAuthor } from '../space/NodeAuthor';
import { ResumeConfirmation } from '../space/ResumeConfirmation';
import { visiblePassages } from '../space/source-selection';
import { diagramAnchor, diagramVersions } from './diagram';
import { DiagramView } from './DiagramView';
import './styles/node-detail.css';

type Props = Pick<WorkspaceBoardProps, 'models' | 'defaultModel' | 'onRead'> & {
  body: SourceBody;
  card?: BoardCard;
  session: BoardSession;
  startDiagram: boolean;
  onClose: () => void;
  tools: ReactNode;
  children: ReactNode;
};

export function NodeDetail({ session, body, card, children, startDiagram, models, defaultModel, onRead, onClose, tools }: Props) {
  const { readOnly, explanations } = useSyncExternalStore(session.subscribe, session.snapshot);
  const [diagram, setDiagram] = useState(startDiagram);
  const [expanded, setExpanded] = useState(false);
  const [resume, setResume] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const toast = useToast();
  const [fallback, setFallback] = useState<string>();
  const { latest, complete, previous } = diagramVersions(explanations, body);
  const state = latest?.state;
  const running = state === 'running' || state === 'queued';
  const failed = state === 'failed' || state === 'stopped';
  const result = failed && complete ? complete : latest ?? complete;
  const backup = result === complete ? previous : complete;
  const current = fallback && fallback === result?.versionId && backup ? backup : result;
  const ready = body.status === 'complete';
  const canGenerate = ready && !readOnly && !pending && !running && state !== 'stopping' && state !== 'unknown';
  const [visited, setVisited] = useState(startDiagram);
  function show() {
    setDiagram(true);
    setVisited(true);
  }
  async function act(action: 'generate' | 'pause' | 'stop' | 'inspect') {
    if (submitting.current || readOnly) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      if (action !== 'generate') {
        if (latest) await session.controlDiagram(latest.requestId, action);
        return;
      }
      if (!canGenerate) return;
      show();
      const model = models?.find(item => item.id === defaultModel)?.id || models?.[0]?.id || defaultModel;
      if (!model) throw Error('请先配置可用的图解模型');
      const anchor = diagramAnchor(body);
      const plan: ExplanationPayload = { purpose: 'explanation', mode: 'iui', anchor, model, extras: [] };
      await session.flush();
      const preview = await session.previewExplanation(plan, latest?.targetId);
      const issue = preview.issue || preview.items.find(item => item.issue)?.issue;
      if (issue || preview.items.length !== 1 || materialKey(preview.items[0].ref) !== materialKey(anchor)) {
        throw Error(issue || '来源已变化，请重新打开节点');
      }
      await session.submitExplanation(preview.previewId, plan);
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); submitting.current = false; }
  }
  function copy() {
    const passages = visiblePassages(body);
    const answers = passages.filter(item => item.role !== 'question');
    const text = (answers.length && !body.ranges ? answers : passages).map(item => item.text).join('\n\n');
    if (text) void navigator.clipboard.writeText(text).then(() => toast.success('已复制原文')).catch(toast.error);
  }
  const status = error || (pending && !latest ? '正在准备图解…' : state === 'running' ? '正在绘制…'
    : state === 'queued' ? '排队中' : state === 'stopping' ? '正在中断…'
    : state === 'unknown' ? '结果待确认' : state === 'paused' ? '已暂停'
    : failed ? (state === 'failed' ? '生成失败' : '已停止') + (complete ? '，已保留上次图解' : '') : '');
  return <div className="ws-detail" data-expanded={expanded}>
    <header className="ws-round-head">
      <NodeAuthor source={body} card={card} />
      {tools}
      <button className="icon-button" aria-label={expanded ? '还原大小' : '放大节点'} onClick={() => setExpanded(!expanded)}>
        {expanded ? <Minimize2 /> : <Maximize2 />}
      </button>
      <button className="icon-button" aria-label="收起节点" onClick={onClose}><X /></button>
    </header>
    <div className="ws-detail-original" hidden={diagram}>{children}</div>
    <section className="ws-detail-diagram" aria-label="节点图解" hidden={!diagram}>
      {(status || current !== result) && <div className="ws-diagram-status" role="status">
        {current !== result ? '正在查看上次图解' : status}
        {current !== result && <button className="text-button" onClick={() => setFallback(undefined)}>返回最新图解</button>}
      </div>}
      {resume && resume === latest?.requestId && !readOnly
        ? <ResumeConfirmation session={session} requestId={resume} onClose={() => setResume(undefined)}
            onResumed={() => setResume(undefined)} />
        : visited && current ? <DiagramView key={current.versionId} row={current} session={session} onClose={onClose}
            onPrevious={backup && current === result ? () => setFallback(current.versionId) : undefined} />
        : !status && <div className="ws-diagram-empty"><Network aria-hidden />
            {readOnly ? '此节点还没有图解' : '根据原文生成图解，可随时切回原文。'}
          </div>}
    </section>
    <footer className="ws-detail-actions">
      <div role="group" aria-label="阅读方式">
        <button className="secondary-button" type="button" aria-pressed={!diagram} onClick={() => setDiagram(false)}><FileText />原文</button>
        <button className="secondary-button" type="button" aria-pressed={diagram} disabled={!ready && !current} onClick={show}><Network />图解</button>
      </div>
      {!diagram && <button className="secondary-button" type="button" onClick={copy} disabled={!ready}><Copy />复制原文</button>}
      {canGenerate && (!latest || (diagram && state !== 'paused')) &&
        <button className="secondary-button" type="button" onClick={() => void act('generate')}>
          {current ? <><RefreshCw />重新生成</> : <><Network />生成图解</>}
        </button>}
      {diagram && running && !readOnly && <>
        <button className="secondary-button" disabled={pending} onClick={() => void act('pause')}><Pause />暂停</button>
        <button className="secondary-button" disabled={pending} onClick={() => void act('stop')}><Square />停止</button>
      </>}
      {diagram && state === 'unknown' && !readOnly &&
        <button className="secondary-button" disabled={pending} onClick={() => void act('inspect')}><RefreshCw />查验结果</button>}
      {diagram && latest && state === 'paused' && !readOnly && !resume &&
        <button className="secondary-button" onClick={() => setResume(latest.requestId)}><Play />继续生成</button>}
      {ready && !readOnly && <button className="secondary-button ws-branch" type="button" onClick={() => onRead(body, 'followUp')}>
        <GitBranchPlus />追问
      </button>}
    </footer>
  </div>;
}
