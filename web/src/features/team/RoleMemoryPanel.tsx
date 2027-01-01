import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { Edit3, Folder, Plus, Users } from 'lucide-react';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { errorText } from '../../shared/lib/error-text';
import { revealContent } from '../../shared/lib/motion';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { InfoHint } from '../../shared/ui/InfoHint';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type { RoleMemoryItem, RoleMemoryRequest, RoleMemorySection, RoleMemoryView } from '../../types/role-memory';
import type { PiWorkspace } from '../../types/workspace';
import { filterMemories, projectFilters, referencedMemories, searchMemories, searchSpaces } from './role-memory-view';
import {
  EmptyDocument, MemoryEntry, MemoryNavigation, MemorySearch, ProfileDocument, SpaceProgress, type MemoryTab,
} from './RoleMemorySections';
import { ROLE_DOCUMENTS } from './role-documents';
import { RoleStorage } from './RoleStorage';
import { TeamBotAvatar } from './TeamBotAvatar';
import './styles/role-memory.css';

type Draft = { text: string; shared?: boolean; item?: RoleMemoryItem; sourceEventId?: string; projectKey?: string };
type MemoryChange = Omit<RoleMemoryRequest, 'roleId' | 'threadId'> & { cwd?: string };
type MemoryProps = ({
  threadId: string;
  roleId?: never;
  workspaces?: never;
} | {
  roleId: string;
  workspaces?: PiWorkspace[];
  threadId?: never;
}) & {
  onClose?: () => void;
  onChanged?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onEditProfile?: () => void;
  initialSection?: RoleMemorySection;
  roleAvatarId?: string;
  initialDraft?: { text: string; sourceEventId: string };
  initialIds?: string[];
  initialRevisions?: number[];
  initialPending?: boolean;
  onLocate?: (eventId: string) => void;
};

const MAX_TEXT = 500;

function MemoryEditor({ view, draft, workspaces, threadId, busy, error, onClose, onRetry, commit }: {
  view?: RoleMemoryView;
  draft: Draft;
  workspaces: PiWorkspace[];
  threadId?: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRetry: () => void;
  commit: (patch: MemoryChange) => Promise<boolean>;
}) {
  const { item, projectKey } = draft;
  const pending = item?.status === 'pending';
  const previous = item?.replaces && view?.items.find(entry => entry.id === item.replaces);
  const [saving, setSaving] = useState(false);
  const stale = item && !saving && !view?.items.some(entry =>
    entry.id === item.id && entry.revision === item.revision && !entry.redacted);
  const projects = view ? projectFilters([...view.items, ...(view.spaces ?? [])]) : [];
  const project = threadId ? view?.project : projects.find(entry => entry.value === (item?.projectKey || projectKey))?.label;
  const initialShare = Boolean(item?.shared ?? draft.shared);
  const [text, setText] = useState(draft.text);
  const [shared, setShared] = useState(initialShare);
  const choices = workspaces.length ? workspaces.map(workspace =>
    ({ value: workspace.cwd, label: workspace.name, description: workspace.cwd })) : projects;
  const [choice, setChoice] = useState(choices.length === 1 ? choices[0].value : '');
  const needsProject = !item && !projectKey && !threadId;
  const chosen = needsProject && choices.some(option => option.value === choice);
  const tooLong = text.trim().length > MAX_TEXT;
  const section = shared ? '团队共识' : '项目经验';
  const title = pending ? '确认建议' : (item ? '编辑' : '添加') + section;
  const action = item && !pending ? '保存' : previous ? '替换旧记忆' : '记住';
  const changed = text !== draft.text || shared !== initialShare;
  return <SettingsDialog size="sm" className="role-memory-editor" title={title}
    description={[view?.roleName, project].filter(Boolean).join(' · ')}
    action={action} loading={!view && !error} busy={busy} dirty={changed} autoFocusFirstField={!draft.sourceEventId}
    unavailable={!view || stale || !text.trim() || tooLong || (needsProject && !chosen) || (item && !pending && !changed)}
    error={error || (stale ? '这条记忆已变更，请关闭后重新查看。' : null)}
    onClose={onClose}
    confirmSave={shared && {
      title: '共享给本项目的团队？',
      description: '本项目的其他 Bot 也能参考这条记忆。请核对内容，避免分享个人偏好或敏感信息。',
      confirmLabel: '确认共享',
    }}
    onSubmit={async dismiss => {
      setSaving(true);
      const ok = await commit({
        action: pending ? 'accept' : 'save', text: text.trim(), shared,
        ...(item ? { id: item.id, revision: item.revision } : {}),
        ...(needsProject && workspaces.length ? { cwd: choice } : { projectKey: needsProject ? choice : projectKey }),
        ...(draft.sourceEventId ? { sourceEventId: draft.sourceEventId } : {}),
      });
      if (ok) await dismiss(onClose);
      else setSaving(false);
    }}>
    {!view ? <button type="button" className="settings-outline" onClick={onRetry}>重新读取</button> : !stale && <>
      {needsProject && <div className="settings-field">
        <span>保存到项目</span>
        <Select value={choice} onChange={setChoice} label="选择项目" placeholder="选择项目" options={choices} />
      </div>}
      {previous && <div className="role-memory-previous">{previous.shared && !shared ? '将替换旧记忆并停止共享' : '将替换的旧记忆'}<p>{previous.text}</p></div>}
      <label className="role-memory-note">
        <span>记忆内容<small aria-hidden data-over={tooLong}>{text.trim().length} / {MAX_TEXT}</small></span>
        <textarea rows={4} value={text} placeholder="例如，合入前先运行 pnpm test…"
          aria-invalid={tooLong} onChange={event => setText(event.target.value)} />
      </label>
      {tooLong && <p className="role-memory-limit" role="alert">请精简到 {MAX_TEXT} 字以内。</p>}
      <div className="role-memory-share">
        <span><Users size={15} aria-hidden />共享为团队共识</span>
        <button type="button" role="switch" aria-label="共享为团队共识" aria-checked={shared}
          className={'switch' + (shared ? ' is-on' : '')} onClick={() => setShared(!shared)}><span /></button>
      </div>
      <p className="role-memory-help">{shared ? '本项目的团队成员都可参考。' : '仅此 Bot 在本项目内可用。'}
        {view.remote ? '远程对话不引用。' : view.external
          ? (view.canReview ? '发给 CLI 前可逐条选择。' : '当前 CLI 暂不支持引用。')
          : '相关内容会随 Weave 对话发送给所选模型。'}请勿填写敏感信息。</p>
    </>}
  </SettingsDialog>;
}

// Changing the active member must also discard the last member's in-flight
// response, filters and any message being edited.
export function RoleMemoryPanel(props: MemoryProps & { onClose: () => void }) {
  return <MemoryBody key={props.threadId ? 'thread:' + props.threadId : 'role:' + props.roleId} {...props} />;
}

// Portal events still follow the React tree. A memory form or its discard prompt
// must never submit, dismiss or mark the surrounding role form as edited.
const isolate = (event: SyntheticEvent) => event.stopPropagation();
const memoryEvents = { onSubmit: isolate, onCancel: isolate, onChange: isolate, onInput: isolate };

export function RoleMemoryContent({ roleId, initialSection, ...props }: {
  roleId: string;
  workspaces?: PiWorkspace[];
  initialSection?: RoleMemorySection;
  onChanged?: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const section = initialSection === 'soul' || initialSection === 'user' ? 'project' : initialSection;
  return <section className="role-memory role-memory-embedded" aria-label="Bot 记忆" {...memoryEvents}>
    <MemoryBody key={roleId} roleId={roleId} initialSection={section} {...props} />
  </section>;
}

function MemoryBody({
  threadId, roleId, roleAvatarId, workspaces, initialDraft, initialIds, initialRevisions,
  initialPending, initialSection, onClose, onChanged, onLocate, onEditProfile, onBusyChange,
}: MemoryProps) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const learningId = useId();
  const [view, setView] = useState<RoleMemoryView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (!busy || !onBusyChange) return;
    onBusyChange(true);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);
  const [draft, setDraft] = useState<Draft | undefined>(initialDraft);
  const [tab, setTab] = useState<MemoryTab>(
    initialIds?.length ? 'references' : initialPending ? 'pending' : initialSection ?? 'project');
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const writing = useRef(false);
  const afterClose = useRef<(() => void) | null>(null);
  const scope = useMemo(() => threadId !== undefined ? { threadId } : { roleId }, [threadId, roleId]);
  const available = (workspaces ?? []).filter(workspace => !workspace.missing && workspace.worktree?.main !== false);
  const reload = useCallback(async () => {
    if (writing.current) return;
    const ticket = ++request.current;
    try {
      if (!window.piApi.teamMemory) throw new Error('Bot 记忆将在下次启动 Weave 后可用。');
      const next = await window.piApi.teamMemory(scope);
      if (ticket !== request.current) return;
      setView(next);
      setError('');
    } catch (cause) {
      if (ticket !== request.current) return;
      setView(undefined);
      setError(errorText(cause));
    }
  }, [scope]);

  useEffect(() => {
    void reload();
    const unsubscribe = window.piApi.onTeamStateChanged(event => {
      if (event.kind === 'memory' || event.kind === 'bot' ||
          (event.kind === 'thread' && !event.streaming && !event.reviewProgress)) void reload();
    });
    return () => { request.current++; unsubscribe(); };
  }, [reload]);

  async function commit(change: MemoryChange) {
    if (writing.current || !view) return false;
    const ticket = ++request.current;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await window.piApi.teamMemory({ ...scope, ...change, expectedRoleId: view.roleId });
      if (ticket !== request.current) return false;
      setView(next);
      onChanged?.();
      const destination = change.shared ? 'team' : 'project';
      if (change.action === 'accept' || change.action === 'forget') {
        const more = tab === 'references'
          ? referencedMemories(next.items, initialIds ?? [], initialRevisions).length
          : filterMemories(next.items, current).pending.length;
        if (!more && (tab === 'pending' || (tab === 'references' && !initialRevisions))) select(destination);
      }
      if (change.action === 'save' || change.action === 'accept') {
        if (change.action === 'save' && !(change.id && tab === 'references')) select(destination);
        toast.success(change.action === 'save' && change.id ? '已更新记忆' : '已保存到' + ROLE_DOCUMENTS[destination].title);
      }
      return true;
    } catch (cause) {
      if (ticket === request.current) setError(errorText(cause));
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function select(next: MemoryTab) {
    setQuery('');
    setTab(next);
  }

  const items = view?.items ?? [];
  const spaces = view?.spaces ?? [];
  const projects = useMemo(() => projectFilters([...items, ...spaces]), [items, spaces]);
  const projectNames = new Map(projects.map(project => [project.value, project.label]));
  const current = projects.length > 1 && projectNames.has(filter) ? filter : '';
  const scoped = filterMemories(items, current);
  const rooms = spaces.filter(room => !current || room.projectKey === current);
  const tasks = rooms.reduce((sum, room) => sum + room.tasks.length, 0);
  const references = referencedMemories(items, initialIds ?? [], initialRevisions);
  const replacements = new Set(items.filter(item => item.status === 'pending' && item.replaces).map(item => item.replaces));
  const byId = new Map(items.map(item => [item.id, item]));
  const profileTab = tab === 'soul' || tab === 'user';
  const perProject = !profileTab && tab !== 'references';
  const canAdd = Boolean(threadId || projects.length || available.length);
  const canWrite = tab === 'project' || tab === 'team';
  const searchable = perProject && (Boolean(query) || (tab === 'tasks' ? rooms.length + tasks : scoped[tab].length) >= 6);
  const visible = tab === 'references' ? references :
    tab === 'tasks' || profileTab ? [] : searchMemories(scoped[tab], query);
  const visibleSpaces = tab === 'tasks' ? searchSpaces(rooms, query) : [];
  const referenceLabel = initialIds?.length ? (initialRevisions ? '本次参考' : '本次建议') : undefined;
  const doc = tab !== 'pending' && tab !== 'references' ? ROLE_DOCUMENTS[tab] : undefined;
  const heading = doc?.title ?? (tab === 'pending' ? '待确认' : referenceLabel);
  const description = doc?.scope ?? (tab === 'pending' ? '确认后才会用于相关对话，可先编辑再记住。'
    : initialRevisions ? '本次发送时提供的记忆，仅展示未变更的版本。' : '这条消息中可以记住的约定，等待你确认。');
  const showFilter = perProject && !threadId && projects.length > 1;
  const search = searchable && <MemorySearch tasks={tab === 'tasks'} query={query} onChange={setQuery}
    count={tab === 'tasks' ? visibleSpaces.length : visible.length} />;
  const learningHint = view?.remote ? '远程对话不学习或引用项目经验与共识。'
    : view?.paused ? '此 Bot 在所有项目中暂停学习和引用经验与共识。'
      : view?.external ? (view.canReview
        ? '本机按项目整理建议。发给 CLI 前，由你逐条选择。'
        : '本机按项目整理建议。当前 CLI 暂不支持引用。')
      : '本机按项目整理建议。确认后才发给原项目的模型。';
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [tab, current, query]);
  useLayoutEffect(() => revealContent(list.current), [tab, current]);

  async function remove(item?: RoleMemoryItem) {
    const ignore = item?.status === 'pending';
    if (!ignore && !await confirmation.confirm({
      title: item ? '忘记这条记忆？' : threadId ? '清空此 Bot 在本项目的记忆？' : '清空此 Bot 在所有项目的记忆？',
      description: (item ? (item.shared ? '项目团队将无法再引用这条共识。' : '以后将不再提供这条记忆。') :
        '将删除此 Bot 保存的项目经验、共享出去的团队共识和待确认建议。性格、用户偏好、对话、任务及他人提供的共识会保留。')
        + '此操作无法撤销。',
      confirmLabel: item ? '忘记' : '清空记忆', tone: 'danger',
    })) return;
    if (await commit(item ? { action: 'forget', id: item.id, revision: item.revision } : { action: 'clear' })) {
      toast.success(ignore ? '已忽略建议' : item ? '已忘记这条记忆' : '已清空记忆');
    }
  }

  function edit(item?: RoleMemoryItem) {
    setError('');
    setDraft({ item, text: item?.text ?? '', shared: tab === 'team', projectKey: item ? undefined : current || undefined });
  }

  const storage = view && typeof window.piApi.teamRoleDocument === 'function' && tab !== 'references' &&
    <RoleStorage view={view} section={tab} includeProfile={!onClose} projectKey={perProject && current ? current : undefined} />;
  const content = (close?: () => void) => <>
    {error && <div className="role-memory-error" role="alert">{error}
      <button type="button" className="dialog-text-action" onClick={() => void reload()}>刷新</button>
    </div>}
    {!view ? !error && <div className="role-memory-empty" role="status">正在读取记忆…</div> : <>
      <div className="role-memory-layout">
        <MemoryNavigation embedded={!onClose} tab={tab} onSelect={select} referenceLabel={referenceLabel} counts={{
          project: scoped.project.length, team: scoped.team.length, pending: scoped.pending.length,
          tasks, references: references.length,
        }} />
        <section className="role-memory-document" aria-label={heading}>
          <div className="role-memory-heading">
            <div className="role-memory-title">
              <h3>{heading}</h3>
              {doc && <code translate="no">{doc.file}</code>}
              <InfoHint label={description} />
            </div>
            {!showFilter && search}
            {!onClose && storage}
            {profileTab && view.profile && onEditProfile && close && <button type="button" className="dialog-text-action is-emphasized"
              disabled={busy} onClick={() => { afterClose.current = onEditProfile; close(); }}>
              <Edit3 aria-hidden />编辑 Bot
            </button>}
            {canAdd && canWrite && <button type="button" className="dialog-text-action is-emphasized" disabled={busy} onClick={() => edit()}>
              <Plus aria-hidden />{tab === 'team' ? '添加共识' : '添加经验'}
            </button>}
          </div>
          {showFilter && <div className="role-memory-tools">
            <Select value={current} label="筛选项目" onChange={setFilter}
              leadingIcon={<Folder aria-hidden />} options={[{ value: '', label: '全部项目' }, ...projects]} />
            {search}
          </div>}
          <div className="detail-body role-memory-list" ref={list}>
            {tab === 'references' && initialIds && initialIds.length > references.length && (
              <p role="status" className="role-memory-unavailable">{initialRevisions
                ? '有记忆已修改或忘记，不再显示历史内容。' : '部分建议已经处理。'}</p>)}
            {profileTab ? <ProfileDocument tab={tab} profile={view.profile} editable={Boolean(onEditProfile)} />
              : visibleSpaces.length ? <SpaceProgress spaces={visibleSpaces} names={projectNames} searching={Boolean(query.trim())} />
              : visible.length ? visible.map(item =>
                <MemoryEntry key={item.id} item={item} previous={item.replaces ? byId.get(item.replaces) : undefined}
                  superseded={replacements.has(item.id)} project={threadId || current ? undefined : projectNames.get(item.projectKey)}
                  busy={busy} onReview={() => select('pending')}
                  onLocate={!item.readOnly && item.sourceEventId && item.sourceThreadId === threadId && onLocate && onClose && close ? () => {
                    afterClose.current = () => { onClose(); onLocate(item.sourceEventId!); };
                    close();
                  } : undefined}
                  onEdit={() => edit(item)} onForget={() => void remove(item)}
                  onAccept={() => void commit({ action: 'accept', id: item.id, revision: item.revision })} />)
              : <EmptyDocument tab={tab} query={query} canAdd={canAdd} />}
          </div>
        </section>
      </div>
      <footer className={onClose ? 'detail-footer' : 'role-memory-actions'}>
        <div className="role-memory-status dialog-footer-start">
          {!view.remote && !view.paused && <button type="button" id={learningId} className={'switch' + (view.learning ? ' is-on' : '')}
            role="switch" aria-checked={view.learning} aria-description={learningHint} disabled={busy}
            onClick={() => void commit({ action: 'settings', learning: !view.learning })}><span /></button>}
          <h3>{view.remote ? '远程 Bot' : view.paused ? '已暂停学习和引用' : <label htmlFor={learningId}>自动学习</label>}</h3>
          <InfoHint label={learningHint} placement="top" />
        </div>
        <div className="dialog-row-actions">
          {!view.remote && <button type="button" disabled={busy}
            title={view.paused ? '恢复该 Bot 所有项目的学习和引用' : '暂停该 Bot 所有项目的学习和引用'}
            onClick={() => void commit({ action: 'settings', paused: !view.paused })}>
            {view.paused ? '恢复使用' : '暂停使用'}
          </button>}
          {!current && (canWrite || tab === 'pending') && items.some(item => !item.readOnly) &&
            <button type="button" className="is-danger-hover" disabled={busy || !!query}
              title={threadId ? '清空此 Bot 在当前项目的经验、共识和建议' : '清空此 Bot 在所有项目的经验、共识和建议'}
              onClick={() => void remove()}>清空记忆</button>}
        </div>
      </footer>
    </>}
  </>;
  const editor = draft && <MemoryEditor {...{ draft, view, threadId, busy, error, commit }} workspaces={available}
    onRetry={() => void reload()} onClose={() => {
      if (initialDraft && onClose) onClose();
      else { setDraft(undefined); setError(''); }
    }} />;

  if (!onClose) return <>
    {content()}
    {editor && createPortal(editor, document.body)}
    {confirmation.dialog}
  </>;
  return <>
    {!initialDraft && <DetailDialog size="lg" label="Bot 记忆" className="role-memory" dismissable={!busy}
      onClose={() => (afterClose.current ?? onClose)()}>
      {close => <>
        <DetailHeader title="Bot 记忆" closeLabel="关闭 Bot 记忆" closeDisabled={busy} onClose={close}
          icon={roleAvatarId ? <TeamBotAvatar id={roleAvatarId} name={view?.roleName} /> : <MemoryIcon aria-hidden />}
          context={view && `${view.roleName} · ${profileTab ? '跨项目' : threadId ? view.project : projectNames.get(current) || '所有项目'}`}>
          {storage}
        </DetailHeader>
        {content(close)}
      </>}
    </DetailDialog>}
    {editor}
    {confirmation.dialog}
  </>;
}
