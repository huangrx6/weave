import { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkCheck, Lightbulb, Plus, Send } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import '../team/styles/role-memory.css';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { ChatMemoryItem, ChatMemoryRequest, ChatMemorySuggestion, ChatMemoryView } from '../../types/chat-memory';
import type { TemporaryChatSummary } from '../../types/chat-types';
import './styles/chat-memory.css';

export type MemorySelection = { chatId: string; requestId: string; draft?: string; example?: string; receipt?: boolean };
type Change<T> = T extends { revision: number } ? Omit<T, 'botId' | 'chatId' | 'revision'> : never;
type Editor = {
  initial: string; id?: string; accept?: boolean; sourceRequestId?: string; revision: number;
  replaces?: ChatMemorySuggestion['replaces']; example?: string;
};

// Only fixed phrases can enter the draft. Names, numbers and excerpts stay
// in the local preview, even when a selection includes a project update.
export function styleDraft(example: string) {
  const lines = example.split(/\n+/u).map(line => line.trim()).filter(Boolean);
  const headings = lines.map(line => /^(成果|进展|问题|风险|计划|下周计划|待确认|下一步)[：:]/u.exec(line)?.[1]);
  const labels = [...new Set(headings.filter(Boolean))];
  if (labels.length >= 2) return '用“' + labels.join('、') + '”作小标题，分项说明。';
  if (lines.length > 1) {
    if (lines.every(line => /^[一二三四五六七八九十\d]+[.、）)]/u.test(line))) return '按顺序编号，每项单独一行。';
    return '分行列出要点，每行只说一件事。';
  }
  if (/^[^。！？：:]{1,12}[：:]/u.test(example)) return '先写简短的小标题，再用冒号引出说明。';
  return example.length <= 45 ? '用简短的句子表达要点。' : '';
}

export function useChatMemory(botId?: string, chatId?: string, receiptRequestId?: string) {
  const key = JSON.stringify([botId, chatId, receiptRequestId]);
  const [result, setResult] = useState<{ key: string; view?: ChatMemoryView; error?: string }>();
  const request = useRef(0);
  const refresh = useCallback(() => {
    if (!botId) return;
    const token = ++request.current;
    void window.piApi.chatMemory({ botId, chatId, receiptRequestId }).then(view => {
      if (token === request.current) setResult({ key, view });
    }).catch(cause => {
      if (token === request.current) setResult(previous => ({ key, view: previous?.key === key ? previous.view : undefined, error: errorText(cause) }));
    });
  }, [botId, chatId, receiptRequestId, key]);
  useEffect(() => {
    if (!botId) return;
    refresh();
    const unsubscribe = window.piApi.onTemporary(event => {
      if ((event.type === 'memory' && event.botId === botId)
        || ((event.type === 'done' || event.type === 'deleted') && event.id === chatId)) refresh();
    });
    return () => { request.current++; unsubscribe(); };
  }, [refresh, botId, chatId]);
  return { refresh, ...(result?.key === key ? result : {}) };
}

export function ChatMemoryNotes({ memory, requestId, onOpen }: {
  memory?: ChatMemoryView;
  requestId: string;
  onOpen: (receipt: boolean) => void;
}) {
  if (!memory) return null;
  const count = memory.receipts.find(row => row.requestId === requestId)?.items.length ?? 0;
  const suggestions = memory.suggestions.filter(row => row.sourceRequestId === requestId).length;
  if (!count && !suggestions) return null;
  return <>
    {count > 0 && <button type="button" className="chat-reply-note" onClick={() => onOpen(true)}
      aria-label={`本次提供了 ${count} 条记忆`} title="查看本次提供给模型的记忆">
      <MemoryIcon aria-hidden /><span>{count}<span className="chat-note-unit"> 条记忆</span></span>
    </button>}
    {suggestions > 0 && <button type="button" className="chat-reply-note is-pending" onClick={() => onOpen(false)}
      aria-label={`${suggestions} 条记忆建议待确认`} title="查看待确认的记忆建议">
      <Lightbulb aria-hidden /><span>{suggestions}<span className="chat-note-unit"> 条待确认</span></span>
    </button>}
  </>;
}

export function ChatMemoryPanel({ botId, name, selection, history, onClose, onNew, onLocate, onDelete }: {
  botId: string;
  name: string;
  selection?: MemorySelection;
  history: TemporaryChatSummary[];
  onClose: () => void;
  onNew: () => void;
  onLocate: (source: { chatId: string; requestId: string }) => void;
  onDelete: (item: TemporaryChatSummary) => Promise<void>;
}) {
  const chatId = selection?.chatId;
  const { refresh, view, error } = useChatMemory(botId, chatId, selection?.receipt ? selection.requestId : undefined);
  const [editing, setEditing] = useState<Editor>();
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const [forgotten, setForgotten] = useState<{ source?: TemporaryChatSummary }>();
  const toast = useToast();
  const ask = useActionConfirmation();
  const opened = useRef<MemorySelection>();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened.current === selection || !view) return;
    opened.current = selection;
    setIssue('');
    setForgotten(undefined);
    if (selection?.draft || selection?.example) setEditing({
      initial: selection.example ? styleDraft(selection.example) : selection.draft ?? '',
      example: selection.example, sourceRequestId: selection.requestId, revision: view.revision,
    });
    body.current?.scrollTo({ top: 0 });
  }, [selection, view]);

  async function change(action: Change<ChatMemoryRequest>, message: string, revision?: number) {
    if (!view || saving) return false;
    setSaving(true);
    setIssue('');
    try {
      await window.piApi.chatMemory({ ...action, botId, chatId, revision: revision ?? view.revision });
      toast.success(message);
      setEditing(undefined);
      return true;
    } catch (cause) {
      setIssue(errorText(cause));
      return false;
    } finally {
      refresh();
      setSaving(false);
    }
  }

  function sourceOf(item: ChatMemoryItem) {
    return history.find(row => row.botId === botId && row.id === item.sourceChatId);
  }

  async function forget(item?: ChatMemoryItem) {
    if (!view) return;
    let keepHistory = true;
    const ok = await ask.confirm({
      title: item ? '忘记这条记忆？' : '清空' + name + '的聊天记忆？',
      description: (item ? '以后不再提供这条记忆。' : '将移除这个 Bot 的全部聊天记忆和建议。')
        + '历史回答中仍可回看当时提供的记忆原文。聊天消息不会被删除。',
      checkbox: {
        label: item ? '同时删除这条记忆在历史回答中的所有版本' : '同时删除这个 Bot 所有私聊中的历史记忆原文',
        onChange: checked => { keepHistory = !checked; },
      },
      confirmLabel: item ? '忘记' : '清空记忆', tone: 'danger', kind: 'delete',
    });
    if (ok && await change(item ? { action: 'forget', id: item.id, keepHistory }
      : { action: 'clear', keepHistory }, item ? '已忘记' : '已清空记忆')) {
      setForgotten({ source: item && sourceOf(item) });
    }
  }

  async function clearHistory() {
    if (await ask.confirm({
      title: '删除历史记忆原文？',
      description: '这个 Bot 所有私聊中已移除的记忆原文将无法再回看。历史回答仍会显示当时提供的记忆条数，聊天消息不变。',
      confirmLabel: '删除原文', tone: 'danger', kind: 'delete',
    })) await change({ action: 'clearHistory' }, '已删除历史记忆原文');
  }

  function renderItem(item: ChatMemorySuggestion, pending: boolean, revision: number) {
    const source = sourceOf(item);
    return <article key={item.id} className="chat-memory-row">
      {item.replaces && <div className="chat-memory-before">原记忆 · {item.replaces.text}</div>}
      <p>{item.replaces ? '建议改为 · ' : item.style ? '写法 · ' : ''}{item.text}</p>
      <div className="chat-memory-actions">
        {source && item.sourceRequestId && <button type="button" className="dialog-text-action"
          disabled={saving} title={source.title} onClick={() => onLocate({ chatId: source.id, requestId: item.sourceRequestId! })}>
          {item.multipleSources ? '查看最近来源' : '查看来源'}
        </button>}
        <button type="button" className="dialog-text-action" disabled={saving || (pending && view?.paused)}
          onClick={() => { setIssue(''); setEditing({
            initial: item.text, id: item.id, accept: pending, replaces: item.replaces, revision,
          }); }}>编辑</button>
        {pending ? <>
          <button type="button" className="dialog-text-action" disabled={saving}
            onClick={() => void change({ action: 'ignore', id: item.id }, '已忽略建议')}>忽略</button>
          <button type="button" className="secondary-button" disabled={saving || view?.paused}
            onClick={() => void change({ action: 'accept', id: item.id }, '已保存记忆')}>
            {item.replaces ? '确认替换' : '确认记住'}
          </button>
        </> : <>
          {item.canUndo && <button type="button" className="dialog-text-action" disabled={saving}
            onClick={() => void change({ action: 'undo', id: item.id }, '已撤销保存')}>撤销保存</button>}
          <button type="button" className="dialog-text-action" disabled={saving} onClick={() => void forget(item)}>忘记</button>
        </>}
      </div>
    </article>;
  }

  const receipt = selection?.receipt && view?.receipts.find(row => row.requestId === selection.requestId);
  const suggestions = [...(view?.suggestions ?? [])].sort((a, b) =>
    Number(b.sourceRequestId === selection?.requestId) - Number(a.sourceRequestId === selection?.requestId));
  const deletedSource = forgotten?.source && history.some(row => row.id === forgotten.source?.id) ? forgotten.source : null;
  return <SideDrawer label="聊天记忆" title={name + ' · 聊天记忆'} icon={MemoryIcon} layout="form"
    itemKey={botId + ':' + (selection?.requestId ?? '')} closeLabel="关闭聊天记忆"
    beforeClose={() => !saving && !editing} onClose={onClose}>
    <div ref={body} className="panel-body-scroll panel-stack chat-memory-body">
      <section className="panel-block">
        <h2><MemoryIcon aria-hidden />{name}的聊天记忆</h2>
        <p>只在与这个 Bot 的聊天中使用，项目和其他 Bot 都不会读取。</p>
        {error ? <div role="alert">{error} <button type="button" className="dialog-text-action" onClick={refresh}>重试</button></div>
          : !view ? <LoadingState variant="row">正在读取记忆…</LoadingState> : (
            <div className="chat-memory-line chat-memory-status">
              <span>{view.paused ? '已暂停使用和建议' : '建议经你确认后保存'}</span>
              <button type="button" className="secondary-button" disabled={saving}
                onClick={() => void change({ action: 'pause', paused: !view.paused }, view.paused ? '已恢复使用记忆' : '已暂停使用记忆')}>
                {view.paused ? '恢复使用' : '暂停使用'}
              </button>
            </div>
          )}
        {issue && !editing && !error && <p role="alert">{issue}</p>}
      </section>
      {view && !error && <>
        {receipt && <section className="panel-block">
          <h3><Send aria-hidden />本次提供给模型的记忆</h3>
          {receipt.items.map(item => <div key={item.id} className="chat-memory-row">
            {item.historical && <div className="chat-memory-before">历史版本 · 仅供回看，不再提供给模型</div>}
            {item.text ? <p>{item.text}</p> : <div className="chat-memory-before">
              {item.hidden ? '这条记忆含敏感内容，已隐藏。' : '当时提供了这条记忆，但原文未保存或已清除，无法回看。'}
            </div>}
          </div>)}
        </section>}
        {forgotten && <section className="panel-block">
          <p>历史消息中仍可能有原文。想从空白开始，可以另开新聊天。</p>
          <div className="chat-memory-actions">
            <button type="button" className="secondary-button" onClick={onNew}>开启新聊天</button>
            {deletedSource && <button type="button" className="dialog-text-action"
              onClick={() => void onDelete(deletedSource)}>删除来源聊天</button>}
          </div>
        </section>}
        {suggestions.length > 0 && <section className="panel-block">
          <h3><Lightbulb aria-hidden />待确认 · {suggestions.length}</h3>
          {suggestions.map(item => renderItem(item, true, view.revision))}
        </section>}
        <section className="panel-block">
          <div className="chat-memory-line">
            <h3><BookmarkCheck aria-hidden />已记住 · {view.items.length}</h3>
            <div className="chat-memory-controls">
              {view.items.length || suggestions.length
                ? <button type="button" className="dialog-text-action" disabled={saving}
                    onClick={() => void forget()}>清空记忆</button>
                : view.hasHistory && <button type="button" className="dialog-text-action" disabled={saving}
                    onClick={() => void clearHistory()}>删除历史原文</button>}
              <button type="button" className="secondary-button" disabled={saving}
                onClick={() => { setIssue(''); setEditing({ initial: '', revision: view.revision }); }}>
                <Plus aria-hidden />添加记忆
              </button>
            </div>
          </div>
          {view.items.map(item => renderItem(item, false, view.revision))}
          {!view.items.length && <p>还没有记忆。你可以告诉它「以后周报按成果、风险、下周计划分三段」。</p>}
        </section>
      </>}
    </div>
    {editing && view && <MemoryEditor edit={editing} saving={saving} issue={issue || error || ''} view={view}
      onClose={() => { setEditing(undefined); setIssue(''); }}
      onSave={(text, revision) => void change(editing.accept && editing.id
        ? { action: 'accept', id: editing.id, text }
        : { action: 'save', id: editing.id, text, sourceRequestId: editing.sourceRequestId, style: !!editing.example },
        '已保存记忆', revision)} />}
    {ask.dialog}
  </SideDrawer>;
}

function MemoryEditor({ edit, view, saving, issue, onClose, onSave }: {
  edit: Editor; view: ChatMemoryView; saving: boolean; issue: string;
  onClose: () => void; onSave: (text: string, revision: number) => void;
}) {
  const [text, setText] = useState(edit.initial);
  const count = text.trim().length;
  const pending = edit.accept ? view.suggestions.find(row => row.id === edit.id) : undefined;
  const old = edit.accept ? pending : view.items.find(row => row.id === edit.id);
  const changed = edit.id && view.revision !== edit.revision && (!old || old.text !== edit.initial ||
    edit.replaces?.id !== pending?.replaces?.id || edit.replaces?.text !== pending?.replaces?.text);
  const title = edit.example ? '记住这种写法' : edit.accept ? '确认记忆建议' : edit.id ? '编辑记忆' : '添加记忆';
  return <SettingsDialog className="role-memory-editor" title={title}
    action={edit.replaces ? '确认替换' : edit.example ? '确认记住' : '保存记忆'}
    busy={saving} dirty={text !== edit.initial} loading={false} unavailable={!count || count > 500 || !!changed}
    confirmDiscard={{ title: '放弃未保存的记忆？' }} onClose={onClose} onSubmit={() => onSave(text.trim(), view.revision)}
    error={changed ? '这条记忆已更改，请先核对后重新编辑。' + (old ? '当前内容 · ' + old.text : '') : issue || null}>
    {edit.example && <div className="role-memory-previous">
      选中的原文仅供对照。确认后只保存下方的写法要求。
      <p className="chat-memory-example">{edit.example}</p>
    </div>}
    {edit.replaces && !changed && <div className="role-memory-previous">将替换这条记忆<p>{edit.replaces.text}</p></div>}
    <label className="role-memory-note">
      <span>{edit.example ? '写法要求' : '记忆内容'}<small aria-hidden data-over={count > 500}>{count} / 500</small></span>
      <textarea rows={5} aria-label="记忆内容" value={text} aria-invalid={count > 500}
        placeholder={edit.example ? '例如，先写结论，再分点列出依据' : '例如，周报控制在 500 字以内'}
        onChange={event => setText(event.target.value)} />
    </label>
    {count > 500 && <p className="role-memory-limit" role="alert">请精简到 500 字以内。</p>}
  </SettingsDialog>;
}
