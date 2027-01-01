import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronRight, Search, SearchX, X } from 'lucide-react';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { revealContent } from '../../shared/lib/motion';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { Select } from '../../shared/ui/Select';
import type { TeamBot, TeamEngineInfo, TeamExecutionHost, TeamSettings, TeamThread, TeamThreadCreateInput } from '../../types/team';
import { useBotSettings } from '../agents/bot-settings-context';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { preferredEngineId, readyTeamEngines, supportsPlanning } from './engine-selection';
import { ENGINE_META } from './TeamEngineBadge';
import { rolePortrait } from './member-identity';
import { useInvitationMotion } from './useInvitationMotion';
import {
  filterRoomChoices, groupInvitation, invitationChoices, roomInvitationRoles, updateInvitation, type RoomChoice,
} from './room-choices';
import './styles/room-picker.css';

export type RoomControls = {
  thread: TeamThread;
  bots: TeamBot[];
  onChanged: () => void | Promise<void>;
};

type PickerProps = {
  title: string;
  onClose: () => void;
} & (RoomControls & { members?: TeamThread[]; leader?: boolean; create?: never } | {
  bots: TeamBot[];
  create: { cwd: string; hint: string; onCreate: (input: TeamThreadCreateInput) => Promise<void> };
  thread?: never;
  members?: never;
  leader?: never;
  onChanged?: never;
});
type Catalog = { engines: TeamEngineInfo[]; settings: TeamSettings };

function ChoiceFace({ bot, small }: { bot?: TeamBot; small?: boolean }) {
  return <span className="room-choice-face">
    <SubagentAvatar id={rolePortrait(bot)} name={bot?.name || '项目经理'} playful={!small} still={small} />
  </span>;
}

function detailFor({ engineId, model }: RoomChoice) {
  return [ENGINE_META[engineId]?.shortName || engineId, model.split('/').pop()].filter(Boolean).join(' · ');
}

export function RoomPickerDialog({ thread, bots, members, leader, onChanged, title, onClose, create }: PickerProps) {
  const { openBotSettings } = useBotSettings();
  const [opener] = useState(() => document.activeElement);
  const nameField = useRef<HTMLInputElement>(null);
  const [roomName, setRoomName] = useState('');
  const [draftLeadId, setDraftLeadId] = useState('');
  const leadId = thread?.botPresetId || draftLeadId;
  const [editingBot, setEditingBot] = useState(false);
  const newBotButton = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<{ scrollTop: number; botId?: string }>();
  const [newRoles, setNewRoles] = useState<TeamBot[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [catalog, setCatalog] = useState<Catalog>();
  const [hosts, setHosts] = useState<TeamExecutionHost[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let live = true;
    setError('');
    void Promise.all([window.piApi.teamEngines(), window.piApi.teamSettings(), window.piApi.teamHosts()]).then(([engines, settings, hosts]) => {
      if (!live) return;
      setHosts(hosts);
      setCatalog({ engines, settings });
    }).catch(reason => { if (live) setError(errorText(reason)); });
    return () => { live = false; };
  }, [attempt]);

  const roles = useMemo(() => catalog
    ? roomInvitationRoles([...newRoles, ...bots], catalog.engines, catalog.settings, hosts) : [], [newRoles, bots, catalog, hosts]);
  const localRoles = roles.filter(item => !item.remote);
  const defaultEngine = catalog && preferredEngineId(readyTeamEngines(catalog.engines, catalog.settings), catalog.settings.defaultEngineId);
  const defaultLabel = defaultEngine ? ENGINE_META[defaultEngine]?.shortName || defaultEngine : '默认引擎不可用';
  const choices = invitationChoices(leader ? localRoles : roles, members || [], leader ? undefined : leadId);
  const { record, tray } = useInvitationMotion(checked);
  const selected = choices.filter(item => !item.joined && !item.remote?.issue && checked.has(item.binding));
  const remoteMembers = selected.filter(item => item.remote);
  const byBinding = new Map(selected.map(item => [item.binding, item]));
  const recent = Array.from(checked).reverse().flatMap(key => byBinding.get(key) ?? []).slice(0, 5);
  const reviewing = review && selected.length > 0;
  const options = filterRoomChoices(reviewing ? selected : choices, query, ENGINE_META);
  const heading = reviewing ? '已选成员' : leader ? '可用 Bot' : '成员';
  const { available, all } = groupInvitation(options, checked);
  const disabled = saving || saved;
  const cwd = create ? create.cwd : thread.workspace;

  function openEditor() {
    if (editingBot || disabled || !catalog) return;
    setError('');
    returnTo.current = { scrollTop: list.current?.scrollTop || 0 };
    setEditingBot(true);
    openBotSettings({
      origin: 'project', create: true, cwd,
      onCreated: (bot, currentHosts = hosts) => {
        returnTo.current = { scrollTop: 0, botId: bot.id };
        setHosts(currentHosts);
        addRole(bot, currentHosts);
      },
      onReturn: () => {
        // The remounted native dialog should still restore the original trigger.
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
        setEditingBot(false);
      },
    });
  }

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [query, heading]);

  useLayoutEffect(() => revealContent(list.current), [reviewing]);

  // The native dialog leaves the top layer while Settings owns focus. The
  // project, room draft and selected members stay mounted behind Settings.
  useLayoutEffect(() => {
    if (editingBot) return;
    const previous = returnTo.current;
    if (!previous) { nameField.current?.focus(); return; }
    // Strict Mode reopens the native dialog after its first layout effect.
    // Restore focus once the remounted modal has claimed its own focus.
    queueMicrotask(() => {
      if (!list.current || returnTo.current !== previous) return;
      returnTo.current = undefined;
      list.current.scrollTop = previous.scrollTop;
      const added = previous.botId && Array.from(list.current.querySelectorAll<HTMLButtonElement>('[data-bot-id]:enabled'))
        .find(row => row.dataset.botId === previous.botId);
      if (added) {
        added.focus({ preventScroll: true });
        added.scrollIntoView({ block: 'nearest' });
      } else newBotButton.current?.focus({ preventScroll: true });
    });
  }, [editingBot]);

  function toggle(items: RoomChoice[], add: boolean, source?: HTMLButtonElement) {
    record(add ? source : undefined);
    const active = document.activeElement;
    if (!add && active && (reviewing || tray.current?.contains(active))) {
      // Move off a disappearing control before React removes it. Keep keyboard
      // navigation in the same group, skipping shortcuts hidden in narrow layouts.
      const next = [active.nextElementSibling, active.previousElementSibling].find(
        (node): node is HTMLButtonElement => node instanceof HTMLButtonElement &&
          node.matches('.room-picker-row, .room-selection-face') && !!node.offsetWidth,
      );
      (next ?? list.current?.closest('dialog'))?.focus({ preventScroll: true });
    }
    setChecked(prev => updateInvitation(prev, items, add));
    if (reviewing && !add && items.length === selected.length) {
      setQuery('');
      setReview(false);
    }
  }

  function addRole(bot: TeamBot, currentHosts = hosts) {
    if (!catalog) return;
    setNewRoles(previous => [bot, ...previous.filter(item => item.id !== bot.id)]);
    setQuery('');
    setReview(false);
    setError('');
    const [item] = roomInvitationRoles([bot], catalog.engines, catalog.settings, currentHosts);
    if (leader && item?.remote) setError('Bot 已保存。项目经理只能在本机执行。');
    else if (!item || item.remote?.issue) setError('Bot 已保存。' + (item?.remote?.issue || '请选择可用的引擎后再加入工作空间。'));
    else if (!leader) toggle([item], true);
    if (list.current) list.current.scrollTop = 0;
  }

  async function submit(close: () => void, newLeader?: RoomChoice) {
    if (submitting.current || !catalog || editingBot) return;
    const name = roomName.trim();
    if (create && !name) {
      setError('请输入工作空间名称。');
      nameField.current?.focus();
      return;
    }
    if (create && (leadId ? !localRoles.some(item => item.bot.id === leadId) : !defaultEngine)) {
      setError('项目经理不可用，请重新选择。');
      return;
    }
    if (!create && (!thread.roomId || (!leader && !saved && !selected.length))) return;
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      if (create) {
        await create.onCreate({ title: name, launchMode: 'direct', isolation: 'worktree', autoStart: false,
          botPresetId: leadId || undefined, memberBotIds: selected.map(item => item.bot.id) });
      } else {
        if (!saved) {
          if (leader) await window.piApi.teamRoomSetLeader(thread.roomId!, newLeader?.input ?? { useDefault: true });
          else await window.piApi.teamRoomAddMembers(thread.roomId!, selected.map(item => item.input));
          if (!list.current) return;
          setSaved(true);
        }
        await onChanged();
      }
      close();
    } catch (reason) {
      setError(errorText(reason));
      submitting.current = false;
      setSaving(false);
    }
  }

  function navigate(event: KeyboardEvent) {
    if (isComposingKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey) return;
    const fromSearch = event.target === search.current;
    if (fromSearch && event.key !== 'ArrowDown') return;
    const grid = list.current?.querySelector<HTMLElement>('.room-picker-grid');
    if (!grid || !event.key.startsWith('Arrow')) return;
    const cards = Array.from(grid.querySelectorAll('button'));
    const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
    let index = cards.indexOf(event.target as HTMLButtonElement) + step;
    while (cards[index]?.disabled) index += step;
    event.preventDefault();
    cards[index]?.focus();
  }

  function row(item: RoomChoice | undefined, close: () => void) {
    const current = !!leader && (item?.bot.id || '') === leadId
      && (!!item || thread.engineId === defaultEngine);
    const picked = leader ? current : !!item && checked.has(item.binding);
    const label = item?.label || '默认项目经理';
    const status = item?.joined ? '已加入' : current ? '当前项目经理' : '';
    const detail = item ? detailFor(item) : defaultLabel;
    const remote = item?.remote;
    const location = remote && '远程 · ' + remote.hostName;
    return <button type="button" className="room-picker-row dialog-list-row" key={item?.bot.id || 'default'} data-picked={picked} data-bot-id={item?.bot.id}
      role={leader ? undefined : 'checkbox'} aria-checked={leader ? undefined : item?.joined || picked}
      aria-label={[label, location, status || remote?.issue].filter(Boolean).join('，')}
      title={[label, location, remote?.issue || remote?.workdir, detail, item?.bot.title, item?.bot.description].filter(Boolean).join(' · ')}
      disabled={disabled || current || item?.joined || !!remote?.issue || (!item && !defaultEngine)}
      onClickCapture={leader ? guardDecisionClick : undefined}
      onClick={event => {
        if (leader) return void submit(close, item);
        if (item) toggle([item], !picked, event.currentTarget);
      }}>
      <ChoiceFace bot={item?.bot} />
      <span className="room-choice-name dialog-row-title">{label}
        {remote && <span className="room-choice-remote">{location}{!status && remote.issue && ' · ' + remote.issue}</span>}
      </span>
      <span className="room-choice-detail dialog-row-meta">{detail}</span>
      {status ? <span className="room-choice-status">{status}</span> : leader ? <ChevronRight size={14} aria-hidden />
        : <span className="room-choice-mark" aria-hidden><Check size={12} /></span>}
    </button>;
  }

  if (editingBot) return null;
  const searchField = <div className="search-field agent-list-search">
    <Search aria-hidden />
    <input ref={search} aria-label="搜索 Bot" placeholder={reviewing ? '搜索已选成员' : '搜索 Bot'}
      value={query} onKeyDown={navigate} onChange={event => setQuery(event.target.value)} />
    {query && <button type="button" className="icon-button" aria-label="清空搜索" onClick={() => {
      setQuery('');
      search.current?.focus();
    }}><X aria-hidden /></button>}
  </div>;
  const leadEngine = leadId ? localRoles.find(item => item.bot.id === leadId)?.engineId : defaultEngine;
  const guidance = leader ? '开始对话后无法更换项目经理。'
    : !create ? '收到消息或任务后，成员才会开始工作。'
    : !leadEngine || !choices.length ? '成员可稍后添加'
    : supportsPlanning(leadEngine) ? '成员可选，项目经理会按需推荐' : '此引擎仅支持手动分工';
  const showDefault = leader && catalog && (!query.trim() || '默认项目经理'.includes(query.trim()));
  return <>
    <DetailDialog size="md" label={title} className={'room-picker' + (create ? ' room-create' : '')}
      dismissable={!saving} onClose={onClose}>
    {close => <>
      <DetailHeader title={title} closeLabel={create ? '关闭新建工作空间' : '关闭'} closeDisabled={saving} onClose={close}>
        {!create && searchField}
      </DetailHeader>
      {create && <div className="room-create-fields">
        <input ref={nameField} name="roomName" aria-label="工作空间名称" placeholder="工作空间名称" maxLength={80}
          autoComplete="off" disabled={saving} value={roomName} onChange={event => { setRoomName(event.target.value); setError(''); }}
          aria-invalid={!!error && !roomName.trim()} onKeyDown={event => {
            if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) {
              event.preventDefault();
              void submit(close);
            }
          }} />
        <div className="room-create-lead">
          <span>项目经理</span>
          <Select label="选择项目经理" value={leadId} disabled={!catalog || disabled} menuClassName="room-leaders"
            options={[{ value: '', label: '默认项目经理', icon: <ChoiceFace small />, description: defaultLabel, disabled: !defaultEngine },
              ...localRoles.map(item => ({ value: item.bot.id, label: item.label, icon: <ChoiceFace bot={item.bot} small />,
                description: detailFor(item) }))]} placeholder="请重新选择" onChange={id => {
              setDraftLeadId(id);
              setError('');
              toggle(selected.filter(item => item.bot.id === id), false);
            }} />
        </div>
      </div>}
      <div className="room-picker-tools">
        {create ? searchField : <span>{heading} <span>{options.length}</span></span>}
        {reviewing ? <button type="button" className="room-picker-link dialog-text-action" disabled={disabled}
          onClick={() => toggle(selected, false)}>清空已选</button> : <>
          <button type="button" className="room-picker-link dialog-text-action" disabled={disabled || !catalog}
            ref={newBotButton} onClick={openEditor}>新建 Bot</button>
          {!leader && available.length > 0 && <button type="button" className="room-picker-link dialog-text-action" disabled={disabled}
            aria-label={(all ? '取消全选' : '全选') + ' Bot'} onClick={() => toggle(available, !all)}>
            {all ? '取消全选' : '全选'}
          </button>}
        </>}
      </div>
      <div className="detail-body room-picker-list" ref={list} aria-busy={saving || (!catalog && !error)}>
        {!catalog && !error && <p role="status">正在加载 Bot…</p>}
        {catalog && !options.length && !showDefault && <p role="status"><SearchX size={24} aria-hidden />
          {query.trim() ? '没有匹配的 Bot' : leader ? '暂无可用的本地 Bot' : '暂无可用 Bot'}
        </p>}
        <div className="room-picker-grid" role="group" aria-label={heading} onKeyDown={navigate}>
          {showDefault && row(undefined, close)}
          {options.map(item => row(item, close))}
        </div>
      </div>
      {!!remoteMembers.length && <div className="room-remote-review" role="region" aria-label="远程执行位置" tabIndex={0}>
        {remoteMembers.map(({ label, remote, binding }) => <p key={binding}>
          {label} · {remote!.hostName} · <code>{remote!.workdir}</code>
        </p>)}
        <p>默认仅支持直接对话，文本交接需单独授权。邀请不会连接主机或复制项目。</p>
      </div>}
      {error ? <p role="alert">
        {saved && '已保存，刷新失败。'}{error}
        {!catalog && <button type="button" className="dialog-text-action" onClick={() => setAttempt(n => n + 1)}>重试</button>}
        {saved && <button type="button" className="dialog-text-action" onClick={() => void submit(close)}>重新刷新</button>}
      </p> : create?.hint && <p className="room-create-hint">{create.hint}</p>}
      <footer className="detail-footer">
        {selected.length ? <div className="room-selection dialog-footer-start" ref={tray}>
          {recent.map(item => <button type="button" key={item.binding} className="room-selection-face" disabled={disabled}
            aria-label={'移除 ' + item.label} title={'移除 ' + item.label} onClick={() => toggle([item], false)}>
            <ChoiceFace bot={item.bot} small /><X size={12} aria-hidden />
          </button>)}
          <button type="button" className="room-picker-link dialog-text-action" data-reviewing={reviewing}
            onClick={() => { setQuery(''); setReview(!reviewing); }}>
            {reviewing ? '显示全部' : create ? '已选 ' + selected.length + ' 位' : '仅看已选'}<ChevronRight size={13} aria-hidden />
          </button>
        </div> : <span className="dialog-footer-start">
          <span title={guidance}>{guidance}</span>
        </span>}
        {create && <button type="button" className="secondary-button" onClick={close} disabled={saving}>取消</button>}
        {!leader && <button type="button" className="primary-button" aria-live="polite"
          disabled={!catalog || (!create && !selected.length) || disabled}
          onClickCapture={guardDecisionClick} onClick={() => void submit(close)}>
          {create ? (saving ? '正在创建…' : '创建并进入') :
            saving ? '正在添加…' : selected.length ? '添加 ' + selected.length + ' 位成员' : '添加成员'}
        </button>}
      </footer>
    </>}
    </DetailDialog>
  </>;
}
