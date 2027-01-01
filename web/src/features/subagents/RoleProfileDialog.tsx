import { type ComponentProps, type CSSProperties, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ContactRound, Folder, MessagesSquare, MessageCircle, Pencil, ShieldCheck, Smile } from 'lucide-react';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { revealContent } from '../../shared/lib/motion';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { AgentAvatarGrid } from './AgentAvatarGrid';
import { avatars, avatarTitle, DEFAULT_AVATAR } from './role-avatars';
import { SubagentAvatar } from './SubagentAvatar';
import './styles/subagent-profiles.css';

const profileTabs = [
  { value: 'identity', label: 'Bot 资料', icon: ContactRound },
  { value: 'avatar', label: 'Bot 头像', icon: Smile },
  { value: 'character', label: '性格与偏好', icon: MessageCircle },
  { value: 'chat', label: '聊天', icon: MessagesSquare },
  { value: 'project', label: '项目执行', icon: Folder },
] as const;
const weaveTabs = [...profileTabs, { value: 'access', label: '项目权限', icon: ShieldCheck }] as const;
const memoryTab = { value: 'memory', label: 'Bot 记忆', icon: MemoryIcon } as const;
export type ProfileTab = (typeof weaveTabs)[number]['value'] | 'memory';

type Identity = {
  name: string;
  description: string;
  avatarId?: string;
  personality?: string;
  instructions?: string;
};

type Props = Omit<ComponentProps<typeof SettingsDialog>, 'size' | 'className' | 'loading' | 'scrollResetKey'> & {
  draft: Identity;
  onEdit: (changes: Partial<Identity>) => void;
  tab: ProfileTab;
  setTab: (tab: ProfileTab) => void;
  panel: RefObject<HTMLDivElement>;
  chat: ReactNode;
  readOnly?: boolean;
  notice?: ReactNode;
  presets?: ReactNode;
  identityExtra?: ReactNode;
  characterTitle?: ReactNode;
  preferences?: ReactNode;
  access?: ReactNode;
  memory?: ReactNode;
};

// The caller supplies the model, permissions and memory for its own scope.
// Only public identity fields are editable through this shared form.
export function RoleProfileDialog({
  draft, onEdit, tab, setTab, panel, chat, readOnly, notice, presets, identityExtra, children,
  characterTitle, preferences, access, memory, ...dialog
}: Props) {
  const tabsId = useId();
  const avatarId = draft.avatarId || DEFAULT_AVATAR;
  const tabs = access ? weaveTabs : profileTabs;
  const visibleTabs = (memory ? [...tabs, memoryTab] : tabs).filter(item => !readOnly || item.value !== 'avatar');
  const [memoryVisited, setMemoryVisited] = useState(tab === 'memory');
  const [compact, setCompact] = useState(false);
  const previewingPortrait = tab === 'avatar' && Object.hasOwn(avatars, avatarId);
  const avatarButton = useRef<HTMLButtonElement>(null);
  const previousTab = useRef<ProfileTab>('identity');
  useLayoutEffect(() => {
    const narrow = window.matchMedia('(width < 760px)');
    const sync = () => setCompact(narrow.matches);
    sync();
    narrow.addEventListener('change', sync);
    return () => narrow.removeEventListener('change', sync);
  }, []);
  function selectTab(next: ProfileTab) {
    if (next === 'memory') setMemoryVisited(true);
    if (next === 'avatar' && tab !== 'avatar') previousTab.current = tab;
    setTab(next);
  }
  function finishAvatar() {
    setTab(previousTab.current);
    avatarButton.current?.focus({ preventScroll: true });
  }
  const invalidField = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => revealContent(panel.current), [panel, tab]);
  useEffect(() => {
    // Native form validation can fail on another tab, including an advanced
    // numeric control. Show that tab before asking the browser for its message.
    const field = invalidField.current;
    if (!field) return;
    invalidField.current = null;
    const frame = requestAnimationFrame(() => field.reportValidity());
    return () => cancelAnimationFrame(frame);
  }, [tab]);

  return <SettingsDialog {...dialog} size="lg" className="subagent-form-dialog role-profile-dialog"
    loading={false} scrollResetKey={tab}>
    <div className="role-profile-layout" data-compact={compact || undefined} data-page={tab} onKeyDown={event => {
      if (tab !== 'avatar' || event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
      event.preventDefault();
      event.stopPropagation();
      finishAvatar();
    }}>
      <div className="role-profile-nav">
        <div className="role-profile-summary">
          <button ref={avatarButton} type="button" disabled={readOnly} className="role-avatar-trigger" aria-controls={tabsId + '-panel'}
            aria-label={previewingPortrait ? '定位已选头像' : tab === 'avatar' ? '逗一逗头像' : '更换头像'}
            title={tab === 'avatar' ? avatarTitle(avatarId) : '更换头像'}
            onClick={() => {
              if (previewingPortrait) panel.current?.querySelector<HTMLInputElement>('input[type=radio]:checked')?.focus();
              else selectTab('avatar');
            }}>
            <SubagentAvatar id={draft.avatarId} name={draft.name} playful={tab === 'avatar'} />
            {!readOnly && tab !== 'avatar' && <Pencil aria-hidden />}
          </button>
          <strong data-overflow-hint="" data-hint-text="">{draft.name.trim() || '未命名 Bot'}</strong>
        </div>
        <ChoiceGroup className="role-profile-tabs" role="tablist" aria-label="Bot 配置"
          style={{ '--active-tab': Math.max(0, visibleTabs.findIndex(item => item.value === tab)), '--tab-count': visibleTabs.length } as CSSProperties}
          aria-orientation={compact ? 'horizontal' : 'vertical'}>
          {visibleTabs.map(({ value, label, icon: Icon }) => (
            <button type="button" key={value} role="tab" aria-selected={tab === value}
              id={tabsId + '-' + value} aria-controls={tabsId + '-panel'} onClick={() => selectTab(value)}>
              <Icon aria-hidden />{label}
            </button>
          ))}
        </ChoiceGroup>
      </div>
      <div className="settings-form-sections subagent-form role-editor" ref={panel} id={tabsId + '-panel'} role="tabpanel" aria-labelledby={tabsId + '-' + tab}
        onInvalidCapture={event => {
          const field = event.target;
          if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
          const page = field.closest<HTMLElement>('[data-editor-tab]');
          if (!page?.hidden) return;
          event.preventDefault();
          if (!invalidField.current && field.form?.querySelector('input:invalid, textarea:invalid') === field) {
            invalidField.current = field;
            setTab(page.dataset.editorTab as ProfileTab);
          }
        }}>
        {notice}
        <div data-editor-tab="identity" hidden={tab !== 'identity'}>
          <section className="role-identity-section" aria-label="身份与职责">
            {presets}
            <label className="role-field">名称
              <input required readOnly={readOnly} name="roleName" autoComplete="off" maxLength={100}
                value={draft.name} placeholder="例如，周报助手"
                onChange={event => onEdit({ name: event.target.value })} />
            </label>
            <label className="role-field">职责描述
              <textarea required readOnly={readOnly} name="description" autoComplete="off" rows={4} maxLength={500}
                value={draft.description} placeholder="描述适合交给这个 Bot 的任务…"
                onChange={event => onEdit({ description: event.target.value })} />
            </label>
          </section>
        </div>
        {tab === 'chat' && <div data-editor-tab="chat">{chat}</div>}
        <div data-editor-tab="project" hidden={tab !== 'project'}>
          {identityExtra}
          {children}
        </div>
        {tab === 'avatar' && !readOnly && <div data-editor-tab="avatar">
          <AgentAvatarGrid roleName={draft.name} label="内置头像" value={avatarId} externalPreview
            onChange={id => onEdit({ avatarId: id })} onConfirm={finishAvatar} />
        </div>}
        <div data-editor-tab="character" hidden={tab !== 'character'}>
          <section className="role-character" aria-label="性格与工作方式">
            {characterTitle}
            <label className="role-field">性格与表达<textarea name="personality" autoComplete="off" rows={7} maxLength={8000}
              readOnly={readOnly} value={draft.personality ?? ''} placeholder="例如，耐心直率，用简短的句子解释取舍…"
              onChange={event => onEdit({ personality: event.target.value })} /></label>
            <label className="role-field">工作方式<textarea name="instructions" autoComplete="off" rows={7} maxLength={16000}
              readOnly={readOnly} value={draft.instructions ?? ''} placeholder="说明工作方式和期望的输出，例如先确认范围，再列出验收条件…"
              onChange={event => onEdit({ instructions: event.target.value })} /></label>
          </section>
          {preferences}
        </div>
        {memory && memoryVisited && <div data-editor-tab="memory" hidden={tab !== 'memory'}>{memory}</div>}
        {access && <div data-editor-tab="access" hidden={tab !== 'access'}>{access}</div>}
      </div>
    </div>
  </SettingsDialog>;
}
