import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowRight, GripVertical, Plus, Search, X } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useBotSettings } from '../agents/bot-settings-context';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import { useReorderMotion } from '../../shared/ui/useReorderMotion';
import type { TemporaryChatSummary } from '../../types/chat-types';
import type { ThinkingLevel } from '../../types/model-types';
import { ModelField } from '../models/ModelField';
import { memberDefault, roomCliSources } from './ScratchModelPicker';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { useChatSpace } from './chat-space-context';
import { groupAvatars, groupLimit, moveGroupMember, toggleGroupMember } from './chat-group-members';
import { availableMembers } from './group-recipients';
import { getBusyTemporaryIdsSnapshot, subscribeBusyTemporaryIds } from './temporary-chat-store';
import './styles/chat-groups.css';

export function ChatGroupDialog({ chat, initialMembers, excerpt, onCreated, onClose }: {
  chat?: TemporaryChatSummary;
  initialMembers?: string[];
  excerpt?: string;
  onCreated?: () => void;
  onClose: () => void;
}) {
  const { library, history, botLabel } = useChatSpace();
  const { bots, loading, refresh } = library;
  const group = chat?.group;
  const latest = chat && history.allHistory.find(row => row.id === chat.id);
  const running = useSyncExternalStore(subscribeBusyTemporaryIds, getBusyTemporaryIdsSnapshot);
  const busy = !!chat && running.has(chat.id);
  const stale = !!chat && (!latest?.group || latest.group.revision !== group?.revision);
  const { request, openBotSettings } = useBotSettings();
  const creatingBot = request?.origin === 'chat' && !!request.onCreated;
  const locked = busy || latest?.archived || stale;
  const blocked = locked || creatingBot;
  const search = useRef<HTMLInputElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (creatingBot) restoreFocus.current = true;
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      const target = createButton.current;
      // In development StrictMode reopens the native modal once. Restore
      // focus after that last showModal(), before field autofocus runs.
      queueMicrotask(() => {
        if (!target?.isConnected) return;
        if (target.disabled) search.current?.focus();
        else target.focus();
      });
    }
  }, [creatingBot]);
  const [title, setTitle] = useState('');
  const [modelRef, setModelRef] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('default');
  const [roomReadOnly, setRoomReadOnly] = useState(true);
  const [query, setQuery] = useState('');
  // The Bot directory may still be loading when the user opens a saved
  // group. Initialize from the ordered roster, never from a partial list.
  const [original] = useState(() => group ? availableMembers(group).map(member => member.id)
    : [...new Set(initialMembers)].slice(0, groupLimit));
  const [ids, setIds] = useState(original);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const byId = new Map(bots.map(bot => [bot.id, bot]));
  const faces = groupAvatars(bots.filter(bot => ids.includes(bot.id)));
  const invalid = (id: string) => !byId.has(id) || !!byId.get(id)?.unavailable;
  const unavailable = group?.members.filter(member => !ids.includes(member.id) && invalid(member.id));
  const hasInvalid = ids.some(invalid);
  const dirty = !!title.trim() || !!modelRef || !roomReadOnly || ids.length !== original.length || ids.some((id, index) => id !== original[index]);
  const max = ids.length >= groupLimit;
  const filter = query.trim().toLocaleLowerCase();
  const matches = bots.filter(bot => !bot.unavailable && (!filter ||
    (botLabel(bot) + ' ' + bot.description).toLocaleLowerCase().includes(filter)));
  const choices = matches.filter(bot => !ids.includes(bot.id));
  function memberInfo(id: string) {
    const bot = byId.get(id);
    const saved = group?.members.find(item => item.id === id);
    return {
      name: bot ? botLabel(bot) : saved?.name || '已删除', invalid: invalid(id),
      avatarId: faces.get(id) ?? saved?.avatarId, description: bot?.description,
    };
  }
  const canSave = !blocked && !library.error && !hasInvalid && ids.length >= 2 && (!chat || dirty || !!unavailable?.length);
  const toggle = (id: string) => {
    setError('');
    setIds(current => toggleGroupMember(current, id));
  };
  const notice = chat ? '新成员可查看房间历史和附件。移除成员会保留已有回复。'
    : excerpt ? '仅将选中的摘录带入新房间的草稿，发送前可以编辑。房间不读取私聊记忆。'
    : original.length ? '只带入成员，不带原聊天和附件。房间不读取私聊记忆。'
    : '成员共享房间消息和附件，不读取私聊记忆。';

  async function save(dismiss: ModalDismiss) {
    if (submitting.current || !canSave) return;
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = chat && group
        ? await window.piApi.chatGroupUpdate({ id: chat.id, revision: group.revision, memberIds: ids })
        : await window.piApi.chatGroupCreate({
          title: title.trim() || undefined, memberIds: ids,
          settings: { modelMode: modelRef ? 'fixed' : 'follow', roomReadOnly },
          ...(modelRef && { modelRef, thinkingLevel }),
        });
      await dismiss(() => {
        history.saveGroupSummary(saved, !chat, chat ? undefined : excerpt);
        if (!chat) onCreated?.();
        onClose();
      });
    } catch (cause) {
      submitting.current = false;
      setSaving(false);
      setError(errorText(cause));
      refresh();
      history.refresh();
    }
  }

  if (creatingBot) return null;
  return (
    <SettingsDialog size="md" title={chat ? '管理房间成员' : '新建房间'} className="chat-group-picker"
      action={chat ? '保存更改' : '创建房间'} busyAction={chat ? '正在保存…' : '正在创建…'}
      loading={loading} busy={saving} unavailable={!canSave} dirty={dirty} onClose={onClose}
      error={saving || loading ? null : stale ? '房间成员已变化或房间已删除，请重新打开。' : hasInvalid ? '请移除不可用的成员。' : error}
      onSubmit={dismiss => void save(dismiss)}
      footerHint={<p className="chat-group-notice" role="status">
        {busy ? '回复结束后可编辑' : latest?.archived ? '取消归档后可编辑' : notice}
      </p>}>
      <div className="chat-group-fields">
        {!chat && <div className="settings-form-grid">
        <label className="settings-field"><span>房间名称</span>
          <input aria-label="房间名称" placeholder="留空时使用成员名称" value={title} maxLength={120}
            onChange={event => { setTitle(event.target.value); setError(''); }} onKeyDown={event => {
              if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) {
                event.preventDefault();
                search.current?.focus();
              }
            }} />
        </label>
        <div className="settings-field"><span>房间模型</span>
          <ModelField label="房间模型" extraSources={roomCliSources}
            caption={modelRef.startsWith('cli:') ? modelRef.slice(modelRef.indexOf('/') + 1) : undefined} value={modelRef} thinking={thinkingLevel} alternatives={[memberDefault]}
            onChange={(ref, level) => { setModelRef(ref); setThinkingLevel(level ?? 'default'); }} />
        </div>
        </div>}
        {unavailable?.length ? <small>{unavailable.map(member => member.name).join('、')} 已不可用，保存后会从房间移除。</small> : null}
        <div className="chat-group-transfer">
          <section>
            <div className="chat-group-heading">
              <h3>可选 Bot</h3>
              <small>{choices.length}</small>
              <button ref={createButton} type="button" className="dialog-text-action"
                disabled={max || locked || !!library.error} onClick={() => openBotSettings({
                  origin: 'chat', create: true, onCreated: id => { setQuery(''); toggle(id); },
                })}>
                <Plus aria-hidden />新建 Bot
              </button>
            </div>
            <div className="search-field">
              <Search aria-hidden />
              <input type="search" aria-label="搜索 Bot" ref={search} placeholder="搜索名称或职责" value={query}
                onChange={event => setQuery(event.target.value)} onKeyDown={event => {
                  if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) {
                    event.preventDefault();
                    if (!blocked && !library.error && !max && choices.length === 1) toggle(choices[0].id);
                  }
                }} />
              {query && <button className="icon-button" aria-label="清空搜索" type="button"
                onClick={() => { setQuery(''); search.current?.focus(); }}><X aria-hidden /></button>}
            </div>
            <div className="chat-group-list" role="group" aria-label="可选 Bot">
              {library.error ? <div className="chat-group-empty" role="alert">{library.error}
                <button type="button" className="dialog-text-action" onClick={refresh}>重试</button>
              </div> : choices.length ? choices.map(bot => (
                <button type="button" className="dialog-list-row" key={bot.id} disabled={blocked || max}
                  aria-label={'添加 ' + botLabel(bot)} data-overflow-hint="" title={bot.description || undefined}
                  onClick={event => {
                    const row = event.currentTarget;
                    const next = row.nextElementSibling || row.previousElementSibling;
                    toggle(bot.id);
                    if (!event.detail && next instanceof HTMLButtonElement && ids.length + 1 < groupLimit) next.focus();
                    else search.current?.focus({ preventScroll: true });
                  }}>
                  <SubagentAvatar id={bot.avatarId} name={bot.name} still />
                  <span className="dialog-row-title" data-hint-text="">{botLabel(bot)}</span>
                  <ArrowRight aria-hidden />
                </button>
              )) : <p className="chat-group-empty" role="status">
                {filter ? matches.length ? '匹配的 Bot 已全部加入' : '没有匹配的 Bot'
                  : matches.length ? '可用的 Bot 已全部加入' : '还没有可用的 Bot，请先新建'}
              </p>}
            </div>
          </section>
          <section>
            <div className="chat-group-heading">
              <h3>房间成员</h3>
              <small aria-live="polite">{max ? '已选满 ' + groupLimit + ' 位' : ids.length + ' / ' + groupLimit}</small>
              {ids.length > 0 && !locked && <small className="chat-group-sort-hint" data-overflow-hint="" data-hint-text="">
                {ids.length === 1 ? '请再添加 1 位' : '拖动或按 ↑ ↓ 排序'}
              </small>}
            </div>
            <MemberOrder ids={ids} memberInfo={memberInfo} locked={blocked || saving}
              onChange={next => { setError(''); setIds(next); }}
              onRemove={id => { toggle(id); search.current?.focus({ preventScroll: true }); }} />
            {!ids.length && <p className="chat-group-empty" role="status">请选择 2–{groupLimit} 位 Bot</p>}
          </section>
        </div>
        {!chat && <label className="dialog-footer-option">
          <input type="checkbox" checked={roomReadOnly} onChange={event => setRoomReadOnly(event.target.checked)} />
          允许被点名或承担任务的成员申请只读工具，每次由你确认
        </label>}
      </div>
    </SettingsDialog>
  );
}

function MemberOrder({ ids, memberInfo, locked, onChange, onRemove }: {
  ids: string[];
  memberInfo: (id: string) => { name: string; avatarId?: string; description?: string; invalid: boolean };
  locked: boolean;
  onChange: (next: string[]) => void;
  onRemove: (id: string) => void;
}) {
  const reorder = useReorderMotion<HTMLOListElement>();
  const previousCount = useRef(ids.length);
  const [drag, setDrag] = useState<{ id: string; over?: string }>();
  const pendingFocus = useRef<HTMLElement>();
  const movable = !locked && ids.length > 1;
  useLayoutEffect(() => {
    const list = reorder.ref.current;
    if (list && ids.length > previousCount.current) list.scrollTop = list.scrollHeight;
    previousCount.current = ids.length;
    pendingFocus.current?.focus();
    pendingFocus.current?.scrollIntoView({ block: 'nearest' });
    pendingFocus.current = undefined;
  }, [ids, reorder.ref]);

  function move(id: string, to: number, focus?: HTMLElement) {
    const next = moveGroupMember(ids, id, to);
    if (!movable || next === ids) return;
    pendingFocus.current = focus;
    reorder.record();
    onChange(next);
  }

  return <ol ref={reorder.ref} className="chat-group-order" aria-label="成员顺序" aria-live="polite">
    {ids.map((id, index) => {
      const { name, avatarId, description, invalid } = memberInfo(id);
      return <li className="dialog-list-row" key={id} tabIndex={movable ? 0 : -1} draggable={movable}
        data-overflow-hint="" title={description || undefined}
        aria-label={name + '，第 ' + (index + 1) + ' 位'} aria-keyshortcuts={movable ? 'ArrowUp ArrowDown' : undefined}
        data-dragging={drag?.id === id || undefined}
        data-drop={drag?.over === id ? ids.indexOf(drag.id) < index ? 'after' : 'before' : undefined}
        onKeyDown={event => {
          if (!movable || isComposingKey(event.nativeEvent) || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.target !== event.currentTarget || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
          event.preventDefault();
          move(id, index + (event.key === 'ArrowUp' ? -1 : 1), event.currentTarget);
        }}
        onDragStart={event => {
          if (!movable) return event.preventDefault();
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-weave-group-member', id);
          setDrag({ id });
        }}
        onDragOver={event => {
          if (!drag || !movable || drag.id === id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          if (drag.over !== id) setDrag({ id: drag.id, over: id });
        }}
        onDragLeave={event => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          if (drag?.over === id) setDrag({ id: drag.id });
        }}
        onDrop={event => {
          if (!drag) return;
          event.preventDefault();
          setDrag(undefined);
          move(drag.id, index);
        }}
        onDragEnd={() => setDrag(undefined)}>
        <span className="chat-group-rank" aria-hidden><span>{index + 1}</span><GripVertical /></span>
        <SubagentAvatar id={avatarId} name={name} still />
        <span className="dialog-row-title" data-hint-text="">{name}</span>
        {invalid && <small>不可用</small>}
        <button type="button" className="icon-button is-compact" aria-label={'移除 ' + name} title="移出房间" disabled={locked}
          onClick={() => onRemove(id)}><X aria-hidden /></button>
      </li>;
    })}
  </ol>;
}
