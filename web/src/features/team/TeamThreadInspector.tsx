import { PathLabel } from '../../shared/files/PathLabel';
import {
  ChevronRight,
  Database,
  FolderOpen,
  FileText,
  Pencil,
  RotateCcw,
  X,
} from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { useId, useMemo, useRef, useState } from 'react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type {
  TeamBlackboardEntry,
  TeamRoomBoard,
  TeamThread,
  TeamThreadEvent,
} from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { DISPLAY_STATE_LABEL, formatRelativeTime, workspaceLabel } from './team-display';
import { receiptFailed } from './thread-receipts';
import { RoomHandoffs } from './RoomHandoffs';
import type { TeamParticipants } from './member-identity';

export function TeamThreadInspector({
  thread,
  children,
  blackboard,
  events,
  roomBoard,
  people,
  onMember,
  onSummary,
  onClose,
  onRefresh,
}: {
  thread: TeamThread;
  children: TeamThread[];
  blackboard: TeamBlackboardEntry[];
  events: TeamThreadEvent[];
  roomBoard?: TeamRoomBoard;
  people?: TeamParticipants;
  onMember?: (memberId: string, answerId?: string, taskId?: string) => void;
  onSummary?: (answerId: string) => void;
  onClose: () => void;
  onRefresh: () => Promise<void> | void;
}) {
  const toast = useToast();
  const discard = useActionConfirmation();
  const rootThreadId = thread.parentThreadId || thread.id;
  // A member can publish several keys and the same key may be reused in a later round.
  const receipts = useMemo(() => {
    const latest = new Map<string, TeamThreadEvent['payload']>();
    for (const event of events) {
      const { blackboardKey } = event.payload;
      if (event.kind === 'child_receipt' && !receiptFailed(event) && typeof blackboardKey === 'string' && blackboardKey) {
        latest.set(blackboardKey, event.payload);
      }
    }
    return latest;
  }, [events]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState('');
  const jsonInput = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const [savingKey, setSavingKey] = useState('');
  const [rerunningId, setRerunningId] = useState('');
  const [artifactPreview, setArtifactPreview] = useState<{
    entryId: string;
    ref: string;
    content: string;
    truncated?: boolean;
  } | null>(null);

  async function canLeaveEdit() {
    if (savingKey) return false;
    if (thread.groupMerged || !editingKey) return true;
    const entry = blackboard.find(item => item.key === editingKey);
    if (entry && summaryDraft === (entry.summary || '') && jsonDraft === JSON.stringify(entry.data || {}, null, 2)) return true;
    return discard.confirm({
      title: '放弃修改？', description: `「${editingKey}」的摘要和数据尚未保存。`,
      kind: 'discard', tone: 'danger', confirmLabel: '放弃修改',
    });
  }

  async function startEdit(entry: TeamBlackboardEntry) {
    if (!await canLeaveEdit()) return;
    setEditingKey(entry.key);
    setJsonError('');
    setSummaryDraft(entry.summary || '');
    setJsonDraft(JSON.stringify(entry.data || {}, null, 2));
  }

  async function cancelEdit() {
    if (await canLeaveEdit()) setEditingKey(null);
  }

  async function saveEdit(entry: TeamBlackboardEntry) {
    if (savingKey) return;
    let parsedData: Record<string, unknown>;
    try {
      const raw = JSON.parse(jsonDraft || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        setJsonError('请填写 JSON 对象，例如 { "count": 1 }。');
        jsonInput.current?.focus();
        return;
      }
      parsedData = raw as Record<string, unknown>;
    } catch {
      setJsonError('JSON 格式有误，请检查引号、逗号和括号。');
      jsonInput.current?.focus();
      return;
    }
    setSavingKey(entry.key);
    try {
      await window.piApi.teamBlackboardUpsert(rootThreadId, {
        key: entry.key,
        producerThreadId: entry.producerThreadId || thread.id,
        summary: summaryDraft.trim() || entry.summary,
        data: parsedData,
        artifacts: entry.artifacts,
        codeRef: entry.codeRef,
      });
      setEditingKey(null);
      toast.success('共享产物已更新');
      await onRefresh();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSavingKey('');
    }
  }

  async function handleRerunWorker(targetThreadId: string, label: string) {
    setRerunningId(targetThreadId);
    try {
      await window.piApi.teamThreadRerunBlackboard(targetThreadId);
      toast.success(`已用最新黑板重跑「${label}」`);
      await onRefresh();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setRerunningId('');
    }
  }

  async function handleOpenArtifact(entryId: string, ref: string) {
    try {
      const res = await window.piApi.teamBlackboardReadArtifact(rootThreadId, ref);
      setArtifactPreview({
        entryId, ref,
        content: res.content || '',
        truncated: res.truncated,
      });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  function findDependentWorkers(key: string): TeamThread[] {
    const candidates = children.length > 0 ? children : [thread];
    return candidates.filter((t) =>
      (t.inputKeys || []).some((inputKey) => inputKey === key || inputKey.startsWith(`${key}.`)),
    );
  }

  function references(entry: TeamBlackboardEntry) {
    const id = entry.roomTaskId || entry.key;
    return <>
      <ResultReferences entry={entry} onOpen={ref => handleOpenArtifact(id, ref)} />
      {artifactPreview?.entryId === id && (
        <div className="t2-artifact-viewer">
          <div className="t2-artifact-viewer-head">
            <PathLabel path={artifactPreview.ref} />
            <button type="button" className="icon-button is-compact" aria-label="关闭产物预览" onClick={() => setArtifactPreview(null)}>
              <X size={12} />
            </button>
          </div>
          <pre className="t2-artifact-content">{artifactPreview.content}</pre>
          {artifactPreview.truncated && (
            <div className="t2-muted">内容已截断展示</div>
          )}
        </div>
      )}
    </>;
  }

  function renderLegacyBoard() {
    return <>
      <div className="t2-bb-overview">
        <span>{blackboard.length} 项产物</span>
        {!!thread.inputKeys?.length && <span>已引用 <code>{thread.inputKeys.join(', ')}</code></span>}
      </div>
      {blackboard.length === 0 ? (
        <p className="panel-block t2-insp-empty">
          子任务提交的结果会显示在这里。
        </p>
      ) : (
        <div className="panel-stack t2-bb-list">
          {blackboard.map((entry) => {
            const editing = !thread.groupMerged && editingKey === entry.key;
            const dependents = thread.groupMerged ? [] : findDependentWorkers(entry.key);
            const receipt = receipts.get(entry.key);
            const taskTitle = receipt && receipt.childThreadId === entry.producerThreadId && typeof receipt.childTitle === 'string'
              ? receipt.childTitle.trim() : '';
            const title = taskTitle || entry.key;
            const count = Object.keys(entry.data || {}).length;
            return (
              <article key={entry.key} className="panel-block t2-bb-card" aria-label={title}>
                <div className="panel-block t2-bb-card-head">
                  {taskTitle ? <strong>{taskTitle}</strong> : <code className="t2-bb-key" title={entry.key}>{entry.key}</code>}
                  {!editing && <div className="t2-bb-head-actions">
                    <span>{formatRelativeTime(entry.updatedAt)}</span>
                    {!thread.groupMerged && (
                      <button
                        type="button"
                        className="t2-bb-edit"
                        aria-label={`编辑「${title}」`}
                        disabled={!!savingKey}
                        onClick={() => void startEdit(entry)}
                      >
                        <Pencil size={13} aria-hidden />编辑
                      </button>
                    )}
                  </div>}
                  {editing && taskTitle && <code className="t2-bb-key" title={entry.key}>{entry.key}</code>}
                </div>

                {editing ? (
                  <form className="t2-bb-editor" onSubmit={e => { e.preventDefault(); void saveEdit(entry); }}>
                    <label>
                      结论摘要
                      <textarea autoFocus rows={2} disabled={!!savingKey}
                        value={summaryDraft} placeholder="简述结果"
                        onChange={e => setSummaryDraft(e.target.value)} />
                    </label>
                    <label>
                      结构化数据（JSON）
                      <textarea className="t2-bb-json-input" ref={jsonInput} rows={7} spellCheck={false}
                        disabled={!!savingKey} value={jsonDraft} aria-invalid={!!jsonError}
                        aria-describedby={jsonError ? errorId : undefined}
                        onChange={e => { setJsonDraft(e.target.value); setJsonError(''); }} />
                    </label>
                    {jsonError && <span className="t2-bb-error" id={errorId} role="alert">{jsonError}</span>}
                    <div className="t2-bb-editor-actions">
                      <button type="button" className="secondary-button" disabled={!!savingKey}
                        onClick={() => void cancelEdit()}>取消</button>
                      <button type="submit" className="primary-button" disabled={!!savingKey}>
                        {savingKey ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {entry.summary && <p className="t2-bb-summary">{entry.summary}</p>}
                    {references(entry)}
                    {count > 0 ? (
                      <details className="t2-bb-data">
                        <summary className="t2-bb-data-toggle">
                          <ChevronRight size={12} className="t2-bb-data-chevron" aria-hidden="true" />
                          <span>结构化数据</span>
                          <span className="t2-bb-data-count">{count}</span>
                          {taskTitle && <code className="t2-bb-key" title={entry.key}>{entry.key}</code>}
                        </summary>
                        <pre className="t2-bb-json">{JSON.stringify(entry.data, null, 2)}</pre>
                      </details>
                    ) : taskTitle && <code className="t2-bb-key" title={entry.key}>{entry.key}</code>}
                    {dependents.length > 0 && (
                      <div className="t2-bb-rerun-pills">
                        {dependents.map((dep) => (
                          <button
                            key={dep.id}
                            type="button"
                            className="t2-bb-rerun-pill"
                            title={`用最新黑板重跑「${dep.title}」`}
                            disabled={rerunningId === dep.id}
                            onClick={() => void handleRerunWorker(dep.id, dep.title)}
                          >
                            <RotateCcw size={11} aria-hidden="true" />
                            <span>{rerunningId === dep.id ? `重跑 ${dep.title}…` : `重跑 ${dep.title}`}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>;
  }

  return (
    <SideDrawer layout="reading" label="共享产物" icon={Database} onClose={onClose} beforeEscape={() => {
      if (artifactPreview || !jsonInput.current?.form?.contains(document.activeElement)) return false;
      void cancelEdit();
      return true;
    }} beforeClose={() => {
      if (!thread.roomId && artifactPreview) { setArtifactPreview(null); return false; }
      return canLeaveEdit();
    }}>
      {({ expanded, requestClose }) => <>
        <div className="t2-inspector-scroll" id="thread-inspector">
          <header className="panel-block t2-insp-identity">
            <div>
              <FolderOpen size={14} aria-hidden="true" />
              <span title={thread.workspace}>{workspaceLabel(thread.workspace)}</span>
              <span className="t2-seq">#{thread.seqNo}</span>
              <span className="t2-thread-status-pill" data-tone={thread.displayState === 'needs_you' ? 'warning' : thread.displayState}>
                <span className="t2-status-pill-dot" />
                {thread.groupMerged ? '已整组合入' : DISPLAY_STATE_LABEL[thread.displayState]}
              </span>
            </div>
            <h2>{thread.title}</h2>
          </header>
          <section className="t2-insp-section t2-insp-board">
            {thread.roomId ? (
              <RoomHandoffs roomId={thread.roomId} board={roomBoard} events={events} blackboard={blackboard}
                people={people} onMember={onMember} onSummary={onSummary}
                navigate={action => expanded ? requestClose(action) : action()}
                references={references} />
            ) : renderLegacyBoard()}
          </section>
        </div>
        {discard.dialog}
      </>}
    </SideDrawer>
  );
}

function ResultReferences({ entry, onOpen }: { entry: TeamBlackboardEntry; onOpen: (ref: string) => void }) {
  return <>
    {entry.codeRef?.branch && (
      <div className="t2-bb-coderef">
        <BranchIcon size={11} aria-hidden="true" />
        <PathLabel path={entry.codeRef.branch} />
        {entry.codeRef.commit && <code>{entry.codeRef.commit.slice(0, 7)}</code>}
      </div>
    )}
    {!!entry.artifacts?.length && (
      <div className="t2-bb-artifacts">
        {entry.artifacts.map(art => (
          <button key={art.ref} type="button" className="t2-chip" title={art.desc || art.ref} onClick={() => onOpen(art.ref)}>
            <FileText size={11} />
            <PathLabel path={art.ref} />
          </button>
        ))}
      </div>
    )}
  </>;
}
