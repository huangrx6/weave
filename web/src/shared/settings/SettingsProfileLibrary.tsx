import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Select } from '../ui/Select';
import { profileBindings, type ProfileBindingScope, type ProfileProject, type ProfileScope, type ProfileSnapshot } from './profile-bindings';
import { SegmentedControl } from './SegmentedControl';
import '../styles/settings-profile-library.css';

export function SettingsProfileHeading({ title, children }: { title: string; children: ReactNode }) {
  return <div className="settings-profile-heading">
    <h3>{title}</h3>
    <span role="status">{children}</span>
  </div>;
}

export type { ProfileBindingScope } from './profile-bindings';
export const ProfileProjectContext = createContext<ProfileProject | null>(null);

type BindingProps = {
  label: string;
  snapshot: ProfileSnapshot;
  projectOverride?: boolean;
  busy: boolean;
  onApply: (id: string, scope: ProfileBindingScope) => void;
};

export function SettingsProfileDefaults({ label, snapshot, projectHint, chatHint, roomHint, busy, onApply }: Omit<BindingProps, 'projectOverride'> & {
  projectHint: string;
  chatHint: string;
  roomHint: string;
}) {
  const bindings = profileBindings(snapshot);
  const options = snapshot.profiles.map(({ id, name }) => ({ value: id, label: name }));
  const spaces = [
    { scope: 'global', title: '项目空间', hint: projectHint },
    { scope: 'temporary', title: '聊天空间', hint: chatHint },
    { scope: 'room', title: '房间', hint: roomHint },
  ] as const;

  return <section className="settings-preference-card settings-profile-defaults preference-controls-aligned"
    aria-label={label + '应用范围'}>
    {spaces.map(({ scope, title, hint }) => <div className="profile-space" key={scope}>
      <h3>{title}</h3>
      <Select label={title + '默认' + label} disabled={busy} value={bindings[scope]} options={options}
        onChange={id => { if (id !== bindings[scope]) onApply(id, scope); }} />
      <p>{hint}</p>
    </div>)}
  </section>;
}

export function SettingsProfileBinding({ label, id, snapshot, projectOverride, dirty, busy, onApply }: BindingProps & {
  id: string;
  dirty: boolean;
}) {
  const project = useContext(ProfileProjectContext);
  const [scope, setScope] = useState<ProfileScope>('global');
  const bindings = profileBindings(snapshot);
  const custom = scope === 'workspace' && projectOverride;
  const applied = !custom && bindings[scope] === id;
  const inherited = scope === 'workspace' && !bindings.workspace;
  const boundId = inherited
    ? ('activeProfileId' in snapshot ? snapshot.activeProfileId : snapshot.activeMainProfileId)
    : bindings[scope];
  const boundName = snapshot.profiles.find(item => item.id === boundId)?.name || boundId;
  const unavailable = busy || dirty || (scope === 'workspace' && !project);

  return <div className="settings-profile-context">
    <SettingsProfileHeading title="应用范围">
      {scope === 'workspace' && project ? project.name + ' · ' : ''}
      {custom ? '自定义权限规则' : (inherited ? '项目空间默认 · ' : '当前使用 · ') + boundName}
    </SettingsProfileHeading>
    <div className="settings-profile-controls">
      <SegmentedControl<ProfileScope> label={label} value={scope} onChange={setScope} disabled={busy} options={[
        { value: 'global', label: '项目空间' },
        { value: 'temporary', label: '聊天空间' },
        { value: 'room', label: '房间' },
        ...(project ? [{ value: 'workspace' as const, label: project.label, title: project.name }] : []),
      ]} />
      <button type="button" className="settings-outline" disabled={unavailable || applied}
        title={dirty ? '请先保存方案修改' : undefined} onClick={() => onApply(id, scope)}>
        {applied && <Check aria-hidden="true" />}
        {applied ? '已应用' : scope === 'workspace' ? '单独使用' : '设为默认'}
      </button>
      {scope === 'workspace' && (bindings.workspace || custom) && <button type="button" className="settings-text-button"
        disabled={unavailable} onClick={() => onApply(id, 'inherit')}>使用项目空间默认方案</button>}
    </div>
  </div>;
}

export function SettingsProfileLibrary({ title, count, actions, children }: {
  title: string; count: number; actions: ReactNode; children: ReactNode;
}) {
  const titleId = useId();
  return <section className="settings-profile-library" aria-labelledby={titleId}>
    <header className="settings-profile-toolbar">
      <h2 id={titleId}>{title}{count > 0 && <span>{count}</span>}</h2>
      <div className="settings-profile-actions">{actions}</div>
    </header>
    {children}
  </section>;
}
